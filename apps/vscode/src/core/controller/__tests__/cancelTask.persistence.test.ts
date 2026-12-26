import { strict as assert } from "node:assert"
import { Controller } from "@core/controller"
import { afterEach, describe, it } from "mocha"
import sinon from "sinon"

/**
 * Tests for conversation preservation in Controller.cancelTask().
 *
 * cancelTask() looks the task up with getTaskWithId(), which removes it from history when its
 * history entry or API conversation file is missing. A conversation that simply had not been
 * saved yet (e.g. cancelled while a command was hung) must be saved first so it is kept.
 */

const HISTORY_ITEM = { id: "task-1", ts: 1, task: "do something" }

function createFakeController(options: {
	clineMessages: unknown[]
	saveFails?: boolean
	/** In-memory API history. Defaults to one message. */
	apiConversationHistory?: unknown[]
	/** The API history file already exists on disk (a saved task that is being re-opened). */
	apiHistoryOnDisk?: boolean
}) {
	const callOrder: string[] = []
	// Models the real lookup: it only succeeds once both files have been written
	let savedClineMessages = false
	let savedApiHistory = options.apiHistoryOnDisk ?? false
	const apiConversationHistory = options.apiConversationHistory ?? [{ role: "user", content: "hello" }]

	const messageStateHandler = {
		getClineMessages: () => options.clineMessages,
		getApiConversationHistory: () => apiConversationHistory,
		saveClineMessagesAndUpdateHistory: sinon.stub().callsFake(async () => {
			callOrder.push("saveClineMessages")
			if (options.saveFails) {
				throw new Error("disk full")
			}
			savedClineMessages = true
		}),
		overwriteApiConversationHistory: sinon.stub().callsFake(async () => {
			callOrder.push("saveApiHistory")
			savedApiHistory = true
		}),
	}

	const task = {
		taskId: "task-1",
		taskState: { isStreaming: false, didFinishAbortingStream: false, isWaitingForFirstChunk: false, abandoned: false },
		abortTask: sinon.stub().callsFake(async () => {
			callOrder.push("abortTask")
		}),
		messageStateHandler,
	}

	const controller = {
		cancelInProgress: false,
		task,
		updateBackgroundCommandState: sinon.stub(),
		getTaskWithId: sinon.stub().callsFake(async () => {
			callOrder.push("getTaskWithId")
			if (savedClineMessages && savedApiHistory) {
				return { historyItem: HISTORY_ITEM }
			}
			throw new Error("Task not found")
		}),
		initTask: sinon.stub().resolves("task-1"),
		clearTask: sinon.stub().resolves(),
		postStateToWebview: sinon.stub().resolves(),
	}

	return { controller, task, messageStateHandler, callOrder }
}

async function cancelTask(controller: unknown): Promise<void> {
	await Controller.prototype.cancelTask.call(controller as Controller)
}

describe("Controller.cancelTask conversation preservation", () => {
	afterEach(() => sinon.restore())

	it("saves an unsaved conversation before the history lookup and keeps the task", async () => {
		const { controller, task, messageStateHandler, callOrder } = createFakeController({
			clineMessages: [{ ts: 1, type: "say", say: "task", text: "do something" }],
		})

		await cancelTask(controller)

		// Both files are written after the abort and before the lookup that would otherwise drop the task
		assert.deepEqual(callOrder, ["abortTask", "saveClineMessages", "saveApiHistory", "getTaskWithId"])
		sinon.assert.calledOnceWithExactly(
			messageStateHandler.overwriteApiConversationHistory,
			messageStateHandler.getApiConversationHistory(),
		)

		// The task is re-opened from history with a resume prompt instead of being cleared
		sinon.assert.calledOnceWithExactly(controller.initTask, undefined, undefined, undefined, HISTORY_ITEM, undefined)
		sinon.assert.notCalled(controller.clearTask)
		sinon.assert.calledOnce(controller.postStateToWebview)
		assert.equal(task.taskState.abandoned, true)
		assert.equal(controller.cancelInProgress, false)
	})

	it("does not overwrite a saved API history with an empty one while the task is still loading", async () => {
		// Chat messages are loaded before API history when a saved task is opened
		const { controller, messageStateHandler, callOrder } = createFakeController({
			clineMessages: [{ ts: 1, type: "say", say: "task", text: "do something" }],
			apiConversationHistory: [],
			apiHistoryOnDisk: true,
		})

		await cancelTask(controller)

		sinon.assert.calledOnce(messageStateHandler.saveClineMessagesAndUpdateHistory)
		sinon.assert.notCalled(messageStateHandler.overwriteApiConversationHistory)
		assert.deepEqual(callOrder, ["abortTask", "saveClineMessages", "getTaskWithId"])

		// The saved task is still found and re-opened
		sinon.assert.calledOnceWithExactly(controller.initTask, undefined, undefined, undefined, HISTORY_ITEM, undefined)
		sinon.assert.notCalled(controller.clearTask)
	})

	it("does not write anything for a task that has no messages", async () => {
		const { controller, messageStateHandler } = createFakeController({ clineMessages: [] })

		await cancelTask(controller)

		sinon.assert.notCalled(messageStateHandler.saveClineMessagesAndUpdateHistory)
		sinon.assert.notCalled(messageStateHandler.overwriteApiConversationHistory)
		sinon.assert.notCalled(controller.initTask)
		sinon.assert.calledOnce(controller.clearTask)
	})

	it("still completes the cancellation when saving fails", async () => {
		const { controller, messageStateHandler } = createFakeController({
			clineMessages: [{ ts: 1, type: "say", say: "task", text: "do something" }],
			saveFails: true,
		})

		await cancelTask(controller)

		sinon.assert.calledOnce(messageStateHandler.saveClineMessagesAndUpdateHistory)
		sinon.assert.calledOnce(controller.getTaskWithId)
		sinon.assert.calledOnce(controller.clearTask)
		sinon.assert.calledOnce(controller.postStateToWebview)
		assert.equal(controller.cancelInProgress, false)
	})

	it("ignores a second cancellation while one is in progress", async () => {
		const { controller, task } = createFakeController({
			clineMessages: [{ ts: 1, type: "say", say: "task", text: "do something" }],
		})
		controller.cancelInProgress = true

		await cancelTask(controller)

		sinon.assert.notCalled(task.abortTask)
		sinon.assert.notCalled(controller.getTaskWithId)
	})
})
