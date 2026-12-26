import { strict as assert } from "node:assert"
import type { ApiStream } from "@core/api/transform/stream"
import * as hookExecutor from "@core/hooks/hook-executor"
import { Task } from "@core/task"
import { afterEach, describe, it } from "mocha"
import sinon from "sinon"
import { StreamChunkCoordinator, withStreamIdleTimeout } from "../StreamChunkCoordinator"

describe("Task stream cancellation lifecycle", () => {
	afterEach(() => sinon.restore())

	function createAbortTask(overrides: Record<string, unknown> = {}): Task {
		return {
			taskState: { abort: false, abandoned: false, isStreaming: true, isWaitingForFirstChunk: true },
			shouldRunTaskCancelHook: async () => true,
			getActiveHookExecution: async () => undefined,
			commandExecutor: { hasActiveBackgroundCommand: () => false, hasActiveForegroundCommand: () => false },
			stateManager: {
				getGlobalSettingsKey: () => false,
				getApiConfiguration: () => ({}),
			},
			api: { getModel: () => ({ id: "test-model" }) },
			ask: sinon.stub().resolves({ response: "yesButtonClicked" }),
			say: sinon.stub().resolves(),
			messageStateHandler: {
				getClineMessages: () => [],
				saveClineMessagesAndUpdateHistory: async () => undefined,
			},
			postStateToWebview: sinon.stub().resolves(),
			terminalManager: { disposeAll: sinon.spy() },
			urlContentFetcher: { closeBrowser: sinon.spy() },
			browserSession: { dispose: sinon.stub().resolves() },
			clineIgnoreController: { dispose: sinon.spy() },
			fileContextTracker: { dispose: sinon.spy() },
			diffViewProvider: { revertChanges: sinon.stub().resolves() },
			mcpHub: { clearNotificationCallback: sinon.spy() },
			presentationScheduler: { dispose: sinon.stub().resolves() },
			...overrides,
		} as unknown as Task
	}

	it("wakes the stalled provider and consumer before waiting for hook inspection", async () => {
		const clock = sinon.useFakeTimers()
		const controller = new AbortController()
		const abortProvider = sinon.spy()
		const rawStream = {
			next: sinon.stub().returns(new Promise(() => {})),
			return: sinon.stub().returns(new Promise(() => {})),
			[Symbol.asyncIterator]() {
				return this
			},
		} as unknown as ApiStream
		const guarded = withStreamIdleTimeout(rawStream, {
			signal: controller.signal,
			onAbort: abortProvider,
			idleTimeoutMs: 100,
		})
		const coordinator = new StreamChunkCoordinator(guarded, {
			onUsageChunk: sinon.spy(),
			onStop: () => controller.abort(),
		})
		let finishHookInspection!: (run: boolean) => void
		const hookInspection = new Promise<boolean>((resolve) => {
			finishHookInspection = resolve
		})
		const task = createAbortTask({
			activeStreamCoordinator: coordinator,
			activeStreamAbortController: controller,
			shouldRunTaskCancelHook: () => hookInspection,
		})
		const consuming = coordinator.nextChunk()
		await clock.tickAsync(0)
		assert.equal((rawStream.next as sinon.SinonStub).callCount, 1)
		const aborting = Task.prototype.abortTask.call(task)
		await clock.tickAsync(0)
		assert.equal(task.taskState.abort, true)
		assert.equal(await consuming, undefined)
		await coordinator.waitForCompletion()
		assert.equal(abortProvider.callCount, 1)
		assert.equal((rawStream.return as sinon.SinonStub).callCount, 1)
		assert.equal(clock.countTimers(), 0)
		finishHookInspection(false)
		await aborting
		assert.equal(clock.countTimers(), 0)
	})

	it("does not expose a stale resume ask while a failed task is being replaced", async () => {
		const hook = sinon.stub(hookExecutor, "executeHook").resolves({ cancel: false, wasCancelled: false })
		const task = createAbortTask({
			stateManager: { getGlobalSettingsKey: () => true, getApiConfiguration: () => ({}) },
		})
		await Task.prototype.abortTask.call(task, { skipResumePrompt: true })
		assert.equal(hook.callCount, 1, "TaskCancel hooks should still run during recovery")
		assert.equal((task.ask as sinon.SinonStub).callCount, 0)
		// Controller.clearTask aborts the detached instance once more before
		// constructing the replacement. It must not publish a second stale ask.
		task.taskState.abandoned = true
		await Task.prototype.abortTask.call(task)
		assert.equal((task.ask as sinon.SinonStub).callCount, 0)
	})

	it("retains the resume ask after ordinary user cancellation", async () => {
		sinon.stub(hookExecutor, "executeHook").resolves({ cancel: false, wasCancelled: false })
		const task = createAbortTask({
			stateManager: { getGlobalSettingsKey: () => true, getApiConfiguration: () => ({}) },
		})
		await Task.prototype.abortTask.call(task)
		assert.equal((task.ask as sinon.SinonStub).callCount, 1)
		assert.equal((task.ask as sinon.SinonStub).firstCall.args[0], "resume_task")
	})
})
