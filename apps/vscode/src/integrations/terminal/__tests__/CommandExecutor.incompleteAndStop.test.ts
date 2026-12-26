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
 *   3. Each running command is identified by the timestamp of its chat message, so a stop
 *      request acts on the command it names and not on another one that happens to be running.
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
	/** Every process started, in the order the commands were run. */
	processes: FakeTerminalProcess[]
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
		processes: [] as FakeTerminalProcess[],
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
			manager.processes.push(process)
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

interface ChatMessage {
	ask?: string
	say?: string
	text?: string
	ts?: number
	commandCompleted?: boolean
}

/**
 * A minimal stand-in for the task's chat: the messages the executor reads and updates, and a
 * record of every running-command report it sends.
 */
function createChat(initialMessages: ChatMessage[] = []) {
	const messages: ChatMessage[] = [...initialMessages]
	const stateUpdates: Array<{ running: boolean; runningCommandTs: number[] }> = []
	const callbacks: CommandExecutorCallbacks = {
		say: async () => undefined,
		ask: async () => ({ response: "messageResponse" }),
		updateBackgroundCommandState: (running, runningCommandTs = []) => {
			stateUpdates.push({ running, runningCommandTs: [...runningCommandTs] })
		},
		updateClineMessage: async (index, updates) => {
			Object.assign(messages[index], updates)
		},
		getClineMessages: () => messages,
		addToUserMessageContent: () => {},
	}
	return { messages, stateUpdates, callbacks }
}

function createExecutor(manager: ITerminalManager, callbacks: CommandExecutorCallbacks = createChat().callbacks): CommandExecutor {
	return new CommandExecutor(
		{
			cwd: "/tmp/workspace",
			taskId: "task-1",
			ulid: "ulid-1",
			terminalExecutionMode: "vscodeTerminal",
			terminalManager: manager,
		},
		callbacks,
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

	it("keeps a newer command stoppable after an earlier, still-running command finishes", async () => {
		const manager = createManager({ interactiveShellPath: () => "/bin/zsh", hang: true })
		const executor = createExecutor(manager)

		// Command A times out, so it is left running in the terminal while the task moves on
		const [, firstResult] = await executor.execute("npm run dev", 0.05)
		assert.match(String(firstResult), /timed out/)
		const firstProcess = manager.processes[0]

		// Command B starts and never completes
		let settled = false
		const execution = executor.execute("sleep 1000", undefined).finally(() => {
			settled = true
		})
		await waitFor(() => manager.processes.length === 2)
		const secondProcess = manager.processes[1]

		// Command A finishes on its own while B is still hung. B must stay tracked.
		firstProcess.complete({ exitCode: 0, signal: null })
		await new Promise((resolve) => setTimeout(resolve, 20))
		assert.equal(settled, false)
		assert.equal(executor.hasActiveForegroundCommand(), true)

		const cancelled = await executor.cancelBackgroundCommand()
		assert.equal(cancelled, true)
		assert.equal(secondProcess.terminateCalls, 1)
		assert.equal(firstProcess.terminateCalls, 0)

		const [userRejected, result] = await execution
		assert.equal(userRejected, true)
		assert.match(String(result), /Command was cancelled by the user/)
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

describe("CommandExecutor command identity", () => {
	const FIRST_TS = 100
	const SECOND_TS = 200

	/**
	 * Starts command A (chat message FIRST_TS), which times out and is left running in the
	 * terminal, then command B (chat message SECOND_TS), which never completes and is still awaited.
	 */
	async function startTwoCommands() {
		const chat = createChat([{ say: "command", ts: FIRST_TS, text: "npm run dev" }])
		const manager = createManager({ interactiveShellPath: () => "/bin/zsh", hang: true })
		const executor = createExecutor(manager, chat.callbacks)

		const [, firstResult] = await executor.execute("npm run dev", 0.05)
		assert.match(String(firstResult), /timed out/)

		chat.messages.push({ say: "command_output", ts: 150, text: "server started" })
		chat.messages.push({ ask: "command", ts: SECOND_TS, text: "sleep 1000" })
		let settled = false
		const execution = executor.execute("sleep 1000", undefined).finally(() => {
			settled = true
		})
		await waitFor(() => manager.processes.length === 2)

		return {
			chat,
			manager,
			executor,
			execution,
			isSettled: () => settled,
			first: manager.processes[0],
			second: manager.processes[1],
		}
	}

	it("reports which commands are running by the timestamp of their chat message", async () => {
		const { chat, executor, execution, first } = await startTwoCommands()
		assert.deepEqual(chat.stateUpdates.at(-1), { running: true, runningCommandTs: [FIRST_TS, SECOND_TS] })

		// One command finishing must not hide the other, which is still running
		first.complete({ exitCode: 0, signal: null })
		assert.deepEqual(chat.stateUpdates.at(-1), { running: true, runningCommandTs: [SECOND_TS] })

		await executor.cancelBackgroundCommand(SECOND_TS)
		await execution
		assert.deepEqual(chat.stateUpdates.at(-1), { running: false, runningCommandTs: [] })
	})

	it("stops only the command that is named", async () => {
		const { chat, executor, execution, isSettled, first, second } = await startTwoCommands()

		// Stop the earlier command from its own row while the later one is still awaited
		assert.equal(await executor.cancelBackgroundCommand(FIRST_TS), true)
		assert.equal(first.terminateCalls, 1)
		assert.equal(second.terminateCalls, 0)
		assert.equal(isSettled(), false)
		assert.equal(executor.hasActiveForegroundCommand(), true)
		assert.deepEqual(chat.stateUpdates.at(-1), { running: true, runningCommandTs: [SECOND_TS] })
		// The notice goes under the stopped command's output, not under the later command
		assert.match(String(chat.messages[1].text), /Command stopped by user/)
		assert.equal(chat.messages[2].text, "sleep 1000")

		assert.equal(await executor.cancelBackgroundCommand(SECOND_TS), true)
		assert.equal(second.terminateCalls, 1)
		assert.equal(first.terminateCalls, 1)
		const [userRejected, result] = await execution
		assert.equal(userRejected, true)
		assert.match(String(result), /Command was cancelled by the user/)
	})

	it("stops nothing when the named command is not running", async () => {
		const { chat, executor, execution, first, second } = await startTwoCommands()
		const updatesBefore = chat.stateUpdates.length

		assert.equal(await executor.cancelBackgroundCommand(999), false)
		assert.equal(first.terminateCalls, 0)
		assert.equal(second.terminateCalls, 0)
		assert.equal(chat.stateUpdates.length, updatesBefore)

		await executor.cancelBackgroundCommand(SECOND_TS)
		await execution
		first.complete({ exitCode: 0, signal: null })
	})

	it("does not interrupt a command left running in the VS Code terminal when no command is named", async () => {
		const { executor, execution, first, second } = await startTwoCommands()

		// Task cancel: releases the command the task is waiting on, not the one the user left running
		assert.equal(await executor.cancelBackgroundCommand(), true)
		assert.equal(second.terminateCalls, 1)
		assert.equal(first.terminateCalls, 0)
		await execution
		assert.equal(executor.hasActiveForegroundCommand(), false)

		assert.equal(await executor.cancelBackgroundCommand(), false)
		assert.equal(first.terminateCalls, 0)
		first.complete({ exitCode: 0, signal: null })
	})

	it("marks the finishing command's own row as completed, not the latest command row", async () => {
		const { chat, executor, execution, first } = await startTwoCommands()

		first.complete({ exitCode: 0, signal: null })
		await waitFor(() => chat.messages[0].commandCompleted === true)
		// The later command is still running, so its row must not be marked completed
		assert.equal(chat.messages[2].commandCompleted, undefined)

		await executor.cancelBackgroundCommand(SECOND_TS)
		await execution
		await waitFor(() => chat.messages[2].commandCompleted === true)
	})

	it("never gives two running commands the same chat message", async () => {
		const chat = createChat([{ say: "command", ts: FIRST_TS, text: "npm run dev" }])
		const manager = createManager({ interactiveShellPath: () => "/bin/zsh", hang: true })
		const executor = createExecutor(manager, chat.callbacks)
		await executor.execute("npm run dev", 0.05)

		// A second command starts without a chat message of its own
		const execution = executor.execute("sleep 1000", undefined)
		await waitFor(() => manager.processes.length === 2)
		assert.deepEqual(chat.stateUpdates.at(-1), { running: true, runningCommandTs: [FIRST_TS] })

		assert.equal(await executor.cancelBackgroundCommand(FIRST_TS), true)
		assert.equal(manager.processes[0].terminateCalls, 1)
		assert.equal(manager.processes[1].terminateCalls, 0)

		await executor.cancelBackgroundCommand()
		await execution
	})

	it("does not tie a command that runs without chat messages to an existing command row", async () => {
		const chat = createChat([{ say: "command", ts: FIRST_TS, text: "npm run dev" }])
		const manager = createManager({ interactiveShellPath: () => "/bin/zsh", hang: true })
		const executor = createExecutor(manager, chat.callbacks)

		const execution = executor.execute("sleep 1000", undefined, { suppressUserInteraction: true })
		await waitFor(() => manager.processes.length === 1)
		// Running, but not listed under the unrelated command row
		assert.deepEqual(chat.stateUpdates.at(-1), { running: true, runningCommandTs: [] })
		assert.equal(await executor.cancelBackgroundCommand(FIRST_TS), false)
		assert.equal(manager.processes[0].terminateCalls, 0)

		assert.equal(await executor.cancelBackgroundCommand(), true)
		await execution
	})
})
