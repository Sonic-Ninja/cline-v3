import * as assert from "assert"
import fs from "fs/promises"
import os from "os"
import path from "path"
import sinon from "sinon"
import { HostProvider } from "@/hosts/host-provider"
import { DiffViewProvider } from "../DiffViewProvider"
import { FileEditProvider } from "../FileEditProvider"

// A host boundary double backed by real temporary files. This is not a VS Code UI test.
class RollbackHost extends DiffViewProvider {
	buffer: string | undefined
	saveFails = false
	closed = false
	formatOnSave: ((content: string) => string) | undefined

	async openDiffEditor() {
		this.buffer = this.originalContent
	}
	async scrollEditorToLine() {}
	async scrollAnimation() {}
	async truncateDocument() {}
	async getDocumentLineCount() {
		return this.buffer?.split("\n").length ?? 0
	}
	async getDocumentText() {
		return this.buffer
	}
	async replaceText(content: string) {
		if (this.buffer === undefined) throw new Error("editor closed")
		this.buffer = content
	}
	async saveDocument() {
		if (this.saveFails || this.buffer === undefined) return false
		this.buffer = this.formatOnSave?.(this.buffer) ?? this.buffer
		await fs.writeFile(this.absolutePath!, this.buffer)
		return true
	}
	async closeAllDiffViews() {
		this.closed = true
	}
	async resetDiffView() {}
	async autosave() {
		await fs.writeFile(this.absolutePath!, this.buffer!)
	}
}

describe("legacy rejected edit rollback integrity", () => {
	let temporaryRoot: string
	let sandbox: sinon.SinonSandbox
	let saveDirty: sinon.SinonStub

	beforeEach(async () => {
		sandbox = sinon.createSandbox()
		temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cline-edit-integrity-"))
		saveDirty = sandbox.stub().resolves({})
		sandbox.stub(HostProvider, "workspace").get(() => ({
			getWorkspacePaths: async () => ({ paths: [temporaryRoot] }),
			saveOpenDocumentIfDirty: saveDirty,
			getDiagnostics: async () => ({ fileDiagnostics: [] }),
		}))
	})

	afterEach(async () => {
		sandbox.restore()
		await fs.rm(temporaryRoot, { recursive: true, force: true })
	})

	async function startModification(original = "original user content\n") {
		const file = path.join(temporaryRoot, "existing.txt")
		await fs.writeFile(file, original)
		const provider = new RollbackHost()
		provider.editType = "modify"
		await provider.open(file)
		await provider.update("rejected model edit\n", true)
		return { file, provider }
	}

	it("restores disk and buffer after an edit was autosaved before rejection", async () => {
		const { file, provider } = await startModification()
		await provider.autosave()
		await provider.revertChanges()
		assert.equal(await fs.readFile(file, "utf8"), "original user content\n")
		assert.equal(provider.buffer, "original user content\n")
		assert.equal(provider.isEditing, false)
		assert.equal(provider.closed, true)
	})

	it("retains pre-existing dirty user content when opening a diff saves it", async () => {
		const userContent = "pre-existing unsaved user edit\n"
		saveDirty.callsFake(async ({ filePath }: { filePath: string }) => {
			await fs.writeFile(filePath, userContent)
			return { wasSaved: true }
		})
		const { file, provider } = await startModification()
		await provider.revertChanges()
		assert.equal(provider.buffer, userContent)
		assert.equal(await fs.readFile(file, "utf8"), userContent)
	})

	it("preserves recovery state and reports when rollback cannot save to disk", async () => {
		const { file, provider } = await startModification()
		await provider.autosave()
		provider.saveFails = true
		await assert.rejects(provider.revertChanges(), /restor|revert|save/i)
		assert.equal(provider.isEditing, true)
		assert.equal(provider.originalContent, "original user content\n")
		assert.equal(provider.closed, false)
		assert.equal(await fs.readFile(file, "utf8"), "rejected model edit\n")
		provider.saveFails = false
		await provider.revertChanges()
		assert.equal(await fs.readFile(file, "utf8"), "original user content\n")
	})

	it("does not report rollback success if a save participant rewrites the original", async () => {
		const { provider } = await startModification()
		provider.formatOnSave = (content) => content.toUpperCase()
		await assert.rejects(provider.revertChanges(), /restor|revert/i)
		assert.equal(provider.originalContent, "original user content\n")
		assert.equal(provider.isEditing, true)
	})

	it("retains recovery state if the editor has disappeared", async () => {
		const { provider } = await startModification()
		provider.buffer = undefined
		await assert.rejects(provider.revertChanges(), /editor|document/i)
		assert.equal(provider.isEditing, true)
		assert.equal(provider.originalContent, "original user content\n")
	})

	it("allows an already clean document when disk and buffer match the original", async () => {
		const { file, provider } = await startModification()
		// A host may return false for a no-op save; that alone is not data loss.
		provider.saveFails = true
		await provider.revertChanges()
		assert.equal(await fs.readFile(file, "utf8"), "original user content\n")
		assert.equal(provider.isEditing, false)
	})

	it("deletes a rejected new file and only removes empty directories created for it", async () => {
		const existingDir = path.join(temporaryRoot, "existing")
		await fs.mkdir(existingDir)
		const file = path.join(existingDir, "new-dir", "new.txt")
		const provider = new RollbackHost()
		provider.editType = "create"
		await provider.open(file)
		await provider.update("rejected new file", true)
		await fs.writeFile(path.join(existingDir, "user.txt"), "keep me")
		await provider.revertChanges()
		await assert.rejects(fs.stat(file), { code: "ENOENT" })
		await assert.rejects(fs.stat(path.dirname(file)), { code: "ENOENT" })
		assert.equal(await fs.readFile(path.join(existingDir, "user.txt"), "utf8"), "keep me")
	})

	it("does not discard a dirty new-file buffer when the host refuses to save it", async () => {
		const provider = new RollbackHost()
		provider.editType = "create"
		await provider.open(path.join(temporaryRoot, "new.txt"))
		await provider.update("rejected new file", true)
		provider.saveFails = true
		await assert.rejects(provider.revertChanges(), /restor|revert|save/i)
		assert.equal(provider.closed, false)
		assert.equal(provider.isEditing, true)
	})

	it("restores an originally empty file in the legacy headless provider", async () => {
		const file = path.join(temporaryRoot, "empty.txt")
		await fs.writeFile(file, "")
		const provider = new FileEditProvider()
		provider.editType = "modify"
		await provider.open(file)
		await provider.update("rejected content", true)
		// An intervening filesystem save must not make an empty original impossible to restore.
		await fs.writeFile(file, "rejected content")
		await provider.revertChanges()
		assert.equal(await fs.readFile(file, "utf8"), "")
	})

	it("can reject successive edits without restoring stale content from the previous file", async () => {
		const { provider } = await startModification()
		await provider.revertChanges()
		const secondFile = path.join(temporaryRoot, "second.txt")
		await fs.writeFile(secondFile, "second original")
		provider.editType = "modify"
		await provider.open(secondFile)
		await provider.update("second rejected edit", true)
		await provider.revertChanges()
		assert.equal(await fs.readFile(secondFile, "utf8"), "second original")
	})

	it("refuses later streaming writes after rejection completes", async () => {
		const { file, provider } = await startModification()
		await provider.revertChanges()
		await assert.rejects(provider.update("late rejected edit", true), /Not editing/)
		assert.equal(provider.buffer, "original user content\n")
		assert.equal(await fs.readFile(file, "utf8"), "original user content\n")
	})

	it("preserves new user files in a directory created for a rejected edit", async () => {
		const file = path.join(temporaryRoot, "created", "new.txt")
		const userFile = path.join(path.dirname(file), "user.txt")
		const provider = new RollbackHost()
		provider.editType = "create"
		await provider.open(file)
		await provider.update("rejected new file", true)
		await fs.writeFile(userFile, "new user content")
		await provider.revertChanges()
		await assert.rejects(fs.stat(file), { code: "ENOENT" })
		assert.equal(await fs.readFile(userFile, "utf8"), "new user content")
	})
})
