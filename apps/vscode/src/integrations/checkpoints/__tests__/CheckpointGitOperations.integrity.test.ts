import * as assert from "assert"
import { execFileSync } from "child_process"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { simpleGit, type SimpleGit } from "simple-git"
import sinon from "sinon"
import { GitOperations } from "../CheckpointGitOperations"

describe("legacy checkpoint nested repository integrity", function () {
	this.timeout(10_000)
	let temporaryRoot: string
	let workspace: string
	let nested: string[]
	let heads: string[]
	let sandbox: sinon.SinonSandbox

	function git(cwd: string, ...args: string[]) {
		return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
	}

	async function makeRepository(directory: string) {
		await fs.mkdir(directory, { recursive: true })
		git(directory, "init", "--quiet")
		await fs.writeFile(path.join(directory, "tracked.txt"), "original tracked content\n")
		git(directory, "add", "tracked.txt")
		git(
			directory,
			"-c",
			"user.name=Integrity test",
			"-c",
			"user.email=test@example.invalid",
			"-c",
			"commit.gpgSign=false",
			"commit",
			"--quiet",
			"-m",
			"fixture",
		)
		await fs.writeFile(path.join(directory, "untracked.txt"), "untracked user content\n")
		return git(directory, "rev-parse", "HEAD")
	}

	async function assertIntact() {
		for (const [index, directory] of [workspace, ...nested].entries()) {
			assert.equal(git(directory, "rev-parse", "HEAD"), heads[index])
			git(directory, "fsck", "--no-reflogs")
			assert.equal(await fs.readFile(path.join(directory, "tracked.txt"), "utf8"), "original tracked content\n")
			assert.equal(await fs.readFile(path.join(directory, "untracked.txt"), "utf8"), "untracked user content\n")
			await assert.rejects(fs.stat(path.join(directory, ".git_disabled")), { code: "ENOENT" })
		}
	}

	beforeEach(async () => {
		sandbox = sinon.createSandbox()
		temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cline-checkpoint-integrity-"))
		workspace = path.join(temporaryRoot, "workspace")
		nested = [path.join(workspace, "a"), path.join(workspace, "b")]
		heads = []
		for (const directory of [workspace, ...nested]) heads.push(await makeRepository(directory))
	})

	afterEach(async () => {
		sandbox.restore()
		await fs.rm(temporaryRoot, { recursive: true, force: true })
	})

	it("preserves root and nested refs, objects and user files while staging in a shadow repository", async () => {
		const shadow = path.join(temporaryRoot, "shadow")
		await fs.mkdir(shadow)
		const shadowGit = simpleGit(shadow)
		await shadowGit.init()
		await shadowGit.addConfig("core.worktree", workspace)
		await fs.writeFile(path.join(shadow, ".git/info/exclude"), ".git/\n.git_disabled/\n")
		assert.deepEqual(await new GitOperations(workspace).addCheckpointFiles(shadowGit), { success: true })
		const staged = await shadowGit.raw(["ls-files"])
		assert.ok(staged.includes("a/tracked.txt"))
		assert.ok(staged.includes("b/untracked.txt"))
		assert.ok(!staged.includes(".git_disabled"))
		await assertIntact()
	})

	it("does not rename a nested worktree .git file", async () => {
		const worktree = path.join(workspace, "linked")
		git(nested[0], "worktree", "add", "--detach", worktree)
		const pointer = await fs.readFile(path.join(worktree, ".git"), "utf8")
		const operations = new GitOperations(workspace)
		await operations.renameNestedGitRepos(true)
		assert.equal(await fs.readFile(path.join(worktree, ".git"), "utf8"), pointer)
		await operations.renameNestedGitRepos(false)
		assert.equal(git(worktree, "rev-parse", "HEAD"), heads[1])
		await assertIntact()
	})

	it("restores nested repositories after git staging fails", async () => {
		const add = sandbox.stub().rejects(new Error("injected git add failure"))
		assert.deepEqual(await new GitOperations(workspace).addCheckpointFiles({ add } as unknown as SimpleGit), {
			success: false,
		})
		await assertIntact()
	})

	it("restores earlier renames after a later disable fails", async () => {
		const rename = fs.rename.bind(fs)
		let attempts = 0
		sandbox.stub(fs, "rename").callsFake(async (from, to) => {
			if (String(from).endsWith(".git") && ++attempts === 2) throw new Error("injected disable failure")
			return rename(from, to)
		})
		const add = sandbox.stub().resolves()
		assert.deepEqual(await new GitOperations(workspace).addCheckpointFiles({ add } as unknown as SimpleGit), {
			success: false,
		})
		assert.equal(add.callCount, 0)
		await assertIntact()
	})

	it("retries transient restore failures without losing metadata", async () => {
		const rename = fs.rename.bind(fs)
		let failures = 0
		sandbox.stub(fs, "rename").callsFake(async (from, to) => {
			if (String(from).endsWith(".git_disabled") && failures++ < 2) throw new Error("injected transient lock")
			return rename(from, to)
		})
		assert.deepEqual(await new GitOperations(workspace).addCheckpointFiles({ add: async () => {} } as unknown as SimpleGit), {
			success: true,
		})
		await assertIntact()
	})

	it("reports failed cleanup and still restores every independently recoverable repository", async () => {
		const rename = fs.rename.bind(fs)
		let blocked: string | undefined
		sandbox.stub(fs, "rename").callsFake(async (from, to) => {
			if (String(from).endsWith(".git_disabled")) {
				blocked ??= String(from)
				if (String(from) === blocked) throw new Error("injected persistent lock")
			}
			return rename(from, to)
		})
		await assert.rejects(
			new GitOperations(workspace).addCheckpointFiles({ add: async () => {} } as unknown as SimpleGit),
			/Git metadata remains.*\.git_disabled.*retry checkpoint initialization/,
		)
		for (const directory of nested) {
			if (path.join(directory, ".git_disabled") !== blocked)
				assert.ok((await fs.stat(path.join(directory, ".git"))).isDirectory())
		}
		assert.ok((await fs.stat(blocked!)).isDirectory(), "locked metadata remains recoverable, not deleted")
		sandbox.restore()
		await new GitOperations(workspace).renameNestedGitRepos(false)
		await assertIntact()
	})

	it("recovers interrupted renames during the next shadow repository initialization", async () => {
		const shadow = path.join(temporaryRoot, "shadow")
		await fs.mkdir(shadow)
		const shadowGit = simpleGit(shadow)
		await shadowGit.init()
		await shadowGit.addConfig("core.worktree", workspace)
		// The durable state after termination between disable and finally; no live process is needed.
		await new GitOperations(workspace).renameNestedGitRepos(true)
		await new GitOperations(workspace).initShadowGit(path.join(shadow, ".git"), workspace, "integrity-test")
		await assertIntact()
	})

	it("aborts initialization if interrupted metadata cannot be restored", async () => {
		const shadow = path.join(temporaryRoot, "shadow")
		await fs.mkdir(shadow)
		const shadowGit = simpleGit(shadow)
		await shadowGit.init()
		await shadowGit.addConfig("core.worktree", workspace)
		await new GitOperations(workspace).renameNestedGitRepos(true)
		const rename = fs.rename.bind(fs)
		sandbox.stub(fs, "rename").callsFake(async (from, to) => {
			if (String(from) === path.join(nested[0], ".git_disabled")) throw new Error("injected persistent lock")
			return rename(from, to)
		})
		await assert.rejects(
			new GitOperations(workspace).initShadowGit(path.join(shadow, ".git"), workspace, "integrity-test"),
			/\.git_disabled.*retry checkpoint initialization/,
		)
		assert.ok((await fs.stat(path.join(nested[1], ".git"))).isDirectory())
		sandbox.restore()
		await new GitOperations(workspace).renameNestedGitRepos(false)
		await assertIntact()
	})

	it("preserves metadata when two instances overlap checkpoint staging", async () => {
		let releaseFirst!: () => void
		let firstStarted!: () => void
		const started = new Promise<void>((resolve) => {
			firstStarted = resolve
		})
		const waiting = new Promise<void>((resolve) => {
			releaseFirst = resolve
		})
		const first = new GitOperations(workspace).addCheckpointFiles({
			add: async () => {
				firstStarted()
				await waiting
			},
		} as unknown as SimpleGit)
		await started
		try {
			await new GitOperations(workspace).addCheckpointFiles({ add: async () => {} } as unknown as SimpleGit)
		} finally {
			releaseFirst()
			await first
		}
		// This establishes metadata preservation only, not staging isolation across processes.
		await assertIntact()
	})
})
