import { strict as assert } from "node:assert"
import * as disk from "@core/storage/disk"
import { Task } from "@core/task"
import { afterEach, beforeEach, describe, it } from "mocha"
import sinon from "sinon"

describe("Task resume lifecycle", () => {
	beforeEach(() => {
		sinon.stub(disk, "getSavedClineMessages").resolves([])
		sinon.stub(disk, "getSavedApiConversationHistory").resolves([])
		sinon.stub(disk, "ensureTaskDirectoryExists").resolves("/test/task")
	})
	afterEach(() => sinon.restore())

	function createResumeTask(abandoned: boolean, error: Error): Task {
		return {
			taskId: "test-task",
			taskState: { abandoned, abort: false, isInitialized: false },
			clineIgnoreController: { initialize: async () => undefined },
			contextManager: { initializeContextHistory: async () => undefined },
			messageStateHandler: {
				overwriteClineMessages: async () => undefined,
				setClineMessages: () => undefined,
				setApiConversationHistory: () => undefined,
				getClineMessages: () => [],
			},
			ask: sinon.stub().rejects(error),
		} as unknown as Task
	}

	it("ends a detached history task when its resume wait is cancelled", async () => {
		const task = createResumeTask(true, new Error("Cline instance aborted"))
		await Task.prototype.resumeTaskFromHistory.call(task)
	})

	it("preserves cancellation errors on active history tasks", async () => {
		const error = new Error("Cline instance aborted")
		const task = createResumeTask(false, error)
		await assert.rejects(Task.prototype.resumeTaskFromHistory.call(task), (caught) => caught === error)
	})

	it("preserves unexpected errors even after a history task is detached", async () => {
		const error = new Error("History could not be read")
		const task = createResumeTask(true, error)
		await assert.rejects(Task.prototype.resumeTaskFromHistory.call(task), (caught) => caught === error)
	})
})
