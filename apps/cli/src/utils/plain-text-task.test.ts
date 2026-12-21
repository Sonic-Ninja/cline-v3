import type { ClineMessage } from "@shared/ExtensionMessage"
import type { Controller } from "@/core/controller"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	subscribeToState: vi.fn(),
	showTaskWithId: vi.fn(),
	cancelRequest: vi.fn(),
}))

vi.mock("@/core/controller/state/subscribeToState", () => ({
	subscribeToState: mocks.subscribeToState,
}))
vi.mock("@/core/controller/task/showTaskWithId", () => ({
	showTaskWithId: mocks.showTaskWithId,
}))
vi.mock("@/core/controller/grpc-handler", () => ({
	getRequestRegistry: () => ({ cancelRequest: mocks.cancelRequest }),
}))

import { runPlainTextTask } from "./plain-text-task"
import { emitTaskStartedMessage } from "./task-start-output"

describe("headless task lifecycle", () => {
	let sendState: (messages: ClineMessage[]) => Promise<void>
	let stdout: ReturnType<typeof vi.spyOn>
	let stderr: ReturnType<typeof vi.spyOn>
	let clock: number
	const complete = (text = "Current result"): ClineMessage[] => [
		{ ts: ++clock, type: "say", say: "completion_result", text },
		{ ts: ++clock, type: "ask", ask: "completion_result", text: "" },
	]

	function createController() {
		const task = {
			taskId: "saved-task",
			taskState: { consecutiveMistakeCount: 0 },
			handleWebviewAskResponse: vi.fn().mockResolvedValue(true),
			getPendingAskIdentity: vi.fn().mockReturnValue({ taskId: "saved-task", askId: "resume-ask" }),
		}
		return {
			task,
			stateManager: {
				getGlobalSettingsKey: vi.fn((key: string): boolean | number => (key === "maxConsecutiveMistakes" ? 3 : false)),
			},
			initTask: vi.fn().mockResolvedValue(undefined),
		}
	}

	beforeEach(() => {
		vi.clearAllMocks()
		clock = Date.now() + 1_000
		stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true)
		stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true)
		mocks.subscribeToState.mockImplementation(async (_controller, _request, callback) => {
			sendState = (messages) => callback({ stateJson: JSON.stringify({ clineMessages: messages }) })
			await sendState([])
		})
		mocks.showTaskWithId.mockImplementation(async () => {
			await sendState([
				{
					ts: ++clock,
					type: "ask",
					ask: "resume_task",
					taskId: "saved-task",
					askId: "resume-ask",
				},
			])
		})
	})

	afterEach(() => {
		vi.restoreAllMocks()
		vi.useRealTimers()
	})

	it("resumes past a historical API failure and waits for the new completion (#9948)", async () => {
		const controller = createController()
		const history: ClineMessage[] = [
			{
				ts: 1,
				type: "ask",
				ask: "api_req_failed",
				text: "Old provider failure",
			},
			{ ts: 2, type: "say", say: "error", text: "Old tool failure" },
			{ ts: 3, type: "say", say: "completion_result", text: "Old result" },
		]
		controller.task.handleWebviewAskResponse.mockImplementation(async () => {
			await sendState([...history, ...complete()])
			return true
		})

		const result = await runPlainTextTask({
			controller: controller as unknown as Controller,
			taskId: "saved-task",
			prompt: "Continue",
		})

		expect(result).toBe(true)
		expect(stdout).toHaveBeenCalledWith("Current result\n")
		expect(mocks.cancelRequest).toHaveBeenCalledOnce()
	})

	it("lets the model correct a current tool error before completing (#9729)", async () => {
		const controller = createController()
		controller.initTask.mockImplementation(async () => {
			await sendState([
				{
					ts: ++clock,
					type: "say",
					say: "error",
					text: "Missing path. Retrying...",
				},
				...complete(),
			])
		})

		const result = await runPlainTextTask({
			controller: controller as unknown as Controller,
			prompt: "Read a file",
		})

		expect(result).toBe(true)
		expect(stderr).toHaveBeenCalledWith("Error: Missing path. Retrying...\n")
		expect(stdout).toHaveBeenCalledWith("Current result\n")
		expect(mocks.cancelRequest).toHaveBeenCalledOnce()
	})

	it("excludes history loaded before the resume response even if its timestamps are ahead of the clock", async () => {
		const controller = createController()
		const history: ClineMessage[] = [
			{
				ts: ++clock,
				type: "ask",
				ask: "api_req_failed",
				text: "Old API failure",
			},
			{ ts: ++clock, type: "say", say: "error", text: "Old tool failure" },
			...complete("Old result"),
			{
				ts: ++clock,
				type: "ask",
				ask: "resume_completed_task",
				taskId: "saved-task",
				askId: "resume-ask",
			},
		]
		mocks.showTaskWithId.mockImplementation(async () => {
			await sendState(history)
			await sendState(history)
		})
		controller.task.handleWebviewAskResponse.mockImplementation(async () => {
			await sendState([...history, ...complete()])
			return true
		})

		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				taskId: "saved-task",
				prompt: "Continue",
			}),
		).resolves.toBe(true)
		expect(stdout).toHaveBeenCalledExactlyOnceWith("Current result\n")
		expect(stderr.mock.calls.flat().join("")).not.toMatch(/Old/)
		expect(controller.task.handleWebviewAskResponse).toHaveBeenCalledExactlyOnceWith(
			"messageResponse",
			"Continue",
			undefined,
			undefined,
			{ taskId: "saved-task", askId: "resume-ask" },
		)
	})

	it("waits for a correlated complete resume ask for the requested task", async () => {
		const controller = createController()
		mocks.showTaskWithId.mockResolvedValueOnce(undefined)
		controller.task.handleWebviewAskResponse.mockImplementation(async () => {
			await sendState(complete())
			return true
		})
		const pending = runPlainTextTask({
			controller: controller as unknown as Controller,
			taskId: "saved-task",
			prompt: "Continue",
		})
		await vi.waitFor(() => expect(mocks.showTaskWithId).toHaveBeenCalled())
		for (const ask of [
			{ ask: "resume_task" },
			{ ask: "resume_task", taskId: "other-task", askId: "other-ask" },
			{
				ask: "resume_task",
				taskId: "saved-task",
				askId: "partial-ask",
				partial: true,
			},
			{ ask: "tool", taskId: "saved-task", askId: "tool-ask" },
		] as const) {
			await sendState([{ ts: ++clock, type: "ask", ...ask }])
			expect(controller.task.handleWebviewAskResponse).not.toHaveBeenCalled()
		}
		controller.task.getPendingAskIdentity.mockReturnValue({ taskId: "saved-task", askId: "ready-ask" })
		await sendState([
			{
				ts: ++clock,
				type: "ask",
				ask: "resume_task",
				taskId: "saved-task",
				askId: "ready-ask",
			},
		])
		await expect(pending).resolves.toBe(true)
		expect(controller.task.handleWebviewAskResponse).toHaveBeenCalledExactlyOnceWith(
			"messageResponse",
			"Continue",
			undefined,
			undefined,
			{ taskId: "saved-task", askId: "ready-ask" },
		)
	})

	it("ignores persisted resume identities until a fresh pending resume is published", async () => {
		const controller = createController()
		controller.task.getPendingAskIdentity.mockReturnValue(undefined)
		mocks.showTaskWithId.mockResolvedValueOnce(undefined)
		controller.task.handleWebviewAskResponse.mockImplementation(async () => {
			await sendState(complete())
			return true
		})
		const pending = runPlainTextTask({ controller: controller as unknown as Controller, taskId: "saved-task", prompt: "Continue" })
		await vi.waitFor(() => expect(mocks.showTaskWithId).toHaveBeenCalled())
		const history: ClineMessage = { ts: ++clock, type: "ask", ask: "resume_task", taskId: "saved-task", askId: "persisted-ask" }
		await sendState([history])
		expect(controller.task.handleWebviewAskResponse).not.toHaveBeenCalled()
		controller.task.getPendingAskIdentity.mockReturnValue({ taskId: "saved-task", askId: "fresh-ask" })
		await sendState([history])
		expect(controller.task.handleWebviewAskResponse).not.toHaveBeenCalled()
		await sendState([{ ...history, ts: ++clock, askId: "fresh-ask" }])
		await expect(pending).resolves.toBe(true)
		expect(controller.task.handleWebviewAskResponse).toHaveBeenCalledExactlyOnceWith(
			"messageResponse", "Continue", undefined, undefined, { taskId: "saved-task", askId: "fresh-ask" },
		)
	})

	it("does not route a captured resume response to a replacement Task with the same ID", async () => {
		const controller = createController()
		const original = controller.task
		const replacement = createController().task
		mocks.showTaskWithId.mockImplementationOnce(async () => {
			original.getPendingAskIdentity.mockReturnValue({ taskId: "saved-task", askId: "original-ask" })
			await sendState([
				{
					ts: ++clock,
					type: "ask",
					ask: "resume_task",
					taskId: "saved-task",
					askId: "original-ask",
				},
			])
			controller.task = replacement
		})
		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				taskId: "saved-task",
				prompt: "Continue",
			}),
		).resolves.toBe(false)
		expect(original.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(replacement.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(stderr).toHaveBeenCalledWith("Error: Task changed before its resume request was answered\n")
	})

	it("fails a stale resume token without retargeting a newer ask on the same Task", async () => {
		const controller = createController()
		controller.task.handleWebviewAskResponse.mockResolvedValueOnce(false)
		mocks.showTaskWithId.mockImplementationOnce(async () => {
			controller.task.getPendingAskIdentity.mockReturnValue({ taskId: "saved-task", askId: "expired-ask" })
			await sendState([
				{
					ts: ++clock,
					type: "ask",
					ask: "resume_task",
					taskId: "saved-task",
					askId: "expired-ask",
				},
			])
			controller.task.getPendingAskIdentity.mockReturnValue({ taskId: "saved-task", askId: "new-ask" })
			await sendState([
				{
					ts: ++clock,
					type: "ask",
					ask: "resume_task",
					taskId: "saved-task",
					askId: "new-ask",
				},
			])
		})
		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				taskId: "saved-task",
				prompt: "Continue",
			}),
		).resolves.toBe(false)
		expect(controller.task.handleWebviewAskResponse).toHaveBeenCalledExactlyOnceWith(
			"messageResponse",
			"Continue",
			undefined,
			undefined,
			{ taskId: "saved-task", askId: "expired-ask" },
		)
		expect(stderr).toHaveBeenCalledWith("Error: Task resume request expired\n")
	})

	it("waits for the final ask, prints the actual completion once, and clears its explicit timeout", async () => {
		vi.useFakeTimers()
		const controller = createController()
		let finished = false
		const pending = runPlainTextTask({
			controller: controller as unknown as Controller,
			prompt: "Finish",
			timeoutSeconds: 5,
		})
		pending.then(() => {
			finished = true
		})
		await vi.waitFor(() => expect(controller.initTask).toHaveBeenCalled())
		const messages = complete()
		await sendState(messages.slice(0, 1))
		await sendState(messages.slice(0, 1))
		expect(finished).toBe(false)
		await sendState(messages)
		await expect(pending).resolves.toBe(true)
		await sendState([...messages, { ts: ++clock, type: "ask", ask: "api_req_failed", text: "Late failure" }])
		expect(stdout).toHaveBeenCalledExactlyOnceWith("Current result\n")
		expect(mocks.cancelRequest).toHaveBeenCalledOnce()
		expect(vi.getTimerCount()).toBe(0)
	})

	it("accepts a partial completion finalized at the run-start millisecond", async () => {
		const controller = createController()
		vi.spyOn(Date, "now").mockReturnValue(clock)
		controller.initTask.mockImplementation(async () => {
			await sendState([
				{
					ts: clock,
					type: "say",
					say: "completion_result",
					text: "Draft",
					partial: true,
				},
			])
			await sendState([
				{
					ts: clock,
					type: "say",
					say: "completion_result",
					text: "Final",
					partial: false,
				},
				{ ts: clock, type: "ask", ask: "completion_result", text: "" },
			])
		})
		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				prompt: "Finish",
			}),
		).resolves.toBe(true)
		expect(stdout).toHaveBeenCalledExactlyOnceWith("Final\n")
	})

	it.each([
		{
			type: "ask",
			ask: "api_req_failed",
			text: "Provider authentication failed",
		},
		{ type: "ask", ask: "mistake_limit_reached", text: "Too many mistakes" },
		{
			type: "say",
			say: "error_retry",
			text: JSON.stringify({ failed: true, errorMessage: "Retries exhausted" }),
		},
		{
			type: "ask",
			ask: "resume_task",
			taskId: "saved-task",
			askId: "resume-ask",
			text: "",
		},
	] as const)("returns failure for a current terminal event: $ask $say", async (event) => {
		vi.useFakeTimers()
		const controller = createController()
		controller.initTask.mockImplementation(async () => {
			await sendState([{ ...event, ts: ++clock }, ...complete("Must not succeed")])
		})
		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				prompt: "Finish",
				timeoutSeconds: 5,
			}),
		).resolves.toBe(false)
		expect(stdout).not.toHaveBeenCalled()
		expect(stderr.mock.calls.flat().join("")).toMatch(/Error:/)
		expect(mocks.cancelRequest).toHaveBeenCalledOnce()
		expect(vi.getTimerCount()).toBe(0)
	})

	it("reports the legacy YOLO mistake-limit failure without waiting for an ask", async () => {
		const controller = createController()
		controller.task.taskState.consecutiveMistakeCount = 3
		controller.stateManager.getGlobalSettingsKey.mockImplementation((key) =>
			key === "maxConsecutiveMistakes" ? 3 : key === "yoloModeToggled",
		)
		controller.initTask.mockImplementation(async () => {
			await sendState([
				{
					ts: ++clock,
					type: "say",
					say: "error",
					text: "Task failed: too many mistakes",
				},
			])
		})
		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				prompt: "Finish",
			}),
		).resolves.toBe(false)
		expect(stdout).not.toHaveBeenCalled()
	})

	it("observes cancellation metadata added to an already-seen request", async () => {
		const controller = createController()
		const request: ClineMessage = {
			ts: ++clock,
			type: "say",
			say: "api_req_started",
			text: "{}",
		}
		controller.initTask.mockImplementation(async () => {
			await sendState([request])
			await sendState([
				{
					...request,
					text: JSON.stringify({ cancelReason: "user_cancelled" }),
				},
			])
		})
		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				prompt: "Finish",
			}),
		).resolves.toBe(false)
		expect(stdout).not.toHaveBeenCalled()
		expect(stderr).toHaveBeenCalledWith("Error: Task cancelled\n")
	})

	it("keeps the provider diagnostic when an interrupted stream cannot retry", async () => {
		const controller = createController()
		const request: ClineMessage = {
			ts: ++clock,
			type: "say",
			say: "api_req_started",
			text: "{}",
		}
		controller.initTask.mockImplementation(async () => {
			await sendState([request])
			await sendState([
				{
					...request,
					text: JSON.stringify({
						cancelReason: "streaming_failed",
						streamingFailedMessage: "Stream idle timeout: provider stopped sending data",
					}),
				},
				{
					ts: ++clock,
					type: "ask",
					ask: "resume_task",
					taskId: "saved-task",
					askId: "resume-ask",
				},
			])
		})
		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				prompt: "Finish",
			}),
		).resolves.toBe(false)
		expect(stderr).toHaveBeenCalledWith("Error: Stream idle timeout: provider stopped sending data\n")
		expect(stdout).not.toHaveBeenCalled()
	})

	it("allows the core's automatic stream retry to reinitialize the task", async () => {
		const controller = createController()
		controller.initTask.mockImplementation(async () => {
			const request: ClineMessage = {
				ts: ++clock,
				type: "say",
				say: "api_req_started",
				text: "{}",
			}
			await sendState([request])
			const retry: ClineMessage = {
				ts: ++clock,
				type: "say",
				say: "error_retry",
				text: JSON.stringify({ attempt: 1, maxAttempts: 3 }),
			}
			const history = [
				{
					...request,
					text: JSON.stringify({ cancelReason: "streaming_failed" }),
				},
				retry,
			]
			await sendState(history)
			await sendState([
				...history,
				{
					ts: ++clock,
					type: "ask",
					ask: "resume_task",
					taskId: "saved-task",
					askId: "resume-ask",
				},
			])
			await sendState([...history, { ts: ++clock, type: "say", say: "api_req_started", text: "{}" }, ...complete()])
		})
		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				prompt: "Finish",
			}),
		).resolves.toBe(true)
	})

	it("reports subscription startup failure and releases the subscription", async () => {
		const controller = createController()
		mocks.subscribeToState.mockRejectedValueOnce(new Error("Cannot read state"))
		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				prompt: "Finish",
				jsonOutput: true,
			}),
		).resolves.toBe(false)
		expect(stdout).toHaveBeenCalledExactlyOnceWith('{"type":"error","message":"Cannot read state"}\n')
		expect(controller.initTask).not.toHaveBeenCalled()
		expect(mocks.cancelRequest).toHaveBeenCalledOnce()
	})

	it("reports unrecoverable task startup failure without printing a completion", async () => {
		const controller = createController()
		controller.initTask.mockRejectedValueOnce(new Error("Cannot initialize task"))
		await expect(
			runPlainTextTask({
				controller: controller as unknown as Controller,
				prompt: "Finish",
			}),
		).resolves.toBe(false)
		expect(stdout).not.toHaveBeenCalled()
		expect(stderr).toHaveBeenCalledWith("Error: Cannot initialize task\n")
	})

	it("applies the explicit timeout while waiting for history readiness and never sends a late prompt", async () => {
		vi.useFakeTimers()
		const controller = createController()
		mocks.showTaskWithId.mockResolvedValueOnce(undefined)
		const pending = runPlainTextTask({
			controller: controller as unknown as Controller,
			taskId: "saved-task",
			prompt: "Continue",
			timeoutSeconds: 1,
		})
		await vi.advanceTimersByTimeAsync(1_000)
		await expect(pending).resolves.toBe(false)
		await sendState([
			{
				ts: ++clock,
				type: "ask",
				ask: "resume_task",
				taskId: "saved-task",
				askId: "resume-ask",
			},
		])
		expect(controller.task.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(stdout).not.toHaveBeenCalled()
		expect(stderr).toHaveBeenCalledWith("Error: Timeout\n")
		expect(mocks.cancelRequest).toHaveBeenCalledOnce()
		expect(vi.getTimerCount()).toBe(0)
	})
})

describe("emitTaskStartedMessage", () => {
	afterEach(() => {
		vi.restoreAllMocks()
	})

	it("writes structured task_started JSON to stdout in json mode", () => {
		const stdoutWriteSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true)
		const stderrWriteSpy = vi
			.spyOn(process.stderr, "write")
			.mockImplementation(() => true)

		emitTaskStartedMessage("task-123", true)

		expect(stdoutWriteSpy).toHaveBeenCalledWith('{"type":"task_started","taskId":"task-123"}\n')
		expect(stderrWriteSpy).not.toHaveBeenCalled()
	})

	it("writes human-readable task started line to stderr in non-json mode", () => {
		const stdoutWriteSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true)
		const stderrWriteSpy = vi
			.spyOn(process.stderr, "write")
			.mockImplementation(() => true)

		emitTaskStartedMessage("task-456", false)

		expect(stderrWriteSpy).toHaveBeenCalledWith("Task started: task-456\n")
		expect(stdoutWriteSpy).not.toHaveBeenCalled()
	})
})
