import * as fs from "node:fs"
import { afterEach, beforeEach, describe, it } from "mocha"
import "should"
import * as sinon from "sinon"
import type * as vscode from "vscode"
import { MAX_DIRECT_MULTILINE_COMMAND_BYTES } from "@/integrations/terminal/commandScript"
import type { TerminalInfo as ITerminalInfo } from "@/integrations/terminal/types"
import { ClineTempManager } from "@/services/temp"
import { setVscodeHostProviderMock } from "@/test/host-provider-test-utils"
import { VscodeTerminalManager } from "./VscodeTerminalManager"
import { type TerminalInfo, TerminalRegistry } from "./VscodeTerminalRegistry"

const ZSH = "/bin/zsh"

// A multi-line command well over the size at which the terminal damages it
const LONG_MULTILINE_COMMAND = [
	"cat <<'EOF'",
	...Array.from({ length: 40 }, (_, index) => `line ${index} of a long heredoc body, padded to make the command long`),
	"EOF",
].join("\n")

function createMockStream(lines: string[]) {
	return {
		async *[Symbol.asyncIterator]() {
			for (const line of lines) {
				yield `${line}\n`
			}
		},
	}
}

/** The script path inside a `. '<path>'` command, or undefined if the text is not such a command. */
function scriptPathOf(terminalCommand: string): string | undefined {
	return /^\. '(.+)'$/.exec(terminalCommand)?.[1]
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("TerminalManager command script (Integration Tests)", () => {
	let sandbox: sinon.SinonSandbox
	let manager: VscodeTerminalManager
	let createdTerminals: vscode.Terminal[] = []
	let scriptPathsToRemove: string[] = []

	beforeEach(function () {
		// Long multi-line commands are only run from a script on macOS
		if (process.platform !== "darwin") {
			this.skip()
		}
		sandbox = sinon.createSandbox()
		setVscodeHostProviderMock()
		manager = new VscodeTerminalManager()
	})

	afterEach(() => {
		sandbox?.restore()
		manager?.disposeAll()
		createdTerminals.forEach((terminal) => {
			terminal.dispose()
		})
		createdTerminals = []
		for (const scriptPath of scriptPathsToRemove) {
			fs.rmSync(scriptPath, { force: true })
		}
		scriptPathsToRemove = []
	})

	function createTerminalInfo(): TerminalInfo {
		const terminalInfo = TerminalRegistry.createTerminal(undefined, ZSH)
		createdTerminals.push(terminalInfo.terminal)
		return terminalInfo
	}

	/**
	 * Gives the terminal a fake shell integration. Records the text sent to the terminal and,
	 * if it sources a script, the content of that script at the time the command was sent.
	 */
	function stubShellIntegration(terminal: vscode.Terminal, stream: AsyncIterable<string>) {
		const sent: { terminalCommand: string; scriptPath?: string; scriptContent?: string }[] = []
		const executeCommand = sandbox.stub().callsFake((terminalCommand: string) => {
			const scriptPath = scriptPathOf(terminalCommand)
			if (scriptPath) {
				scriptPathsToRemove.push(scriptPath)
			}
			sent.push({
				terminalCommand,
				scriptPath,
				scriptContent: scriptPath ? fs.readFileSync(scriptPath, "utf8") : undefined,
			})
			return { read: () => stream }
		})
		sandbox.stub(terminal, "shellIntegration").get(() => ({ executeCommand }))
		return sent
	}

	it("should run a long multi-line command from a script and delete the script afterwards", async () => {
		Buffer.byteLength(LONG_MULTILINE_COMMAND, "utf8").should.be.greaterThan(MAX_DIRECT_MULTILINE_COMMAND_BYTES)
		const terminalInfo = createTerminalInfo()
		const sent = stubShellIntegration(terminalInfo.terminal, createMockStream(["line 0 of the output"]))

		const lines: string[] = []
		const terminalProcess = manager.runCommand(terminalInfo as unknown as ITerminalInfo, LONG_MULTILINE_COMMAND)
		terminalProcess.on("line", (line) => lines.push(line))
		await terminalProcess

		sent.length.should.equal(1)
		// The terminal gets a short single-line command, not the original text
		sent[0].terminalCommand.includes("\n").should.be.false()
		sent[0].scriptPath!.startsWith(ClineTempManager.getTempDir()).should.be.true()
		sent[0].scriptContent!.should.equal(`${LONG_MULTILINE_COMMAND}\n`)
		// What is reported as the terminal's command stays the original one
		terminalInfo.lastCommand.should.equal(LONG_MULTILINE_COMMAND)
		lines.should.containEql("line 0 of the output")

		await wait(50)
		fs.existsSync(sent[0].scriptPath!).should.be.false()
	})

	it("should send a short multi-line command directly", async () => {
		const command = "cat <<'EOF'\nhello\nEOF"
		const terminalInfo = createTerminalInfo()
		const sent = stubShellIntegration(terminalInfo.terminal, createMockStream(["hello output"]))

		await manager.runCommand(terminalInfo as unknown as ITerminalInfo, command)

		sent.length.should.equal(1)
		sent[0].terminalCommand.should.equal(command)
	})

	it("should send a long single-line command directly", async () => {
		const command = `echo ${"x".repeat(MAX_DIRECT_MULTILINE_COMMAND_BYTES * 2)}`
		const terminalInfo = createTerminalInfo()
		const sent = stubShellIntegration(terminalInfo.terminal, createMockStream(["some output"]))

		await manager.runCommand(terminalInfo as unknown as ITerminalInfo, command)

		sent.length.should.equal(1)
		sent[0].terminalCommand.should.equal(command)
	})

	it("should send the command directly if the script cannot be written", async () => {
		sandbox.stub(ClineTempManager, "getTempDir").returns("/nonexistent-dir-for-command-script-test")
		const terminalInfo = createTerminalInfo()
		const sent = stubShellIntegration(terminalInfo.terminal, createMockStream(["some output"]))

		await manager.runCommand(terminalInfo as unknown as ITerminalInfo, LONG_MULTILINE_COMMAND)

		sent.length.should.equal(1)
		sent[0].terminalCommand.should.equal(LONG_MULTILINE_COMMAND)
	})

	it("should keep the script when the command is stopped", async () => {
		const terminalInfo = createTerminalInfo()
		let release: () => void = () => {}
		const gate = new Promise<void>((resolve) => {
			release = resolve
		})
		const hangingStream = {
			async *[Symbol.asyncIterator](): AsyncGenerator<string> {
				await gate
			},
		}
		const sent = stubShellIntegration(terminalInfo.terminal, hangingStream)
		// The interrupt must not reach the real terminal
		sandbox.stub(terminalInfo.terminal, "sendText")

		const terminalProcess = manager.runCommand(terminalInfo as unknown as ITerminalInfo, LONG_MULTILINE_COMMAND)
		await wait(10)
		sent.length.should.equal(1)

		terminalProcess.terminate?.()
		await terminalProcess
		await wait(50)

		// The shell may not have read the file yet, so it is left for the periodic cleanup
		fs.existsSync(sent[0].scriptPath!).should.be.true()
		release()
	})

	it("should source the script and keep it for terminals without shell integration", async function () {
		// Real timers: the process waits 3 seconds before it assumes the command has run
		this.timeout(15000)
		const terminalInfo = createTerminalInfo()
		sandbox.stub(terminalInfo.terminal, "shellIntegration").get(() => undefined)
		const sendTextStub = sandbox.stub(terminalInfo.terminal, "sendText")
		manager.setShellIntegrationTimeout(100)

		await manager.runCommand(terminalInfo as unknown as ITerminalInfo, LONG_MULTILINE_COMMAND)

		sendTextStub.calledOnce.should.be.true()
		const terminalCommand = sendTextStub.firstCall.args[0] as string
		sendTextStub.firstCall.args[1]!.should.be.true()
		const scriptPath = scriptPathOf(terminalCommand)
		;(scriptPath !== undefined).should.be.true()
		scriptPathsToRemove.push(scriptPath!)
		fs.readFileSync(scriptPath!, "utf8").should.equal(`${LONG_MULTILINE_COMMAND}\n`)

		await wait(50)
		// Completion is only assumed here, so the file must still be there for the shell to read
		fs.existsSync(scriptPath!).should.be.true()
	})
})
