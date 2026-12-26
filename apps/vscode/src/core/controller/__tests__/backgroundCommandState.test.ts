import { strict as assert } from "node:assert"
import { Controller } from "@core/controller"
import { CancelBackgroundCommandRequest } from "@shared/proto/cline/task"
import { afterEach, describe, it } from "mocha"
import sinon from "sinon"
import { cancelBackgroundCommand } from "../task/cancelBackgroundCommand"

/**
 * Tests for how the Controller tracks which commands are running and passes stop requests on.
 *
 * Commands are identified by the timestamp of their chat message. The webview offers Stop only
 * for the commands listed here, and a stop request names the command it is for.
 */

function createFakeController(options: { taskId?: string; didCancel?: boolean } = {}) {
	const taskCancel = sinon.stub().resolves(options.didCancel ?? true)
	const controller = {
		task:
			"taskId" in options && options.taskId === undefined
				? undefined
				: { taskId: options.taskId ?? "task-1", cancelBackgroundCommand: taskCancel },
		backgroundCommandRunning: false,
		backgroundCommandTaskId: undefined as string | undefined,
		runningCommandTs: [] as number[],
		postStateToWebview: sinon.stub().resolves(),
		updateBackgroundCommandState(running: boolean, taskId?: string, runningCommandTs?: number[]) {
			return Controller.prototype.updateBackgroundCommandState.call(
				this as unknown as Controller,
				running,
				taskId,
				runningCommandTs,
			)
		},
		cancelBackgroundCommand(commandTs?: number) {
			return Controller.prototype.cancelBackgroundCommand.call(this as unknown as Controller, commandTs)
		},
	}
	return { controller, taskCancel }
}

describe("Controller running command state", () => {
	afterEach(() => sinon.restore())

	it("records the running commands of the current task and posts the change", () => {
		const { controller } = createFakeController()

		controller.updateBackgroundCommandState(true, "task-1", [100, 200])

		assert.equal(controller.backgroundCommandRunning, true)
		assert.equal(controller.backgroundCommandTaskId, "task-1")
		assert.deepEqual(controller.runningCommandTs, [100, 200])
		sinon.assert.calledOnce(controller.postStateToWebview)
	})

	it("posts again when the set of running commands changes while a command is still running", () => {
		const { controller } = createFakeController()
		controller.updateBackgroundCommandState(true, "task-1", [100, 200])

		// One of two commands finished: still running, but the list is different
		controller.updateBackgroundCommandState(true, "task-1", [200])

		assert.deepEqual(controller.runningCommandTs, [200])
		sinon.assert.calledTwice(controller.postStateToWebview)
	})

	it("does not post when nothing changed", () => {
		const { controller } = createFakeController()
		controller.updateBackgroundCommandState(true, "task-1", [100])

		controller.updateBackgroundCommandState(true, "task-1", [100])

		sinon.assert.calledOnce(controller.postStateToWebview)
	})

	it("keeps its own copy of the list", () => {
		const { controller } = createFakeController()
		const reported = [100]
		controller.updateBackgroundCommandState(true, "task-1", reported)

		reported.push(200)

		assert.deepEqual(controller.runningCommandTs, [100])
	})

	it("clears the list when no command is running", () => {
		const { controller } = createFakeController()
		controller.updateBackgroundCommandState(true, "task-1", [100])

		controller.updateBackgroundCommandState(false, "task-1", [])

		assert.equal(controller.backgroundCommandRunning, false)
		assert.equal(controller.backgroundCommandTaskId, undefined)
		assert.deepEqual(controller.runningCommandTs, [])
	})

	it("ignores a report from a task that is no longer the current one", () => {
		const { controller } = createFakeController({ taskId: "task-2" })
		controller.updateBackgroundCommandState(true, "task-2", [300])
		controller.postStateToWebview.resetHistory()

		// A command left running by an earlier task finishes, or reports its own list
		controller.updateBackgroundCommandState(false, "task-1", [])
		controller.updateBackgroundCommandState(true, "task-1", [100])

		assert.equal(controller.backgroundCommandRunning, true)
		assert.equal(controller.backgroundCommandTaskId, "task-2")
		assert.deepEqual(controller.runningCommandTs, [300])
		sinon.assert.notCalled(controller.postStateToWebview)
	})

	it("ignores a task's report when there is no current task", () => {
		const { controller } = createFakeController({ taskId: undefined })

		controller.updateBackgroundCommandState(true, "task-1", [100])

		assert.equal(controller.backgroundCommandRunning, false)
		assert.deepEqual(controller.runningCommandTs, [])
		sinon.assert.notCalled(controller.postStateToWebview)
	})

	it("lets the controller itself reset the state without naming a task", () => {
		const { controller } = createFakeController()
		controller.updateBackgroundCommandState(true, "task-1", [100])

		controller.updateBackgroundCommandState(false)

		assert.equal(controller.backgroundCommandRunning, false)
		assert.deepEqual(controller.runningCommandTs, [])
	})
})

describe("Controller.cancelBackgroundCommand", () => {
	afterEach(() => sinon.restore())

	it("passes the named command to the task", async () => {
		const { controller, taskCancel } = createFakeController()

		await controller.cancelBackgroundCommand(100)

		sinon.assert.calledOnceWithExactly(taskCancel, 100)
	})

	it("keeps the running state when the named command was not running", async () => {
		// The named command has already finished, but another command is still running
		const { controller } = createFakeController({ didCancel: false })
		controller.updateBackgroundCommandState(true, "task-1", [200])

		await controller.cancelBackgroundCommand(100)

		assert.equal(controller.backgroundCommandRunning, true)
		assert.deepEqual(controller.runningCommandTs, [200])
	})

	it("resets a stale running state when a cancel-everything request finds nothing", async () => {
		const { controller, taskCancel } = createFakeController({ didCancel: false })
		controller.updateBackgroundCommandState(true, "task-1", [100])

		await controller.cancelBackgroundCommand()

		sinon.assert.calledOnceWithExactly(taskCancel, undefined)
		assert.equal(controller.backgroundCommandRunning, false)
		assert.deepEqual(controller.runningCommandTs, [])
	})

	it("resets the running state when there is no task to cancel", async () => {
		const { controller } = createFakeController({ taskId: undefined })
		controller.backgroundCommandRunning = true
		controller.runningCommandTs = [100]

		await controller.cancelBackgroundCommand()

		assert.equal(controller.backgroundCommandRunning, false)
		assert.deepEqual(controller.runningCommandTs, [])
	})
})

describe("cancelBackgroundCommand RPC handler", () => {
	afterEach(() => sinon.restore())

	it("passes the command named in the request to the controller", async () => {
		const controllerCancel = sinon.stub().resolves()
		const controller = { cancelBackgroundCommand: controllerCancel } as unknown as Controller

		await cancelBackgroundCommand(controller, CancelBackgroundCommandRequest.create({ commandTs: 1234 }))

		sinon.assert.calledOnceWithExactly(controllerCancel, 1234)
	})

	it("names no command when the request has none", async () => {
		const controllerCancel = sinon.stub().resolves()
		const controller = { cancelBackgroundCommand: controllerCancel } as unknown as Controller

		await cancelBackgroundCommand(controller, CancelBackgroundCommandRequest.create({}))

		sinon.assert.calledOnceWithExactly(controllerCancel, undefined)
	})
})
