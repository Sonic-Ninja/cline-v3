import { EventEmitter } from "node:events"
import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk"
import type { ClineMessage } from "@shared/ExtensionMessage"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	createController: vi.fn(),
	initializeEndpoint: vi.fn(),
	initializeStateManager: vi.fn(),
	initializeErrorService: vi.fn(),
	isErrorServiceInitialized: vi.fn(),
	errorService: { dispose: vi.fn() },
	stateManager: {
		getGlobalSettingsKey: vi.fn(),
		flushPendingState: vi.fn().mockResolvedValue(undefined),
		dispose: vi.fn(),
	},
}))

vi.mock("@/core/controller", () => ({
	Controller: class {
		constructor() {
			return mocks.createController()
		}
	},
}))
vi.mock("@/core/controller/slash/getAvailableSlashCommands", () => ({
	getAvailableSlashCommands: vi.fn().mockResolvedValue({ commands: [] }),
}))
vi.mock("@/core/storage/disk", () => ({ setRuntimeHooksDir: vi.fn() }))
vi.mock("@/core/storage/StateManager", () => ({
	StateManager: { get: () => mocks.stateManager, initialize: mocks.initializeStateManager },
}))
vi.mock("@/config.js", () => ({ ClineEndpoint: { initialize: mocks.initializeEndpoint } }))
vi.mock("@/hosts/external/AuthHandler.js", () => ({ AuthHandler: {} }))
vi.mock("@/hosts/external/ExternalCommentReviewController.js", () => ({ ExternalCommentReviewController: class {} }))
vi.mock("@/hosts/external/ExternalWebviewProvider.js", () => ({ ExternalWebviewProvider: class {} }))
vi.mock("@/hosts/host-provider.js", () => ({ HostProvider: {} }))
vi.mock("@/integrations/editor/FileEditProvider", () => ({ FileEditProvider: class {} }))
vi.mock("@/integrations/openai-codex/oauth", () => ({ openAiCodexOAuthManager: {} }))
vi.mock("@/integrations/terminal/index.js", () => ({ StandaloneTerminalManager: class {} }))
vi.mock("@/services/auth/AuthService.js", () => ({ AuthService: {} }))
vi.mock("@/services/error/ErrorService", () => ({
	ErrorService: {
		initialize: mocks.initializeErrorService,
		isInitialized: mocks.isErrorServiceInitialized,
	},
}))
vi.mock("@/shared/services/Logger.js", () => ({
	Logger: { debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock("@/utils/env", () => ({ openExternal: vi.fn() }))
vi.mock("../acp/ACPDiffViewProvider.js", () => ({ ACPDiffViewProvider: class {} }))
vi.mock("../acp/ACPHostBridgeClientProvider.js", () => ({ ACPHostBridgeClientProvider: class {} }))
vi.mock("../acp/AcpTerminalManager.js", () => ({ AcpTerminalManager: class {} }))
vi.mock("../utils/auth", () => ({ isAuthConfigured: vi.fn().mockResolvedValue(true) }))
vi.mock("../utils/openrouter-models", () => ({ fetchOpenRouterModels: vi.fn(), usesOpenRouterModels: () => false }))
vi.mock("../vscode-context.js", () => ({ initializeCliContext: () => ({ extensionContext: {} }) }))

import { ClineAgent } from "./ClineAgent"

class FakeMessages extends EventEmitter {
	private readonly messages: ClineMessage[] = []

	getClineMessages(): ClineMessage[] {
		return this.messages
	}

	add(message: ClineMessage): void {
		if (message.type === "ask" && !message.partial) {
			message = { taskId: "test-task", askId: `ask-${message.ts}`, ...message }
		}
		this.messages.push(message)
		this.emit("clineMessagesChanged", {
			type: "add",
			messages: this.messages,
			message,
		})
	}
}

function createTask() {
	const messageStateHandler = new FakeMessages()
	return {
		taskId: "test-task",
		messageStateHandler,
		getPendingAskIdentity: vi.fn((type?: string) => {
			const message = messageStateHandler.getClineMessages().at(-1)
			return message?.type === "ask" &&
				!message.partial &&
				message.taskId &&
				message.askId &&
				(!type || message.ask === type)
				? { taskId: message.taskId, askId: message.askId }
				: undefined
		}),
		handleWebviewAskResponse: vi.fn().mockResolvedValue(true),
		abortTask: vi.fn().mockResolvedValue(undefined),
	}
}

function deferred() {
	let resolve!: () => void
	const promise = new Promise<void>((done) => {
		resolve = done
	})
	return { promise, resolve }
}

function createController(task: ReturnType<typeof createTask>) {
	const taskListeners = new Set<() => void>()
	const controller = {
		task: undefined as ReturnType<typeof createTask> | undefined,
		onTaskChanged: (listener: () => void) => {
			taskListeners.add(listener)
			return () => {
				taskListeners.delete(listener)
			}
		},
		replaceTask: (replacement: ReturnType<typeof createTask> | undefined) => {
			controller.task = replacement
			for (const listener of taskListeners) listener()
		},
		taskListeners,
		stateManager: mocks.stateManager,
		getStateToPostToWebview: vi.fn().mockResolvedValue({ mode: "act" }),
		initTask: vi.fn(async () => {
			controller.task = task
		}),
		reinitExistingTaskFromId: vi.fn(async () => {
			controller.replaceTask(task)
		}),
		cancelTask: vi.fn(async () => {
			controller.task = undefined
		}),
		dispose: vi.fn().mockResolvedValue(undefined),
	}
	return controller
}

describe("ClineAgent turn lifecycle", () => {
	let agent: ClineAgent
	let task: ReturnType<typeof createTask>
	let controller: ReturnType<typeof createController>
	let sessionId: string

	beforeEach(async () => {
		vi.clearAllMocks()
		mocks.initializeEndpoint.mockReset().mockResolvedValue(undefined)
		mocks.initializeStateManager.mockReset().mockResolvedValue(mocks.stateManager)
		mocks.stateManager.dispose.mockReset().mockResolvedValue(undefined)
		mocks.initializeErrorService.mockReset().mockResolvedValue(mocks.errorService)
		mocks.isErrorServiceInitialized.mockReset().mockReturnValue(false)
		mocks.errorService.dispose.mockReset().mockResolvedValue(undefined)
		task = createTask()
		controller = createController(task)
		mocks.createController.mockReturnValue(controller)
		agent = new ClineAgent({})
		vi.spyOn(agent, "initializeHostProvider").mockImplementation(() => {})
		const session = await agent.newSession({ cwd: "/test/workspace", mcpServers: [] })
		sessionId = session.sessionId
	})

	afterEach(async () => {
		await agent.shutdown()
	})

	const promptContent = [{ type: "text" as const, text: "Continue the task" }]

	it("waits for the loaded session's correlated resume ask before delivering its first prompt", async () => {
		agent.sessions.get(sessionId)!.isLoadedFromHistory = true
		task.taskId = sessionId
		const settled = vi.fn()
		const pending = agent.prompt({ sessionId, prompt: promptContent }).then((result) => {
			settled()
			return result
		})
		await vi.waitFor(() => expect(controller.reinitExistingTaskFromId).toHaveBeenCalledWith(sessionId))
		expect(task.handleWebviewAskResponse).not.toHaveBeenCalled()
		task.handleWebviewAskResponse.mockImplementation(async () => {
			task.messageStateHandler.add({
				ts: 2,
				type: "ask",
				ask: "completion_result",
				text: "Done",
				taskId: sessionId,
			})
			return true
		})
		task.messageStateHandler.add({
			ts: 1,
			type: "ask",
			ask: "resume_task",
			taskId: sessionId,
			askId: "loaded-resume",
		})
		await expect(pending).resolves.toEqual({ stopReason: "end_turn" })
		expect(task.handleWebviewAskResponse).toHaveBeenCalledExactlyOnceWith("messageResponse", "Continue the task", [], [], {
			taskId: sessionId,
			askId: "loaded-resume",
		})
		expect(settled).toHaveBeenCalledOnce()
		expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(0)
	})

	it("does not reuse a delayed permission for a different ask in the same task", async () => {
		const oldPermission = deferred()
		const newPermission = deferred()
		const permissionHandler = vi
			.fn()
			.mockImplementationOnce(async () => {
				await oldPermission.promise
				return { outcome: { outcome: "selected", optionId: "allow_once" } }
			})
			.mockImplementationOnce(async () => {
				await newPermission.promise
				return { outcome: { outcome: "selected", optionId: "reject_once" } }
			})
		agent.setPermissionHandler(permissionHandler)
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		task.messageStateHandler.add({
			ts: 1,
			type: "ask",
			ask: "command",
			text: "old command",
		})
		await vi.waitFor(() => expect(permissionHandler).toHaveBeenCalledTimes(1))
		task.messageStateHandler.add({
			ts: 2,
			type: "ask",
			ask: "command",
			text: "new command",
		})
		oldPermission.resolve()
		await vi.waitFor(() => expect(permissionHandler).toHaveBeenCalledTimes(2))
		expect(task.handleWebviewAskResponse).not.toHaveBeenCalled()
		newPermission.resolve()
		await vi.waitFor(() =>
			expect(task.handleWebviewAskResponse).toHaveBeenCalledExactlyOnceWith(
				"noButtonClicked",
				undefined,
				undefined,
				undefined,
				{ taskId: "test-task", askId: "ask-2" },
			),
		)
		await agent.cancel({ sessionId })
		await expect(pending).resolves.toEqual({ stopReason: "cancelled" })
	})

	it("rejects a failed permission callback only for its original ask", async () => {
		const permission = deferred()
		agent.setPermissionHandler(async () => {
			await permission.promise
			throw new Error("Client closed")
		})
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		task.messageStateHandler.add({
			ts: 1,
			type: "ask",
			ask: "command",
			text: "command",
		})
		permission.resolve()
		await vi.waitFor(() =>
			expect(task.handleWebviewAskResponse).toHaveBeenCalledExactlyOnceWith(
				"noButtonClicked",
				undefined,
				undefined,
				undefined,
				{ taskId: "test-task", askId: "ask-1" },
			),
		)
		await agent.cancel({ sessionId })
		await expect(pending).resolves.toEqual({ stopReason: "cancelled" })
	})

	it("delivers messages emitted before task initialization returns and settles the turn", async () => {
		const chunks: string[] = []
		agent.emitterForSession(sessionId).on("agent_message_chunk", (update) => {
			if (update.content.type === "text") chunks.push(update.content.text)
		})
		controller.initTask.mockImplementation(async () => {
			controller.task = task
			task.messageStateHandler.add({ ts: 1, type: "say", say: "text", text: "Early output" })
			task.messageStateHandler.add({ ts: 2, type: "say", say: "completion_result", text: "Finished" })
			task.messageStateHandler.add({ ts: 3, type: "ask", ask: "completion_result", text: "" })
		})

		await expect(agent.prompt({ sessionId, prompt: promptContent })).resolves.toEqual({ stopReason: "end_turn" })
		expect(chunks).toEqual(["Early output", "\nFinished"])
		expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(0)
	})

	it("subscribes before answering an existing task so a synchronous continuation is not lost", async () => {
		controller.initTask.mockImplementation(async () => {
			controller.task = task
			task.messageStateHandler.add({
				ts: 1,
				type: "ask",
				ask: "followup",
				text: '{"question":"Continue?"}',
			})
		})
		await expect(agent.prompt({ sessionId, prompt: promptContent })).resolves.toEqual({ stopReason: "end_turn" })
		task.handleWebviewAskResponse.mockImplementation(async () => {
			task.messageStateHandler.add({
				ts: 2,
				type: "say",
				say: "completion_result",
				text: "Second turn",
			})
			task.messageStateHandler.add({
				ts: 3,
				type: "ask",
				ask: "completion_result",
				text: "",
			})
			return true
		})

		await expect(agent.prompt({ sessionId, prompt: promptContent })).resolves.toEqual({ stopReason: "end_turn" })
		expect(controller.initTask).toHaveBeenCalledTimes(1)
		expect(task.handleWebviewAskResponse).toHaveBeenCalledWith("messageResponse", "Continue the task", [], [], {
			taskId: "test-task",
			askId: "ask-1",
		})
		expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(0)
	})

	it("waits for the final completion ask before admitting another prompt", async () => {
		const output = vi.fn()
		agent.emitterForSession(sessionId).on("agent_message_chunk", output)
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		task.messageStateHandler.add({ ts: 1, type: "say", say: "completion_result", text: "Checkpointing now" })
		await vi.waitFor(() => expect(output).toHaveBeenCalled())

		await expect(agent.prompt({ sessionId, prompt: promptContent })).rejects.toThrow("already processing a prompt")
		task.messageStateHandler.add({ ts: 2, type: "ask", ask: "completion_result", text: "" })
		await expect(pending).resolves.toEqual({ stopReason: "end_turn" })
	})

	it("settles cancellation without a final task message and removes the original task listener", async () => {
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))

		await agent.cancel({ sessionId })

		await expect(pending).resolves.toEqual({ stopReason: "cancelled" })
		expect(controller.cancelTask).toHaveBeenCalledOnce()
		expect(controller.task).toBeUndefined()
		expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(0)
	})

	it("follows a replacement task after stream failure and removes both subscriptions on settlement", async () => {
		const chunks: string[] = []
		agent.emitterForSession(sessionId).on("agent_message_chunk", ({ content }) => {
			if (content.type === "text") chunks.push(content.text)
		})
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		task.messageStateHandler.add({
			ts: 1,
			type: "say",
			say: "api_req_started",
			text: JSON.stringify({
				cancelReason: "streaming_failed",
				streamingFailedMessage: "The model stream made no progress.",
			}),
		})
		await vi.waitFor(() => expect(chunks.join("")).toContain("model stream made no progress"))
		controller.replaceTask(undefined)
		const replacement = createTask()
		controller.replaceTask(replacement)
		replacement.messageStateHandler.add({
			ts: 2,
			type: "ask",
			ask: "resume_task",
			text: "Resume manually",
		})
		await expect(pending).resolves.toEqual({ stopReason: "end_turn" })
		expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(0)
		expect(replacement.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(0)
		expect(controller.taskListeners.size).toBe(0)

		replacement.handleWebviewAskResponse.mockImplementation(async () => {
			replacement.messageStateHandler.add({
				ts: 3,
				type: "ask",
				ask: "completion_result",
				text: "Recovered",
			})
			return true
		})
		await expect(agent.prompt({ sessionId, prompt: promptContent })).resolves.toEqual({ stopReason: "end_turn" })
		expect(replacement.handleWebviewAskResponse).toHaveBeenCalledOnce()
	})

	it("keeps the prompt active across a scheduled automatic retry and handles subsequent permission", async () => {
		const permissionHandler = vi.fn(async () => ({
			outcome: { outcome: "selected" as const, optionId: "allow_once" },
		}))
		agent.setPermissionHandler(permissionHandler)
		const settled = vi.fn()
		const pending = agent
			.prompt({ sessionId, prompt: promptContent })
			.then((result) => {
				settled()
				return result
			})
		await vi.waitFor(() =>
			expect(
				task.messageStateHandler.listenerCount("clineMessagesChanged"),
			).toBe(1),
		)
		const replacement = {
			...createTask(),
			taskState: {
				autoResumeDelay: 2000 as number | undefined,
				autoRetryAttempts: 1,
			},
		}
		controller.replaceTask(replacement)
		replacement.messageStateHandler.add({
			ts: 2,
			type: "ask",
			ask: "resume_task",
		})
		// The core clears this after publishing the ask, before its timer resumes work.
		replacement.taskState.autoResumeDelay = undefined
		await new Promise<void>((resolve) => setImmediate(resolve))
		expect(settled).not.toHaveBeenCalled()
		expect(
			replacement.messageStateHandler.listenerCount("clineMessagesChanged"),
		).toBe(1)

		// Simulate the next model request after the core's correlated retry timer fires.
		replacement.messageStateHandler.add({
			ts: 3,
			type: "ask",
			ask: "command",
			text: "retried command",
		})
		await vi.waitFor(() => expect(permissionHandler).toHaveBeenCalledOnce())
		expect(
			replacement.handleWebviewAskResponse,
		).toHaveBeenCalledExactlyOnceWith(
			"yesButtonClicked",
			undefined,
			undefined,
			undefined,
			{ taskId: "test-task", askId: "ask-3" },
		)
		replacement.messageStateHandler.add({
			ts: 4,
			type: "ask",
			ask: "completion_result",
			text: "Recovered",
		})
		await expect(pending).resolves.toEqual({ stopReason: "end_turn" })
		expect(settled).toHaveBeenCalledOnce()
		expect(
			replacement.messageStateHandler.listenerCount("clineMessagesChanged"),
		).toBe(0)
	})

	it("ignores only the automatic retry resume identity and settles on a later manual resume in the same task", async () => {
		const settled = vi.fn()
		const pending = agent
			.prompt({ sessionId, prompt: promptContent })
			.then((result) => {
				settled()
				return result
			})
		await vi.waitFor(() =>
			expect(
				task.messageStateHandler.listenerCount("clineMessagesChanged"),
			).toBe(1),
		)
		const replacement = {
			...createTask(),
			taskState: {
				autoResumeDelay: 2000 as number | undefined,
				autoRetryAttempts: 1,
			},
		}
		controller.replaceTask(replacement)
		replacement.messageStateHandler.add({
			ts: 2,
			type: "ask",
			ask: "resume_task",
			askId: "automatic-resume",
		})
		replacement.taskState.autoResumeDelay = undefined
		// Repeated delivery of the same question must not terminate the active retry.
		replacement.messageStateHandler.add({
			ts: 2,
			type: "ask",
			ask: "resume_task",
			askId: "automatic-resume",
		})
		await new Promise<void>((resolve) => setImmediate(resolve))
		expect(settled).not.toHaveBeenCalled()
		replacement.messageStateHandler.add({
			ts: 3,
			type: "ask",
			ask: "resume_task",
			askId: "manual-resume",
		})
		await expect(pending).resolves.toEqual({ stopReason: "end_turn" })
		expect(settled).toHaveBeenCalledOnce()
		expect(replacement.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(
			replacement.messageStateHandler.listenerCount("clineMessagesChanged"),
		).toBe(0)
	})

	it("cancels during automatic retry without handling a late permission from the detached task", async () => {
		const permissionHandler = vi.fn()
		agent.setPermissionHandler(permissionHandler)
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() =>
			expect(
				task.messageStateHandler.listenerCount("clineMessagesChanged"),
			).toBe(1),
		)
		const replacement = {
			...createTask(),
			taskState: {
				autoResumeDelay: 2000 as number | undefined,
				autoRetryAttempts: 1,
			},
		}
		controller.replaceTask(replacement)
		replacement.messageStateHandler.add({
			ts: 2,
			type: "ask",
			ask: "resume_task",
		})
		replacement.taskState.autoResumeDelay = undefined
		await new Promise<void>((resolve) => setImmediate(resolve))
		await agent.cancel({ sessionId })
		await expect(pending).resolves.toEqual({ stopReason: "cancelled" })
		expect(controller.cancelTask).toHaveBeenCalledOnce()
		expect(
			replacement.messageStateHandler.listenerCount("clineMessagesChanged"),
		).toBe(0)
		replacement.messageStateHandler.add({
			ts: 3,
			type: "ask",
			ask: "command",
			text: "late command",
		})
		await new Promise<void>((resolve) => setImmediate(resolve))
		expect(permissionHandler).not.toHaveBeenCalled()
		expect(replacement.handleWebviewAskResponse).not.toHaveBeenCalled()
	})

	it("settles for manual resume when automatic retries are exhausted", async () => {
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() =>
			expect(
				task.messageStateHandler.listenerCount("clineMessagesChanged"),
			).toBe(1),
		)
		const replacement = {
			...createTask(),
			taskState: { autoResumeDelay: undefined, autoRetryAttempts: 3 },
		}
		controller.replaceTask(replacement)
		replacement.messageStateHandler.add({
			ts: 2,
			type: "ask",
			ask: "resume_task",
			text: "Retry manually",
		})
		await expect(pending).resolves.toEqual({ stopReason: "end_turn" })
		expect(replacement.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(
			replacement.messageStateHandler.listenerCount("clineMessagesChanged"),
		).toBe(0)
	})

	it("does not settle from an old final ask when a client update replaces the task", async () => {
		const replacement = createTask()
		agent.emitterForSession(sessionId).on("agent_message_chunk", () => {
			if (controller.task === task) controller.replaceTask(replacement)
		})
		const settled = vi.fn()
		const pending = agent.prompt({ sessionId, prompt: promptContent }).then((result) => {
			settled()
			return result
		})
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		task.messageStateHandler.add({
			ts: 1,
			type: "ask",
			ask: "completion_result",
			text: "Old completion",
		})
		await vi.waitFor(() => expect(replacement.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		await new Promise<void>((resolve) => setImmediate(resolve))
		expect(settled).not.toHaveBeenCalled()
		replacement.messageStateHandler.add({
			ts: 2,
			type: "ask",
			ask: "resume_task",
			text: "",
		})
		await expect(pending).resolves.toEqual({ stopReason: "end_turn" })
	})

	it("does not request an old tool permission after a client update replaces the task", async () => {
		const replacement = createTask()
		const permissionHandler = vi.fn()
		agent.setPermissionHandler(permissionHandler)
		agent.emitterForSession(sessionId).on("tool_call", () => controller.replaceTask(replacement))
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		task.messageStateHandler.add({
			ts: 1,
			type: "ask",
			ask: "command",
			text: "old command",
		})
		await vi.waitFor(() => expect(replacement.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		replacement.messageStateHandler.add({
			ts: 2,
			type: "ask",
			ask: "resume_task",
			text: "",
		})
		await expect(pending).resolves.toEqual({ stopReason: "end_turn" })
		expect(permissionHandler).not.toHaveBeenCalled()
		expect(replacement.handleWebviewAskResponse).not.toHaveBeenCalled()
	})

	it("lets recovery settle while a detached task's permission is still pending", async () => {
		const permission = deferred()
		const permissionHandler = vi.fn(async () => {
			await permission.promise
			return {
				outcome: { outcome: "selected" as const, optionId: "allow_once" },
			}
		})
		agent.setPermissionHandler(permissionHandler)
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		task.messageStateHandler.add({
			ts: 1,
			type: "ask",
			ask: "command",
			text: "old command",
		})
		await vi.waitFor(() => expect(permissionHandler).toHaveBeenCalledOnce())
		const replacement = createTask()
		controller.replaceTask(replacement)
		replacement.messageStateHandler.add({
			ts: 2,
			type: "ask",
			ask: "resume_task",
			text: "",
		})
		await expect(pending).resolves.toEqual({ stopReason: "end_turn" })
		permission.resolve()
		await new Promise<void>((resolve) => setImmediate(resolve))
		expect(task.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(replacement.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(controller.taskListeners.size).toBe(0)
	})

	it("ignores a permission response arriving after cancellation instead of applying it to a new task", async () => {
		const permission = deferred()
		const permissionHandler = vi.fn(async () => {
			await permission.promise
			return { outcome: { outcome: "selected" as const, optionId: "allow_once" } }
		})
		agent.setPermissionHandler(permissionHandler)
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		task.messageStateHandler.add({ ts: 1, type: "ask", ask: "command", text: "echo example" })
		await vi.waitFor(() => expect(permissionHandler).toHaveBeenCalledOnce())
		await agent.cancel({ sessionId })
		await expect(pending).resolves.toEqual({ stopReason: "cancelled" })

		const nextTask = createTask()
		controller.initTask.mockImplementation(async () => {
			controller.task = nextTask
		})
		const nextPending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(nextTask.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		permission.resolve()
		await new Promise<void>((resolve) => setImmediate(resolve))

		expect(task.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(nextTask.handleWebviewAskResponse).not.toHaveBeenCalled()
		await agent.cancel({ sessionId })
		await expect(nextPending).resolves.toEqual({ stopReason: "cancelled" })
	})

	it("does not admit another turn while core cancellation is still in progress", async () => {
		const cancellation = deferred()
		controller.cancelTask.mockImplementation(() => cancellation.promise)
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))
		const cancelling = agent.cancel({ sessionId })

		await expect(agent.prompt({ sessionId, prompt: promptContent })).rejects.toThrow("already processing a prompt")
		cancellation.resolve()
		await cancelling
		await expect(pending).resolves.toEqual({ stopReason: "cancelled" })
	})

	it("honors cancellation requested while the task is still initializing", async () => {
		const initialization = deferred()
		controller.initTask.mockImplementation(async () => {
			await initialization.promise
			controller.task = task
		})
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await agent.cancel({ sessionId })
		initialization.resolve()

		await expect(pending).resolves.toEqual({ stopReason: "cancelled" })
		expect(task.abortTask).toHaveBeenCalledOnce()
		expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(0)
	})

	it("settles a pending turn during shutdown and releases its session", async () => {
		const pending = agent.prompt({ sessionId, prompt: promptContent })
		await vi.waitFor(() => expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(1))

		await agent.shutdown()

		await expect(pending).resolves.toEqual({ stopReason: "cancelled" })
		expect(task.abortTask).toHaveBeenCalledOnce()
		expect(controller.dispose).toHaveBeenCalledOnce()
		expect(agent.sessions.has(sessionId)).toBe(false)
		expect(task.messageStateHandler.listenerCount("clineMessagesChanged")).toBe(0)
	})

	it("awaits disposal of the runtime it initialized before shutdown completes", async () => {
		await agent.initialize({ protocolVersion: PROTOCOL_VERSION })
		const disposal = deferred()
		mocks.stateManager.dispose.mockImplementationOnce(() => disposal.promise)
		let shutdownFinished = false
		const shutdown = agent.shutdown().then(() => {
			shutdownFinished = true
		})
		await vi.waitFor(() => expect(mocks.stateManager.dispose).toHaveBeenCalledOnce())

		expect(controller.dispose).toHaveBeenCalledOnce()
		expect(shutdownFinished).toBe(false)
		disposal.resolve()
		await shutdown
		expect(shutdownFinished).toBe(true)
	})

	it("initializes the error service and awaits its shutdown before releasing shared state", async () => {
		await agent.initialize({ protocolVersion: PROTOCOL_VERSION })
		expect(mocks.initializeErrorService).toHaveBeenCalledOnce()
		const disposal = deferred()
		mocks.errorService.dispose.mockReturnValueOnce(disposal.promise)
		const shutdown = agent.shutdown()
		await vi.waitFor(() => expect(mocks.errorService.dispose).toHaveBeenCalledOnce())
		expect(mocks.stateManager.dispose).not.toHaveBeenCalled()
		disposal.resolve()
		await shutdown
		await agent.shutdown()
		expect(mocks.errorService.dispose).toHaveBeenCalledOnce()
		expect(mocks.stateManager.dispose).toHaveBeenCalledOnce()
	})

	it("reuses a host error service without disposing resources it does not own", async () => {
		mocks.isErrorServiceInitialized.mockReturnValue(true)
		await agent.initialize({ protocolVersion: PROTOCOL_VERSION })
		await agent.shutdown()
		expect(mocks.initializeErrorService).not.toHaveBeenCalled()
		expect(mocks.errorService.dispose).not.toHaveBeenCalled()
		expect(mocks.stateManager.dispose).toHaveBeenCalledOnce()
	})

	it("releases newly initialized state if the error service fails to initialize", async () => {
		mocks.initializeErrorService.mockRejectedValueOnce(new Error("error provider unavailable"))
		await expect(agent.initialize({ protocolVersion: PROTOCOL_VERSION })).rejects.toThrow("error provider unavailable")
		await agent.shutdown()
		expect(mocks.stateManager.dispose).toHaveBeenCalledOnce()
		expect(mocks.errorService.dispose).not.toHaveBeenCalled()
	})

	it("does not dispose another agent's runtime after duplicate initialization fails", async () => {
		await agent.initialize({ protocolVersion: PROTOCOL_VERSION })
		const secondAgent = new ClineAgent({})
		vi.spyOn(secondAgent, "initializeHostProvider").mockImplementation(() => {})
		mocks.initializeStateManager.mockRejectedValueOnce(new Error("StateManager already initialized"))

		await expect(secondAgent.initialize({ protocolVersion: PROTOCOL_VERSION })).rejects.toThrow("already initialized")
		await secondAgent.shutdown()
		expect(mocks.stateManager.dispose).not.toHaveBeenCalled()

		await agent.shutdown()
		expect(mocks.stateManager.dispose).toHaveBeenCalledOnce()
	})

	it("disposes its initialized runtime only once across repeated shutdown calls", async () => {
		await agent.initialize({ protocolVersion: PROTOCOL_VERSION })

		await agent.shutdown()
		await agent.shutdown()

		expect(mocks.stateManager.dispose).toHaveBeenCalledOnce()
	})
})
