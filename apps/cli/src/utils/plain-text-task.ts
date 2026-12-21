/**
 * Plain-text task runner for non-TTY environments (piped output, file redirection)
 * Optimized for CI/CD and piping - only outputs the final completion result to stdout.
 *
 * Design goals:
 * - stdout: Only the final completion result text (no prefix) - perfect for piping
 * - stderr: Errors and verbose output (won't break pipes)
 * - Enables workflows like: git diff | cline 'explain' | cline 'summarize'
 */

/* eslint-disable no-console */
// Console output is intentional here for plain text mode

import { randomUUID } from "node:crypto"
import type { ClineApiReqInfo, ClineMessage, ExtensionState } from "@shared/ExtensionMessage"
import { StringRequest } from "@shared/proto/cline/common"
import type { Controller } from "@/core/controller"
import { getRequestRegistry } from "@/core/controller/grpc-handler"
import { subscribeToState } from "@/core/controller/state/subscribeToState"
import { showTaskWithId } from "@/core/controller/task/showTaskWithId"
import { emitTaskStartedMessage } from "./task-start-output"

export interface PlainTextTaskOptions {
	controller: Controller
	/** Prompt for new task or message to send to resumed task */
	prompt?: string
	imageDataUrls?: string[]
	verbose?: boolean
	jsonOutput?: boolean
	/** Timeout in seconds (only applied when explicitly provided) */
	timeoutSeconds?: number
	/** Task ID to resume an existing task */
	taskId?: string
}

/**
 * Run a task with plain text output (no Ink, no ANSI codes)
 * Returns true if task completed successfully, false if error
 *
 * Output behavior:
 * - Non-JSON mode: Only writes final completion_result text to stdout
 * - JSON mode: Streams JSON lines to stdout as messages arrive (unchanged)
 * - Verbose mode: Progress info goes to stderr
 * - Errors: Always go to stderr
 */
export async function runPlainTextTask(options: PlainTextTaskOptions): Promise<boolean> {
	const { controller, prompt, imageDataUrls, verbose, jsonOutput } = options

	type Outcome = { success: true; text: string } | { success: false; error: unknown }
	let resolveCompletion!: (outcome: Outcome) => void
	const completionPromise = new Promise<Outcome>((resolve) => {
		resolveCompletion = resolve
	})
	let settled = false
	const settle = (outcome: Outcome) => {
		if (!settled) {
			settled = true
			resolveCompletion(outcome)
		}
	}
	const fail = (error: unknown) => settle({ success: false, error })

	type ResumeTarget = {
		task: NonNullable<Controller["task"]>
		identity: { taskId: string; askId: string }
	}
	let resolveResumeReady!: (target: ResumeTarget) => void
	const resumeReady = new Promise<ResumeTarget>((resolve) => {
		resolveResumeReady = resolve
	})
	let loadingTask = false
	let runStarted = false
	let runCutoffTs = Date.now()
	let completionText = ""
	let retryPending = false
	let lastStreamFailure: string | undefined
	let hasEmittedTaskStarted = false
	const processedMessages = new Map<string, string>()
	const historicalMessages = new Set<string>()
	const isViewTaskOnly = Boolean(options.taskId) && !prompt
	const requestId = `cline-cli-plain-text-task-${randomUUID()}`
	let timeout: ReturnType<typeof setTimeout> | undefined

	const emitTaskStarted = () => {
		const taskId = controller.task?.taskId
		if (!hasEmittedTaskStarted && taskId) {
			emitTaskStartedMessage(taskId, Boolean(jsonOutput))
			hasEmittedTaskStarted = true
		}
	}

	const processMessage = (message: ClineMessage) => {
		if (settled) return
		const key = `${message.ts}:${message.type}:${message.say ?? message.ask}`
		if (!runStarted) historicalMessages.add(key)
		if (message.partial) return

		// Request metadata can change in-place when a stream is cancelled or retried.
		// Compare content too, while suppressing identical full-state replays.
		const serialized = JSON.stringify(message)
		if (processedMessages.get(key) === serialized) return
		const firstObservation = !processedMessages.has(key)
		processedMessages.set(key, serialized)
		const current =
			runStarted && message.ts >= runCutoffTs && !historicalMessages.has(key)
		const viewingHistory = isViewTaskOnly && loadingTask
		if (current) emitTaskStarted()
		if (jsonOutput) {
			process.stdout.write(serialized + "\n")
		} else if (current || viewingHistory) {
			handleMessageForPipeMode(message, verbose || false)
		}
		if (!current && !viewingHistory) return

		if (message.say === "completion_result") {
			completionText = message.text ?? ""
		} else if (message.ask === "completion_result") {
			// The final ask follows checkpoint saving and completion hooks. A preceding
			// say is only result presentation, not a safe point to dispose the task.
			settle({ success: true, text: message.text || completionText })
		} else if (current) {
			if (
				message.ask === "api_req_failed" ||
				message.ask === "mistake_limit_reached"
			) {
				fail(message.text || "Task recovery requires user input")
			} else if (message.say === "error_retry") {
				const retry = JSON.parse(message.text || "{}") as {
					failed?: boolean
					errorMessage?: string
				}
				if (retry.failed)
					fail(retry.errorMessage || "Task recovery attempts exhausted")
				else retryPending = true
			} else if (message.say === "api_req_started") {
				const request = JSON.parse(message.text || "{}") as ClineApiReqInfo
				if (firstObservation) {
					retryPending = false
					lastStreamFailure = undefined
				}
				if (request.streamingFailedMessage) lastStreamFailure = request.streamingFailedMessage
				if (request.cancelReason === "user_cancelled") fail("Task cancelled")
			} else if (
				message.ask === "resume_task" ||
				message.ask === "resume_completed_task"
			) {
				if (!retryPending) fail(lastStreamFailure || "Task interrupted before completion")
			} else if (
				message.say === "error" &&
				controller.stateManager.getGlobalSettingsKey("yoloModeToggled") &&
				controller.task &&
				controller.task.taskState.consecutiveMistakeCount >=
					controller.stateManager.getGlobalSettingsKey("maxConsecutiveMistakes")
			) {
				// The legacy YOLO loop ends without a follow-up ask at its mistake limit.
				fail(message.text || "Task mistake limit reached")
			}
			// Other say:error messages are tool/API diagnostics. The legacy loop may
			// correct them or retry; only its terminal outcome determines our exit.
		}
	}

	const startAndWait = async (): Promise<Outcome> => {
		await subscribeToState(
			controller,
			{},
			async ({ stateJson }) => {
				if (settled) return
				try {
					const state = JSON.parse(stateJson) as ExtensionState
					const messages = state.clineMessages ?? []
					for (const message of messages) processMessage(message)
					const last = messages.at(-1)
					const task = controller.task
					const pendingResume =
						last?.ask === "resume_task" || last?.ask === "resume_completed_task"
							? task?.getPendingAskIdentity(last.ask)
							: undefined
					if (
						loadingTask &&
						!last?.partial &&
						task &&
						task.taskId === options.taskId &&
						last?.taskId === task.taskId &&
						last.askId &&
						pendingResume?.taskId === last.taskId &&
						pendingResume.askId === last.askId &&
						(last?.ask === "resume_task" || last?.ask === "resume_completed_task")
					) {
						resolveResumeReady({
							task,
							identity: { taskId: last.taskId, askId: last.askId },
						})
						if (isViewTaskOnly && !settled) fail("Task is not complete; provide a prompt to resume it")
					}
				} catch (error) {
					fail(error)
				}
			},
			requestId,
		)
		if (settled) return completionPromise
		if (options.taskId) {
			loadingTask = true
			await showTaskWithId(controller, StringRequest.create({ value: options.taskId }))
			if (settled) return completionPromise
			emitTaskStarted()
			// Loading is asynchronous in the legacy controller. Wait for its actual
			// resume ask, not an arbitrary delay that can race disk I/O and lose input.
			const target = await Promise.race([resumeReady, completionPromise.then(() => undefined)])
			if (settled) return completionPromise
			if (prompt && target) {
				if (controller.task !== target.task) throw new Error("Task changed before its resume request was answered")
				runCutoffTs = Date.now()
				runStarted = true
				const accepted = await target.task.handleWebviewAskResponse(
					"messageResponse",
					prompt,
					imageDataUrls,
					undefined,
					target.identity,
				)
				if (!accepted) throw new Error("Task resume request expired")
			}
		} else if (prompt) {
			runCutoffTs = Date.now()
			runStarted = true
			await controller.initTask(prompt, imageDataUrls)
			if (!settled) emitTaskStarted()
		} else {
			throw new Error("Either taskId or prompt must be provided")
		}
		return completionPromise
	}

	let outcome: Outcome
	try {
		if (options.timeoutSeconds) {
			timeout = setTimeout(() => fail(new Error("Timeout")), options.timeoutSeconds * 1000)
		}
		// Completion never rejects before startup has been awaited. Racing also
		// applies an explicit timeout to slow task loading, without extending it.
		outcome = await Promise.race([startAndWait(), completionPromise])
	} catch (error) {
		fail(error)
		outcome = { success: false, error }
	} finally {
		if (timeout) clearTimeout(timeout)
		getRequestRegistry().cancelRequest(requestId)
	}

	if (!outcome.success) {
		const errMsg = outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
		if (jsonOutput) process.stdout.write(JSON.stringify({ type: "error", message: errMsg }) + "\n")
		else process.stderr.write(`Error: ${errMsg}\n`)
	} else if (!jsonOutput && !verbose) {
		process.stdout.write(outcome.text + "\n")
	}
	return outcome.success
}

/**
 * Handle a message in pipe-optimized mode (non-JSON)
 * - Assistant response text (say: "text") is passed to the callback for buffering
 * - Errors go to stderr
 * - Verbose output goes to stderr
 * - Nothing else goes to stdout (stdout is reserved for final result only)
 */
function handleMessageForPipeMode(message: ClineMessage, verbose: boolean): void {
	const fullText = message.text ?? ""

	if (message.type === "say") {
		if (message.say === "error") {
			// Errors always go to stderr
			process.stderr.write(`Error: ${fullText}\n`)
		} else if (verbose) {
			// Verbose output goes to stderr so it doesn't interfere with piped stdout
			if (message.say === "task") {
				process.stderr.write(`${fullText}\n`)
			} else if (message.say === "text" && fullText) {
				process.stderr.write(`${fullText}\n`)
			} else if (message.say === "api_req_started") {
				process.stderr.write(`API request started\n`)
			} else if (message.say === "api_req_finished") {
				process.stderr.write(`API request finished\n`)
			} else if (message.say === "completion_result" && fullText) {
				process.stderr.write(`${fullText}\n`)
			} else if (fullText) {
				process.stderr.write(`${message.say}: ${fullText}\n`)
			}
		}
	} else if (message.type === "ask") {
		if (message.ask === "api_req_failed") {
			// Errors always go to stderr
			process.stderr.write(`Error: API request failed: ${fullText}\n`)
		} else if (message.ask === "tool" || message.ask === "command" || message.ask === "browser_action_launch") {
			// These require approval - warn via stderr
			process.stderr.write(`Waiting for approval (use --yolo for auto-approve): ${message.ask}\n`)
		} else if (verbose) {
			// Verbose output goes to stderr
			if (message.ask === "plan_mode_respond" || message.ask === "act_mode_respond") {
				if (fullText) {
					process.stderr.write(`${fullText}\n`)
				}
			} else if (message.ask === "completion_result") {
				process.stderr.write(`Task completed\n`)
			} else if (fullText) {
				process.stderr.write(`Question: ${fullText}\n`)
			}
		}
	}
}
