import { afterEach, beforeEach, describe, it } from "mocha"
import { HostProvider } from "@/hosts/host-provider"
import { setVscodeHostProviderMock } from "@/test/host-provider-test-utils"
import "should"
import * as sinon from "sinon"
import * as vscode from "vscode"
import { VscodeTerminalProcess } from "./VscodeTerminalProcess"
import { TerminalRegistry } from "./VscodeTerminalRegistry"

declare module "vscode" {
	// https://github.com/microsoft/vscode/blob/f0417069c62e20f3667506f4b7e53ca0004b4e3e/src/vscode-dts/vscode.d.ts#L7442
	interface Terminal {
		shellIntegration?: {
			cwd?: vscode.Uri
			executeCommand?: (command: string) => {
				read: () => AsyncIterable<string>
			}
		}
	}
}

// Create a mock stream for simulating terminal output - this is only used for tests
// that need controlled output which can't be guaranteed with real terminals
function createMockStream(lines: string[] = ["test-command", "line1", "line2", "line3"]) {
	return {
		async *[Symbol.asyncIterator]() {
			for (const line of lines) {
				yield line + "\n"
			}
		},
	}
}

describe("TerminalProcess (Integration Tests)", () => {
	let process: VscodeTerminalProcess
	let sandbox: sinon.SinonSandbox
	let createdTerminals: vscode.Terminal[] = []

	beforeEach(() => {
		sandbox = sinon.createSandbox({ useFakeTimers: true })
		setVscodeHostProviderMock()
		process = new VscodeTerminalProcess()
	})

	afterEach(() => {
		// Restore sandbox, which restores timers and all Sinon fakes
		sandbox.restore()
		// Remove any event listeners left on the TerminalProcess
		process.removeAllListeners()
		// Dispose all terminals created during the test
		createdTerminals.forEach((t) => {
			t.dispose()
		})
		createdTerminals = []
	})

	describe("Real terminal tests", () => {
		// This test works with or without shell integration
		it("should create and run a command in a real terminal", async () => {
			// Create a real VS Code terminal for testing
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Spy on emit to verify behavior
			const emitSpy = sandbox.spy(process, "emit")

			// Run a simple command
			const runPromise = process.run(terminal, "echo test")

			// If terminal doesn't have shell integration, advance timer
			if (!terminal.shellIntegration) {
				await sandbox.clock.tickAsync(3000)
			}

			await runPromise

			// Verify that the continue event was emitted
			;(emitSpy as sinon.SinonSpy).calledWith("continue").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("completed").should.be.true()
		})

		it("should execute and capture events from a simple command", async () => {
			// Create a real VS Code terminal
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Spy on emit to verify line events
			const emitSpy = sandbox.spy(process, "emit")

			// Run a command that produces predictable output
			const runPromise = process.run(terminal, "echo 'Line 1' && echo 'Line 2'")

			// If terminal doesn't have shell integration, advance timer
			if (!terminal.shellIntegration) {
				await sandbox.clock.tickAsync(3000)
			}

			await runPromise

			// Check that the events were emitted
			;(emitSpy as sinon.SinonSpy).calledWith("completed").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("continue").should.be.true()
		})

		it("should execute a command that lists files", async () => {
			// Create a real VS Code terminal
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Spy on emit to verify behavior
			const emitSpy = sandbox.spy(process, "emit")

			// Run a command that lists files
			const runPromise = process.run(terminal, "ls -la")

			// If terminal doesn't have shell integration, advance timer
			if (!terminal.shellIntegration) {
				await sandbox.clock.tickAsync(3000)
			}

			await runPromise

			// Verify that the continue event was emitted
			;(emitSpy as sinon.SinonSpy).calledWith("continue").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("completed").should.be.true()
		})

		it("should handle a longer running command", async () => {
			// Create a real terminal
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Spy on emit to verify behavior
			const emitSpy = sandbox.spy(process, "emit")

			// Un-fake timers temporarily for this test since we need real timing
			sandbox.clock.restore()

			// Run a command that sleeps for a short period
			await process.run(terminal, "sleep 0.5 && echo 'Done sleeping'")

			// Verify that the continue and completed events were emitted
			;(emitSpy as sinon.SinonSpy).calledWith("continue").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("completed").should.be.true()

			// Restore fake timers for other tests
			sandbox.useFakeTimers()
		})

		it("should execute a command with arguments", async () => {
			// Create a real VS Code terminal
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Spy on emit to verify line events
			const emitSpy = sandbox.spy(process, "emit")

			// Run a command that produces predictable output
			const runPromise = process.run(terminal, "echo 'Line 1' 'Line 2'")

			// If terminal doesn't have shell integration, advance timer
			if (!terminal.shellIntegration) {
				await sandbox.clock.tickAsync(3000)
			}

			await runPromise

			// Check that the events were emitted
			;(emitSpy as sinon.SinonSpy).calledWith("completed").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("continue").should.be.true()
		})

		it("should execute a command with quotes", async () => {
			// Create a real VS Code terminal
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Spy on emit to verify line events
			const emitSpy = sandbox.spy(process, "emit")

			// Run a command that produces predictable output
			const runPromise = process.run(terminal, "echo \"Line 1\" && echo 'Line 2'")

			// If terminal doesn't have shell integration, advance timer
			if (!terminal.shellIntegration) {
				await sandbox.clock.tickAsync(3000)
			}

			await runPromise

			// Check that the events were emitted
			;(emitSpy as sinon.SinonSpy).calledWith("completed").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("continue").should.be.true()
		})
	})

	// Test that specifically checks for no shell integration
	it("should handle terminals without shell integration", async () => {
		// Create a real terminal without explicitly providing shell integration
		const terminal = vscode.window.createTerminal({ name: "Test Terminal" })
		createdTerminals.push(terminal)

		// Stub the shellIntegration getter to return undefined for this test
		sandbox.stub(terminal, "shellIntegration").get(() => undefined)

		// Stub the sendText method to verify it's called
		const sendTextStub = sandbox.stub(terminal, "sendText")

		// Spy on the emit function to verify events
		const emitSpy = sandbox.spy(process, "emit")

		// Run the command - this returns a promise
		const runPromise = process.run(terminal, "test-command")

		// Advance the fake timer by 3 seconds to trigger the setTimeout
		await sandbox.clock.tickAsync(3000)

		// Now wait for the promise to resolve
		await runPromise

		// Check that the correct methods were called and events emitted
		sendTextStub.calledWith("test-command", true).should.be.true()
		;(emitSpy as sinon.SinonSpy).calledWith("completed").should.be.true()
		;(emitSpy as sinon.SinonSpy).calledWith("continue").should.be.true()

		// This event should be emitted for terminals without shell integration
		;(emitSpy as sinon.SinonSpy).calledWith("no_shell_integration").should.be.true()
	})

	// The following tests require shell integration and controlled terminal output
	describe("Shell integration tests", () => {
		// We'll mock the terminal run process and TerminalProcess for these tests
		it("should emit completed and continue events when command finishes", async () => {
			// Create a terminal to ensure proper interface, but we'll use mocking under the hood
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Create a mock implementation of executeCommand
			const mockExecuteCommand = sandbox.stub().returns({
				read: () => createMockStream(["echo test", "test output"]),
			})

			// Create a fake shell integration object
			const mockShellIntegration = {
				executeCommand: mockExecuteCommand,
			}

			// Stub terminal.shellIntegration to return our mock
			sandbox.stub(terminal, "shellIntegration").get(() => mockShellIntegration)

			// Spy on emit to verify behavior
			const emitSpy = sandbox.spy(process, "emit")

			// Run the command
			await process.run(terminal, "echo test")

			// Verify the executeCommand was called with the right command
			mockExecuteCommand.calledWith("echo test").should.be.true()

			// Check that the events were emitted
			;(emitSpy as sinon.SinonSpy).calledWith("completed").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("continue").should.be.true()
		})
	})

	// Tests with controlled output
	describe("Controlled output tests", () => {
		it("should emit line events for each line of output", async () => {
			// Create a terminal
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Mock the shell integration with controlled output
			const mockExecuteCommand = sandbox.stub().returns({
				read: () => createMockStream(["test-command", "line1", "line2", "line3"]),
			})

			// Create a mock shell integration object and stub the getter
			sandbox.stub(terminal, "shellIntegration").get(() => ({
				executeCommand: mockExecuteCommand,
			}))

			const emitSpy = sandbox.spy(process, "emit")

			await process.run(terminal, "test-command")

			// Check that line events were emitted for each line
			;(emitSpy as sinon.SinonSpy).calledWith("line", "line1").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("line", "line2").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("line", "line3").should.be.true()
		})

		it("should properly handle process hot state (e.g. compiling)", async () => {
			// Create a terminal
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Mock the shell integration
			const mockExecuteCommand = sandbox.stub().returns({
				read: () => createMockStream(["compiling..."]),
			})

			// Create a mock shell integration object and stub the getter
			sandbox.stub(terminal, "shellIntegration").get(() => ({
				executeCommand: mockExecuteCommand,
			}))

			// Spy on global setTimeout
			const setTimeoutSpy = sandbox.spy(global, "setTimeout")

			await process.run(terminal, "build command")

			// Move time forward enough to schedule
			sandbox.clock.tick(100)

			// Expect a 15-second (>= 10000ms) hot timeout, since it saw "compiling"
			const foundCompilingTimeout = setTimeoutSpy.args.filter((args) => args[1] && args[1] >= 10000)
			foundCompilingTimeout.length.should.be.greaterThan(0)
		})

		it("should handle standard commands with normal hot timeout", async () => {
			// Create a terminal
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Mock the shell integration
			const mockExecuteCommand = sandbox.stub().returns({
				read: () => createMockStream(["some normal output"]),
			})

			// Create a mock shell integration object and stub the getter
			sandbox.stub(terminal, "shellIntegration").get(() => ({
				executeCommand: mockExecuteCommand,
			}))

			const setTimeoutSpy = sandbox.spy(global, "setTimeout")

			await process.run(terminal, "standard command")
			sandbox.clock.tick(100)

			// Expect a short hot timeout (<= 5000)
			const foundNormalTimeout = setTimeoutSpy.args.filter((args) => args[1] && args[1] <= 5000)
			foundNormalTimeout.length.should.be.greaterThan(0)

			// Also check that "completed" eventually emits
			const emitSpy = sandbox.spy(process, "emit")
			await process.run(terminal, "another command")
			;(emitSpy as sinon.SinonSpy).calledWith("completed").should.be.true()
		})

		it("should correctly filter command echoes based on current implementation", async () => {
			// Create a terminal
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Mock the shell integration
			const mockExecuteCommand = sandbox.stub().returns({
				read: () =>
					createMockStream([
						"test-command", // This should be filtered (command contains this exactly)
						"test command", // This should NOT be filtered (doesn't match exactly)
						"other output",
					]),
			})

			// Create a mock shell integration object and stub the getter
			sandbox.stub(terminal, "shellIntegration").get(() => ({
				executeCommand: mockExecuteCommand,
			}))

			const emitSpy = sandbox.spy(process, "emit")

			await process.run(terminal, "test-command")

			// Check that "test-command" was filtered out but "test command" was not
			;(emitSpy as sinon.SinonSpy).calledWith("line", "test command").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("line", "other output").should.be.true()
			// This should never be called because it should be filtered
			;(emitSpy as sinon.SinonSpy).calledWith("line", "test-command").should.be.false()
		})

		it("should handle npm run commands", async () => {
			// Create a terminal
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// Mock the shell integration
			const mockExecuteCommand = sandbox.stub().returns({
				read: () => createMockStream(["npm run build", "> project@1.0.0 build", "> tsc", "files built successfully"]),
			})

			// Create a mock shell integration object and stub the getter
			sandbox.stub(terminal, "shellIntegration").get(() => ({
				executeCommand: mockExecuteCommand,
			}))

			const emitSpy = sandbox.spy(process, "emit")

			await process.run(terminal, "npm run build")

			// The "npm run build" line should be filtered, but the rest should be emitted
			;(emitSpy as sinon.SinonSpy).calledWith("line", "> project@1.0.0 build").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("line", "> tsc").should.be.true()
			;(emitSpy as sinon.SinonSpy).calledWith("line", "files built successfully").should.be.true()
		})
	})

	// terminate() is what lets the user stop a command that never completes, e.g. a shell left at a
	// continuation prompt by an unclosed quote.
	describe("terminate", () => {
		// A stream that yields the given chunks (none by default) and then does not end until release() is called
		function createHangingStream(chunksBeforeHang: string[] = []) {
			let release: () => void = () => {}
			const gate = new Promise<void>((resolve) => {
				release = resolve
			})
			return {
				release,
				stream: {
					async *[Symbol.asyncIterator](): AsyncGenerator<string> {
						for (const chunk of chunksBeforeHang) {
							yield chunk
						}
						await gate
					},
				},
			}
		}

		function countEmits(emitSpy: sinon.SinonSpy, event: string): number {
			return emitSpy.getCalls().filter((call) => call.args[0] === event).length
		}

		it("should interrupt the terminal and release waiters when the command never completes", async () => {
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			const hanging = createHangingStream()
			sandbox.stub(terminal, "shellIntegration").get(() => ({
				executeCommand: sandbox.stub().returns({ read: () => hanging.stream }),
			}))
			const sendTextStub = sandbox.stub(terminal, "sendText")
			const emitSpy = sandbox.spy(process, "emit") as sinon.SinonSpy

			// Not awaited: the command produces no output and never finishes on its own
			const runPromise = process.run(terminal, 'git commit -m "unclosed')
			await Promise.resolve()

			countEmits(emitSpy, "completed").should.equal(0)
			process.wasTerminated.should.be.false()

			process.terminate()

			// Ctrl+C is sent without a trailing newline
			sendTextStub.calledWith("\u0003", false).should.be.true()
			countEmits(emitSpy, "completed").should.equal(1)
			countEmits(emitSpy, "continue").should.equal(1)
			process.wasTerminated.should.be.true()
			process.isHot.should.be.false()
			process.getCompletionDetails().signal!.should.equal("SIGINT")

			// When the stream ends afterwards, run() must not emit the events a second time
			hanging.release()
			await runPromise
			countEmits(emitSpy, "completed").should.equal(1)
			countEmits(emitSpy, "continue").should.equal(1)
		})

		it("should emit an unfinished last line before completed, and only once", async () => {
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// The command prints text without a trailing newline and then hangs
			const hanging = createHangingStream(["still working"])
			sandbox.stub(terminal, "shellIntegration").get(() => ({
				executeCommand: sandbox.stub().returns({ read: () => hanging.stream }),
			}))
			sandbox.stub(terminal, "sendText")
			const emitSpy = sandbox.spy(process, "emit") as sinon.SinonSpy

			const runPromise = process.run(terminal, "sleep 1000")
			// Let run() consume the first chunk. It has no newline, so it stays in the buffer.
			await sandbox.clock.tickAsync(0)
			emitSpy.calledWith("line", "still working").should.be.false()

			process.terminate()

			const events = emitSpy.getCalls().map((call) => call.args)
			const lineIndex = events.findIndex((args) => args[0] === "line" && args[1] === "still working")
			const completedIndex = events.findIndex((args) => args[0] === "completed")
			lineIndex.should.be.greaterThan(-1)
			completedIndex.should.be.greaterThan(-1)
			// A line emitted after "completed" reaches listeners that are already done with the command
			lineIndex.should.be.below(completedIndex)
			events.filter((args) => args[0] === "line" && args[1] === "still working").length.should.equal(1)

			hanging.release()
			await runPromise
			countEmits(emitSpy, "completed").should.equal(1)
			emitSpy
				.getCalls()
				.filter((call) => call.args[0] === "line" && call.args[1] === "still working")
				.length.should.equal(1)
		})

		it("should not emit completion twice for terminals without shell integration", async () => {
			const terminal = vscode.window.createTerminal({ name: "Test Terminal" })
			createdTerminals.push(terminal)

			sandbox.stub(terminal, "shellIntegration").get(() => undefined)
			const sendTextStub = sandbox.stub(terminal, "sendText")
			const emitSpy = sandbox.spy(process, "emit") as sinon.SinonSpy

			const runPromise = process.run(terminal, "test-command")
			await Promise.resolve()

			process.terminate()
			sendTextStub.calledWith("\u0003", false).should.be.true()
			countEmits(emitSpy, "completed").should.equal(1)

			await sandbox.clock.tickAsync(3000)
			await runPromise

			countEmits(emitSpy, "completed").should.equal(1)
			countEmits(emitSpy, "continue").should.equal(1)
			countEmits(emitSpy, "no_shell_integration").should.equal(0)
		})

		it("should not start the command when terminated before it runs", async () => {
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			const mockExecuteCommand = sandbox.stub().returns({ read: () => createMockStream(["echo test", "output"]) })
			sandbox.stub(terminal, "shellIntegration").get(() => ({ executeCommand: mockExecuteCommand }))
			const sendTextStub = sandbox.stub(terminal, "sendText")
			const emitSpy = sandbox.spy(process, "emit") as sinon.SinonSpy

			// e.g. stopped while the manager was still waiting for shell integration
			process.terminate()
			process.waitForShellIntegration.should.be.false()
			countEmits(emitSpy, "completed").should.equal(1)

			await process.run(terminal, "echo test")

			mockExecuteCommand.called.should.be.false()
			sendTextStub.called.should.be.false()
			countEmits(emitSpy, "completed").should.equal(1)
		})

		it("should only act once when terminate is called repeatedly", async () => {
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			const hanging = createHangingStream()
			sandbox.stub(terminal, "shellIntegration").get(() => ({
				executeCommand: sandbox.stub().returns({ read: () => hanging.stream }),
			}))
			const sendTextStub = sandbox.stub(terminal, "sendText")
			const emitSpy = sandbox.spy(process, "emit") as sinon.SinonSpy

			const runPromise = process.run(terminal, "sleep 1000")
			await Promise.resolve()

			process.terminate()
			process.terminate()
			process.terminate()

			sendTextStub.callCount.should.equal(1)
			countEmits(emitSpy, "completed").should.equal(1)
			countEmits(emitSpy, "continue").should.equal(1)

			hanging.release()
			await runPromise
		})

		// What the terminal-contents fallback copies from the terminal. It needs several lines: the
		// fallback drops everything up to the last prompt line, which would leave a single line empty.
		const TERMINAL_CONTENTS = "user@host % test-command\ncommand output\nuser@host %"

		// Replaces the clipboard used by the terminal-contents fallback. Each read of the terminal makes
		// two clipboard reads: the original clipboard, then the copied terminal contents. The read
		// numbered holdReadNumber stays pending until release() is called.
		function stubClipboard(holdReadNumber: number) {
			let release: () => void = () => {}
			const gate = new Promise<void>((resolve) => {
				release = resolve
			})
			let markReached: () => void = () => {}
			const reached = new Promise<void>((resolve) => {
				markReached = resolve
			})
			let readCount = 0
			sandbox.stub(HostProvider.env, "clipboardReadText").callsFake(async () => {
				readCount++
				const value = readCount % 2 === 1 ? "original clipboard" : TERMINAL_CONTENTS
				if (readCount === holdReadNumber) {
					markReached()
					await gate
				}
				return { value } as any
			})
			sandbox.stub(HostProvider.env, "clipboardWriteText").resolves({} as any)
			return { release, reached }
		}

		function countFallbackLines(emitSpy: sinon.SinonSpy): number {
			return emitSpy
				.getCalls()
				.filter((call) => call.args[0] === "line" && String(call.args[1]).includes("executed successfully")).length
		}

		it("should not complete twice when terminated during the clipboard fallback", async () => {
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			// The stream ends without any output, which sends run() into the clipboard fallback
			sandbox.stub(terminal, "shellIntegration").get(() => ({
				executeCommand: sandbox.stub().returns({ read: () => createMockStream([]) }),
			}))
			sandbox.stub(terminal, "sendText")
			const clipboard = stubClipboard(1)
			const emitSpy = sandbox.spy(process, "emit") as sinon.SinonSpy

			const runPromise = process.run(terminal, "test-command")
			// run() is now waiting for the first clipboard read of the fallback
			await clipboard.reached
			countEmits(emitSpy, "completed").should.equal(0)

			process.terminate()
			countEmits(emitSpy, "completed").should.equal(1)
			countEmits(emitSpy, "continue").should.equal(1)

			clipboard.release()
			await runPromise

			countEmits(emitSpy, "completed").should.equal(1)
			countEmits(emitSpy, "continue").should.equal(1)
			// A stopped command must not be reported as executed successfully
			countFallbackLines(emitSpy).should.equal(0)
		})

		it("should not complete twice when terminated during the second terminal read of the fallback", async () => {
			const terminal = TerminalRegistry.createTerminal().terminal
			createdTerminals.push(terminal)

			sandbox.stub(terminal, "shellIntegration").get(() => ({
				executeCommand: sandbox.stub().returns({ read: () => createMockStream([]) }),
			}))
			sandbox.stub(terminal, "sendText")
			// Reads 1 and 2 belong to the first terminal read; read 3 starts the second one
			const clipboard = stubClipboard(3)
			const emitSpy = sandbox.spy(process, "emit") as sinon.SinonSpy

			const runPromise = process.run(terminal, "test-command")
			await clipboard.reached
			countEmits(emitSpy, "completed").should.equal(0)

			process.terminate()
			countEmits(emitSpy, "completed").should.equal(1)
			countEmits(emitSpy, "continue").should.equal(1)

			clipboard.release()
			await runPromise

			countEmits(emitSpy, "completed").should.equal(1)
			countEmits(emitSpy, "continue").should.equal(1)
		})

		it("should not complete twice when terminated during the clipboard fallback without shell integration", async () => {
			const terminal = vscode.window.createTerminal({ name: "Test Terminal" })
			createdTerminals.push(terminal)

			sandbox.stub(terminal, "shellIntegration").get(() => undefined)
			sandbox.stub(terminal, "sendText")
			const clipboard = stubClipboard(1)
			const emitSpy = sandbox.spy(process, "emit") as sinon.SinonSpy

			const runPromise = process.run(terminal, "test-command")
			// Past the 3 second wait, run() starts the clipboard fallback
			await sandbox.clock.tickAsync(3000)
			await clipboard.reached
			countEmits(emitSpy, "completed").should.equal(0)

			process.terminate()
			countEmits(emitSpy, "completed").should.equal(1)
			countEmits(emitSpy, "continue").should.equal(1)

			clipboard.release()
			await runPromise

			countEmits(emitSpy, "completed").should.equal(1)
			countEmits(emitSpy, "continue").should.equal(1)
			countEmits(emitSpy, "no_shell_integration").should.equal(0)
			countFallbackLines(emitSpy).should.equal(0)
		})
	})

	// The following tests are shared with the unit tests to ensure consistent behavior
	it("should emit line for remaining buffer when emitRemainingBufferIfListening is called", () => {
		// Access private properties via type assertion
		const processAny = process as any
		processAny.buffer = "test buffer content"
		processAny.isListening = true

		const emitSpy = sandbox.spy(process, "emit")
		processAny.emitRemainingBufferIfListening()
		;(emitSpy as sinon.SinonSpy).calledWith("line", "test buffer content").should.be.true()
		processAny.buffer.should.equal("")
	})

	it("should remove prompt characters from the last line of output", () => {
		const processAny = process as any

		processAny.removeLastLineArtifacts("line 1\nline 2 %").should.equal("line 1\nline 2")
		processAny.removeLastLineArtifacts("line 1\nline 2 $").should.equal("line 1\nline 2")
		processAny.removeLastLineArtifacts("line 1\nline 2 #").should.equal("line 1\nline 2")
		processAny.removeLastLineArtifacts("line 1\nline 2 >").should.equal("line 1\nline 2")
	})

	it("should process buffer and emit lines when newline characters are found", () => {
		const processAny = process as any
		const emitSpy = sandbox.spy(process, "emit")

		processAny.emitIfEol("line 1\nline 2\nline 3")
		;(emitSpy as sinon.SinonSpy).calledWith("line", "line 1").should.be.true()
		;(emitSpy as sinon.SinonSpy).calledWith("line", "line 2").should.be.true()
		processAny.buffer.should.equal("line 3")

		processAny.emitIfEol(" continued\n")
		;(emitSpy as sinon.SinonSpy).calledWith("line", "line 3 continued").should.be.true()
		processAny.buffer.should.equal("")
	})
})
