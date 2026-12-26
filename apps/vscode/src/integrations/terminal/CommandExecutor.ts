/**
 * CommandExecutor - Unified command execution for all terminal modes.
 *
 * This class handles command execution for both VSCode terminal mode and
 * standalone/CLI mode. It uses the shared CommandOrchestrator for the
 * common orchestration logic (buffering, user interaction, result formatting).
 *
 * The differentiation between modes happens at the TerminalManager level:
 * - VscodeTerminalManager → VscodeTerminalProcess (shell integration)
 * - StandaloneTerminalManager → StandaloneTerminalProcess (child_process)
 *
 * IMPORTANT: Background execution mode uses StandaloneTerminalManager to run
 * commands in hidden terminals without cluttering the visible terminal.
 */

import { findLastIndex } from "@shared/array"
import { ClineToolResponseContent } from "@shared/messages"
import { Logger } from "@/shared/services/Logger"
import { orchestrateCommandExecution } from "./CommandOrchestrator"
import { checkCommandCompleteness, formatIncompleteCommandError } from "./commandCompleteness"
import { StandaloneTerminalManager } from "./standalone/StandaloneTerminalManager"
import type {
	CommandExecutionOptions,
	CommandExecutorCallbacks,
	CommandExecutorConfig,
	ITerminalManager,
	ShellIntegrationWarningTracker,
	TerminalProcessResultPromise,
} from "./types"

/**
 * A command started by this executor that has not completed yet.
 */
interface RunningCommand {
	process: TerminalProcessResultPromise
	command: string
	/** Timestamp of the command's chat message. Undefined when the command has none (e.g. subagent commands). */
	commandTs?: number
	/** True when the command runs in the standalone (background exec) terminal */
	useStandalone: boolean
	/** True while execute() is still waiting for this command */
	awaited: boolean
	/** Set when a stop is requested while execute() is waiting, so execute() reports the cancellation */
	cancelled: boolean
	/** Id of the tracked background command, once the standalone manager has taken the command over */
	backgroundId?: string
}

const isCommandMessage = (message: { ask?: string; say?: string }) => message.ask === "command" || message.say === "command"

/**
 * CommandExecutor - Unified command executor for all terminal modes.
 *
 * Uses the shared CommandOrchestrator for common logic and delegates
 * process management to the appropriate TerminalManager.
 */
export class CommandExecutor {
	private cwd: string
	private taskId: string
	private ulid: string
	private terminalExecutionMode: "vscodeTerminal" | "backgroundExec"
	private terminalManager: ITerminalManager
	private standaloneManager: StandaloneTerminalManager
	private callbacks: CommandExecutorCallbacks

	// Every command that has been started and has not completed yet. A command stays here after
	// execute() returns if it was left running ("Proceed While Running" or a timeout), so that it
	// can still be identified and stopped while later commands run.
	private runningCommands = new Set<RunningCommand>()

	// Track shell integration warnings to determine when to show background terminal suggestion
	private shellIntegrationWarningTracker: ShellIntegrationWarningTracker = {
		timestamps: [],
		lastSuggestionShown: undefined,
	}

	constructor(config: CommandExecutorConfig, callbacks: CommandExecutorCallbacks) {
		this.cwd = config.cwd
		this.taskId = config.taskId
		this.ulid = config.ulid
		this.terminalExecutionMode = config.terminalExecutionMode
		this.terminalManager = config.terminalManager
		this.callbacks = callbacks

		// When in backgroundExec mode, the terminalManager is already a StandaloneTerminalManager
		// created by Task. We should reuse it so that Task.getEnvironmentDetails() can see
		// the terminals and processes we create (for isHot logic, busy terminals, etc.)
		if (config.terminalExecutionMode === "backgroundExec" && config.terminalManager instanceof StandaloneTerminalManager) {
			// Reuse the same instance that Task is using
			this.standaloneManager = config.terminalManager
			Logger.info(`[CommandExecutor] Reusing Task's StandaloneTerminalManager for backgroundExec mode`)
		} else {
			// Create a standalone manager for background execution support.
			this.standaloneManager = new StandaloneTerminalManager()
			Logger.info(`[CommandExecutor] Created new StandaloneTerminalManager`)

			// Copy settings from the provided terminalManager to ensure consistency
			if ("shellIntegrationTimeout" in config.terminalManager) {
				const tm = config.terminalManager as any
				this.standaloneManager.setShellIntegrationTimeout(tm.shellIntegrationTimeout || 4000)
				this.standaloneManager.setTerminalReuseEnabled(tm.terminalReuseEnabled ?? true)
				this.standaloneManager.setTerminalOutputLineLimit(tm.terminalOutputLineLimit || 500)
			}
		}
	}

	/**
	 * Execute a command in the terminal.
	 *
	 * Routing logic:
	 * 1. Background mode commands use StandaloneTerminalManager
	 * 2. Regular commands use the configured terminal manager
	 *
	 * @param command The command to execute
	 * @param timeoutSeconds Optional timeout in seconds
	 * @returns [userRejected, result] tuple
	 */
	async execute(
		command: string,
		timeoutSeconds: number | undefined,
		options?: CommandExecutionOptions,
	): Promise<[boolean, ClineToolResponseContent]> {
		// Strip leading `cd` to workspace from command
		const workspaceCdPrefix = `cd ${this.cwd} && `
		if (command.startsWith(workspaceCdPrefix)) {
			command = command.substring(workspaceCdPrefix.length)
		}

		// Select the appropriate terminal manager
		const useStandalone = options?.useBackgroundExecution || this.terminalExecutionMode === "backgroundExec"
		const manager = useStandalone ? this.standaloneManager : this.terminalManager
		Logger.info(`Executing command in ${useStandalone ? "standalone" : "VSCode"} terminal: ${command}`)

		// An incomplete command (e.g. an unclosed quote) typed into an interactive shell leaves it at a
		// continuation prompt and never completes. Refuse it here, before a terminal is touched, and
		// tell the model what to fix. Managers that run commands non-interactively are not checked.
		const incompleteCommandError = this.getIncompleteCommandError(command, manager)
		if (incompleteCommandError) {
			Logger.info(`Command not executed: ${incompleteCommandError}`)
			return [false, incompleteCommandError]
		}

		// Identify the command by its chat message before it can add messages of its own
		const commandTs = this.resolveCommandTs(options)

		// Get terminal and run command
		const terminalInfo = await manager.getOrCreateTerminal(this.cwd)
		terminalInfo.terminal.show()
		const process = manager.runCommand(terminalInfo, command)

		// Track the command until it completes, not just until this call returns. Each command has
		// its own entry, so an earlier command finishing cannot untrack a newer one: a hung command
		// that is no longer tracked could not be stopped or released on task cancel.
		const running: RunningCommand = { process, command, commandTs, useStandalone, awaited: true, cancelled: false }
		this.runningCommands.add(running)
		const untrack = () => {
			if (this.runningCommands.delete(running)) {
				this.publishRunningCommands()
			}
		}
		process.once("completed", untrack)
		process.once("error", untrack)

		// The orchestrator only knows about its own command starting and finishing. Report the state
		// of all running commands instead, so one command finishing does not hide another that still runs.
		const callbacks: CommandExecutorCallbacks = {
			...this.callbacks,
			updateBackgroundCommandState: () => this.publishRunningCommands(),
		}

		// Use shared orchestration logic
		// The StandaloneTerminalManager handles background command tracking internally
		const result = await orchestrateCommandExecution(process, manager, callbacks, {
			command,
			commandTs,
			timeoutSeconds,
			suppressUserInteraction: options?.suppressUserInteraction,
			// When "Proceed While Running" is triggered, track the command in the manager
			// Returns the log file path so the orchestrator can send it to the UI
			// existingOutput contains all output lines captured so far
			onProceedWhileRunning: useStandalone
				? (existingOutput: string[]) => {
						const backgroundCmd = this.standaloneManager.trackBackgroundCommand(process, command, existingOutput)
						running.backgroundId = backgroundCmd.id
						return { logFilePath: backgroundCmd.logFilePath }
					}
				: undefined,
			showShellIntegrationSuggestion: this.shouldShowBackgroundTerminalSuggestion(),
			terminalType: useStandalone ? "standalone" : "vscode",
		}).finally(() => {
			running.awaited = false
		})

		// If the command was cancelled externally (via cancel button), return a clear cancellation message
		// This ensures the AI agent knows the command was cancelled by the user
		if (running.cancelled) {
			const outputSoFar =
				result.outputLines.length > 0
					? `\nOutput captured before cancellation:\n${manager.processOutput(result.outputLines)}`
					: ""
			// The VS Code terminal can only be sent Ctrl+C, so say when termination is unconfirmed.
			const interruptNote = useStandalone
				? ""
				: " An interrupt was sent to the terminal, but termination could not be confirmed. The command may have been waiting for more input (for example an unclosed quote), so do not repeat it unchanged."
			return [true, `Command was cancelled by the user.${interruptNote}${outputSoFar}`]
		}

		return [result.userRejected, result.result]
	}

	/**
	 * Cancel running commands.
	 *
	 * With a command timestamp, only the command with that chat message is stopped, wherever it
	 * runs. This is what the Stop button of a command uses.
	 *
	 * Without one (task cancel, subagent abort), this cancels:
	 * 1. Every command a caller is still waiting on
	 * 2. Every command running in the standalone (background exec) terminal, including detached ones
	 * A command the user left running in the VS Code terminal is not interrupted in this case.
	 *
	 * @param commandTs Timestamp of the chat message of the command to stop
	 * @returns true if any commands were cancelled, false otherwise
	 */
	async cancelBackgroundCommand(commandTs?: number): Promise<boolean> {
		let cancelled = false
		let matched = false

		for (const running of [...this.runningCommands]) {
			const isTarget = commandTs === undefined ? running.awaited || running.useStandalone : running.commandTs === commandTs
			if (!isTarget) {
				continue
			}
			matched = true
			if (this.stopRunningCommand(running)) {
				cancelled = true
				Logger.info(`Cancelled command: ${running.command}`)
			}
		}

		if (commandTs === undefined) {
			// Background commands the standalone manager still reports as running
			for (const cmd of this.standaloneManager.getRunningBackgroundCommands()) {
				if (this.standaloneManager.cancelBackgroundCommand(cmd.id)) {
					cancelled = true
					Logger.info(`Cancelled background command: ${cmd.command}`)
				}
			}
		}

		// Report the running commands whenever one was targeted, not only when it was still running:
		// a command that had already ended is dropped from the list here too.
		if (matched || cancelled) {
			this.publishRunningCommands()
		}
		if (cancelled) {
			await this.appendCancellationNotice(commandTs)
		}

		return cancelled
	}

	/**
	 * Stop one running command and stop tracking it.
	 * @returns true if the command was asked to stop
	 */
	private stopRunningCommand(running: RunningCommand): boolean {
		if (running.backgroundId) {
			// The standalone manager owns a detached command's log file and timeout, so stop it there
			this.runningCommands.delete(running)
			return this.standaloneManager.cancelBackgroundCommand(running.backgroundId)
		}

		if (typeof running.process.terminate !== "function") {
			return false
		}

		// Lets execute() report the cancellation if it is still waiting for this command
		running.cancelled = running.awaited
		this.runningCommands.delete(running)
		try {
			const termination = running.process.terminate()
			if (termination instanceof Promise) {
				termination.catch((error) => Logger.error("Failed to terminate command", error))
			}
		} catch (error) {
			Logger.error("Failed to terminate command", error)
		}
		return true
	}

	/**
	 * Add a cancellation notice to the output of the cancelled command(s).
	 *
	 * An existing command_output message is modified instead of sending a new say(), to avoid
	 * interfering with any pending ask() dialogs (which would cause "Current ask promise was
	 * ignored" errors).
	 *
	 * @param commandTs The stopped command, or undefined when all commands were cancelled
	 */
	private async appendCancellationNotice(commandTs?: number): Promise<void> {
		// Wait for terminal buffers to flush before updating the message
		// This prevents the cancellation notice from appearing in the middle of output
		await new Promise((resolve) => setTimeout(resolve, 300))

		const messages = this.callbacks.getClineMessages()
		let outputIndex = -1
		if (commandTs === undefined) {
			outputIndex = findLastIndex(messages, (m) => m.ask === "command_output")
		} else {
			// Only the output shown under the stopped command: the messages between its command
			// message and the next command message
			const commandIndex = findLastIndex(messages, (m) => isCommandMessage(m) && m.ts === commandTs)
			for (let i = commandIndex + 1; commandIndex !== -1 && i < messages.length && !isCommandMessage(messages[i]); i++) {
				if (messages[i].ask === "command_output" || messages[i].say === "command_output") {
					outputIndex = i
				}
			}
		}

		if (outputIndex !== -1) {
			const existingText = messages[outputIndex].text || ""
			const cancellationNotice = commandTs === undefined ? "\n\nCommand(s) cancelled by user." : "\n\nCommand stopped by user."
			await this.callbacks.updateClineMessage(outputIndex, {
				text: existingText + cancellationNotice,
			})
		}
	}

	/**
	 * Find the chat message of the command that is about to run.
	 *
	 * The command tools add the command's message ("command" ask or say) right before they execute
	 * it, so it is the latest command message. Commands that run without chat messages (subagent
	 * commands) have none, and a message already owned by a running command is never claimed twice.
	 */
	private resolveCommandTs(options?: CommandExecutionOptions): number | undefined {
		if (options?.suppressUserInteraction) {
			return undefined
		}
		const messages = this.callbacks.getClineMessages()
		const commandIndex = findLastIndex(messages, isCommandMessage)
		const commandTs = commandIndex === -1 ? undefined : messages[commandIndex].ts
		if (commandTs === undefined) {
			return undefined
		}
		for (const running of this.runningCommands) {
			if (running.commandTs === commandTs) {
				return undefined
			}
		}
		return commandTs
	}

	/**
	 * Report which commands are running, by the timestamps of their chat messages.
	 */
	private publishRunningCommands(): void {
		const runningCommandTs: number[] = []
		for (const running of this.runningCommands) {
			if (running.commandTs !== undefined) {
				runningCommandTs.push(running.commandTs)
			}
		}
		this.callbacks.updateBackgroundCommandState(this.runningCommands.size > 0, runningCommandTs)
	}

	/**
	 * Check whether a command would leave an interactive shell waiting for more input.
	 *
	 * @param command The command exactly as it would be sent to the terminal
	 * @param manager The terminal manager that would run it (defaults to the configured one for this executor's mode)
	 * @returns An error message for the model if the command is definitely incomplete, otherwise undefined
	 */
	getIncompleteCommandError(command: string, manager?: ITerminalManager): string | undefined {
		const targetManager: ITerminalManager =
			manager ?? (this.terminalExecutionMode === "backgroundExec" ? this.standaloneManager : this.terminalManager)
		try {
			const shellPath = targetManager.getInteractiveShellPath?.()
			const issue = checkCommandCompleteness(command, shellPath)
			return issue ? formatIncompleteCommandError(issue) : undefined
		} catch (error) {
			// The check must never block a command because of its own failure.
			Logger.error("Command completeness check failed, allowing the command", error)
			return undefined
		}
	}

	/**
	 * Check if there is a command that cancelBackgroundCommand() without a timestamp would stop:
	 * one that is still being awaited, or one running in the standalone terminal.
	 * Used on task abort so a hung command does not keep its wait and terminal alive.
	 */
	hasActiveForegroundCommand(): boolean {
		for (const running of this.runningCommands) {
			if (running.awaited || running.useStandalone) {
				return true
			}
		}
		return false
	}

	/**
	 * Check if there are any active background commands.
	 * Delegates to StandaloneTerminalManager.
	 */
	hasActiveBackgroundCommand(): boolean {
		return this.standaloneManager.hasActiveBackgroundCommands()
	}

	/**
	 * Get a summary of background commands for environment details.
	 * Delegates to StandaloneTerminalManager which tracks multiple commands.
	 */
	getBackgroundCommandSummary(): string | undefined {
		const summary = this.standaloneManager.getBackgroundCommandsSummary()
		return summary || undefined
	}

	/**
	 * Determines whether to show the background terminal suggestion.
	 * Shows suggestion if there have been 3+ shell integration warnings in the last hour,
	 * and we haven't shown the suggestion in the last hour.
	 *
	 * @returns true if the suggestion should be shown, false otherwise
	 */
	private shouldShowBackgroundTerminalSuggestion(): boolean {
		const oneHourAgo = Date.now() - 60 * 60 * 1000

		// Clean old timestamps (older than 1 hour)
		this.shellIntegrationWarningTracker.timestamps = this.shellIntegrationWarningTracker.timestamps.filter(
			(ts) => ts > oneHourAgo,
		)

		// Add current warning
		this.shellIntegrationWarningTracker.timestamps.push(Date.now())

		// Check if we've shown suggestion recently (within last hour)
		if (
			this.shellIntegrationWarningTracker.lastSuggestionShown &&
			Date.now() - this.shellIntegrationWarningTracker.lastSuggestionShown < 60 * 60 * 1000
		) {
			return false
		}

		// Show suggestion if 3+ warnings in last hour
		if (this.shellIntegrationWarningTracker.timestamps.length >= 3) {
			this.shellIntegrationWarningTracker.lastSuggestionShown = Date.now()
			return true
		}

		return false
	}
}
