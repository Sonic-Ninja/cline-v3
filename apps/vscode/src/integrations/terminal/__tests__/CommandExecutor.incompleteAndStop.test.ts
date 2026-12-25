import assert from "node:assert/strict"
import { EventEmitter } from "events"
import { describe, it } from "mocha"
import { CommandExecutor } from "../CommandExecutor"
import type {
	CommandExecutorCallbacks,
	ITerminalManager,
	ITerminalProcess,
	TerminalCompletionDetails,
	TerminalInfo,
	TerminalProcessEvents,
	TerminalProcessResultPromise,
} from "../types"

/**
 * Tests for the two CommandExecutor behaviours that keep a bad command from freezing the chat:
 *
 *   1. An incomplete command is refused before a terminal is acquired (interactive shells only).
 *   2. A foreground command that never completes can be stopped, and the caller gets a
 *      "cancelled by the user" result instead of waiting forever.
 */

class FakeTerminalProcess extends EventEmitter<TerminalProcessEvents> implements ITerminalProcess {
	isHot = false
	waitForShellIntegration = false
	terminateCalls = 0
	private readonly promise: Promise<void>
	private resolvePromise!: () => void

	constructor() {
		super()
		this.promise = new Promise<void>((resolve) => {
			this.resolvePromise = resolve
		})
	}

	continue(): void {
		this.emit("continue")
		this.resolvePromise()
	}

	getUnretrievedOutput(): string {
		return ""
	}

	getCompletionDetails(): TerminalCompletionDetails {
		return {}
	}

	complete(details?: TerminalCompletionDetails): void {
		this.emit("completed", details)
		this.continue()
	}

	// Mirrors VscodeTerminalProcess.terminate(): report completion, then release the wait
	terminate(): void {
		this.terminateCalls++
		this.complete({ exitCode: undefined, signal: "SIGINT" })
	}

	asResultPromise(): TerminalProcessResultPromise {
		const processWithPromise = this as unknown as FakeTerminalProcess & Partial<TerminalProcessResultPromise>
		processWithPromise.then = this.promise.then.bind(this.promise)
		processWithPromise.catch = this.promise.catch.bind(this.promise)
		processWithPromise.finally = this.promise.finally.bind(this.promise)
		return processWithPromise as TerminalProcessResultPromise
	}
}

interface FakeManager extends ITerminalManager {
	getOrCreateTerminalCalls: number
	commandsRun: string[]
	lastProcess?: FakeTerminalProcess
}

function createManager(options: {
	/** Shell reported by the manager. Omit the property entirely to model a non-interactive manager. */
	interactiveShellPath?: () => string | undefined
	/** Complete the command right after it starts (default), or leave it hanging. */
	hang?: boolean
}): FakeManager {
	const manager = {
		getOrCreateTerminalCalls: 0,
		commandsRun: [] as string[],
		lastProcess: undefined as FakeTerminalProcess | undefined,
		async getOrCreateTerminal(): Promise<TerminalInfo> {
			manager.getOrCreateTerminalCalls++
			return {
				id: 1,
				terminal: { show: () => {} },
				busy: false,
				lastCommand: "",
				lastActive: Date.now(),
			} as unknown as TerminalInfo
		},
		runCommand(_terminalInfo: TerminalInfo, command: string): TerminalProcessResultPromise {
			manager.commandsRun.push(command)
			const process = new FakeTerminalProcess()
			manager.lastProcess = process
			if (!options.hang) {
				setTimeout(() => process.complete({ exitCode: 0, signal: null }), 10)
			}
			return process.asResultPromise()
		},
		processOutput: (outputLines: string[]) => outputLines.join("\n"),
	} as unknown as FakeManager

	if (options.interactiveShellPath) {
		manager.getInteractiveShellPath = options.interactiveShellPath
	}
	return manager
}

function createCallbacks(): CommandExecutorCallbacks {
	return {
		say: async () => undefined,
		ask: async () => ({ response: "messageResponse" }),
		updateBackgroundCommandState: () => {},
		updateClineMessage: async () => {},
		getClineMessages: () => [],
		addToUserMessageContent: () => {},
	}
}

function createExecutor(manager: ITerminalManager): CommandExecutor {
	return new CommandExecutor(
		{
			cwd: "/tmp/workspace",
			taskId: "task-1",
			ulid: "ulid-1",
			terminalExecutionMode: "vscodeTerminal",
			terminalManager: manager,
		},
		createCallbacks(),
	)
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
	const start = Date.now()
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) {
			throw new Error("Condition not met before timeout")
		}
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
}

const INCOMPLETE_COMMAND = 'git commit -m "Fix terminal execution'

describe("CommandExecutor incomplete commands", () => {
	it("refuses an incomplete command without acquiring a terminal", async () => {
		const manager = createManager({ interactiveShellPath: () => "/bin/zsh" })
		const executor = createExecutor(manager)

		const [userRejected, result] = await executor.execute(INCOMPLETE_COMMAND, undefined)

		assert.equal(userRejected, false)
		assert.match(String(result), /was not executed because it is incomplete/)
		assert.match(String(result), /double quote/)
		assert.equal(manager.getOrCreateTerminalCalls, 0)
		assert.deepEqual(manager.commandsRun, [])
		assert.equal(executor.hasActiveForegroundCommand(), false)
	})

	it("runs a complete command", async () => {
		const manager = createManager({ interactiveShellPath: () => "/bin/zsh" })
		const executor = createExecutor(manager)

		const [userRejected, result] = await executor.execute('git commit -m "Fix terminal execution"', undefined)

		assert.equal(userRejected, false)
		assert.match(String(result), /Command executed successfully/)
		assert.deepEqual(manager.commandsRun, ['git commit -m "Fix terminal execution"'])
	})

	it("does not check commands for a manager that has no interactive shell", async () => {
		const manager = createManager({})
		const executor = createExecutor(manager)

		assert.equal(executor.getIncompleteCommandError(INCOMPLETE_COMMAND), undefined)
		await executor.execute(INCOMPLETE_COMMAND, undefined)

		assert.deepEqual(manager.commandsRun, [INCOMPLETE_COMMAND])
	})

	it("does not check commands for a shell it does not model", async () => {
		const manager = createManager({ interactiveShellPath: () => "C:\\Program Files\\PowerShell\\7\\pwsh.exe" })
		const executor = createExecutor(manager)

		await executor.execute(INCOMPLETE_COMMAND, undefined)

		assert.deepEqual(manager.commandsRun, [INCOMPLETE_COMMAND])
	})

	it("allows the command when the shell cannot be resolved", async () => {
		const manager = createManager({
			interactiveShellPath: () => {
				throw new Error("no shell")
			},
		})
		const executor = createExecutor(manager)

		assert.equal(executor.getIncompleteCommandError(INCOMPLETE_COMMAND), undefined)
		await executor.execute(INCOMPLETE_COMMAND, undefined)

		assert.deepEqual(manager.commandsRun, [INCOMPLETE_COMMAND])
	})

	it("reports the same error from getIncompleteCommandError as from execute", async () => {
		const manager = createManager({ interactiveShellPath: () => "/bin/bash" })
		const executor = createExecutor(manager)

		const error = executor.getIncompleteCommandError(INCOMPLETE_COMMAND)
		const [, result] = await executor.execute(INCOMPLETE_COMMAND, undefined)

		assert.ok(error)
		assert.equal(result, error)
		assert.equal(executor.getIncompleteCommandError("ls -la"), undefined)
	})
})

describe("CommandExecutor stopping a foreground command", () => {
	it("releases a command that never completes and reports the cancellation", async () => {
		const manager = createManager({ interactiveShellPath: () => "/bin/zsh", hang: true })
		const executor = createExecutor(manager)

		let settled = false
		const execution = executor.execute("sleep 1000", undefined).finally(() => {
			settled = true
		})

		await waitFor(() => executor.hasActiveForegroundCommand())
		// The command produces no output and never finishes on its own
		await new Promise((resolve) => setTimeout(resolve, 50))
		assert.equal(settled, false)

		const cancelled = await executor.cancelBackgroundCommand()
		assert.equal(cancelled, true)
		assert.equal(manager.lastProcess?.terminateCalls, 1)

		const [userRejected, result] = await execution
		assert.equal(userRejected, true)
		assert.match(String(result), /Command was cancelled by the user/)
		// The VS Code terminal can only be sent Ctrl+C, so the result must not claim it stopped
		assert.match(String(result), /termination could not be confirmed/)
		assert.equal(executor.hasActiveForegroundCommand(), false)
	})

	it("reports no active foreground command once a command has completed", async () => {
		const manager = createManager({ interactiveShellPath: () => "/bin/zsh" })
		const executor = createExecutor(manager)

		assert.equal(executor.hasActiveForegroundCommand(), false)
		await executor.execute("ls -la", undefined)
		assert.equal(executor.hasActiveForegroundCommand(), false)

		const cancelled = await executor.cancelBackgroundCommand()
		assert.equal(cancelled, false)
	})
})
