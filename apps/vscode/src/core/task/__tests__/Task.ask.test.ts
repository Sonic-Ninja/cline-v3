import { strict as assert } from "node:assert"
import { Controller } from "@core/controller"
import * as NotificationHook from "@core/hooks/notification-hook"
import { Task } from "@core/task"
import type { ClineMessage } from "@shared/ExtensionMessage"
import { describe, it } from "mocha"
import sinon from "sinon"

async function flushMicrotasks(iterations = 5) {
	for (let i = 0; i < iterations; i++) {
		await Promise.resolve()
	}
}

function createFakeTask(taskState: {
	abort: boolean
	abandoned?: boolean
	askResponse: string | undefined
	askResponseText: string | undefined
	askResponseImages: string[] | undefined
	askResponseFiles: string[] | undefined
	lastMessageTs: number | undefined
}) {
	const clineMessages: ClineMessage[] = []

	const fakeTask = {
		taskState,
		api: { getModel: () => ({ id: "test-model" }) },
		stateManager: {
			getGlobalSettingsKey: (key: string) => (key === "hooksEnabled" ? false : "act"),
			getApiConfiguration: () => ({ actModeApiProvider: "anthropic", planModeApiProvider: "anthropic" }),
		},
		taskId: "task-1",
		messageStateHandler: {
			addToClineMessages: async (message: ClineMessage) => {
				clineMessages.push(message)
			},
			getClineMessages: () => clineMessages,
		},
		postStateToWebview: async () => undefined,
	}

	return { clineMessages, fakeTask }
}

describe("Task.ask", () => {
	it("keeps controller shutdown pending until MCP resources finish closing", async () => {
		let release!: () => void
		let started = false
		let settled = false
		const closing = new Promise<void>((resolve) => {
			release = resolve
		})
		const controller = {
			clearTask: async () => undefined,
			mcpHub: {
				dispose: () => {
					started = true
					return closing
				},
			},
		} as unknown as Controller
		const pending = Controller.prototype.dispose.call(controller).then(() => {
			settled = true
		})
		await flushMicrotasks()
		assert.equal(started, true)
		assert.equal(settled, false)
		release()
		await pending
		assert.equal(settled, true)
	})

	it("propagates an MCP cleanup failure through controller shutdown", async () => {
		const failure = Promise.reject(new Error("MCP cleanup failed"))
		void failure.catch(() => {})
		const controller = {
			clearTask: async () => undefined,
			mcpHub: { dispose: () => failure },
		} as unknown as Controller
		await assert.rejects(Controller.prototype.dispose.call(controller), /MCP cleanup failed/)
	})

	for (const askType of ["resume_task", "resume_completed_task"] as const) {
		it(`stops a pending ${askType} when its controller permanently clears the task`, async () => {
			const clock = sinon.useFakeTimers()
			const taskState = {
				abort: true,
				abandoned: false,
				askResponse: undefined,
				askResponseText: undefined,
				askResponseImages: undefined,
				askResponseFiles: undefined,
				lastMessageTs: undefined,
			}
			const { fakeTask } = createFakeTask(taskState)
			const task = Object.assign(fakeTask, {
				abortTask: async () => {
					taskState.abort = true
				},
			})
			const controller = Object.assign(Object.create(Controller.prototype), {
				task: task as typeof task | undefined,
				stateManager: { clearTaskSettings: async () => undefined },
				taskChangeListeners: new Set<() => void>(),
			}) as Controller
			let notified = false
			controller.onTaskChanged(() => {
				notified = controller.task === undefined
			})

			try {
				const askPromise = Task.prototype.ask.call(task as unknown as Task, askType)
				const rejection = assert.rejects(askPromise, /Cline instance aborted/)
				await flushMicrotasks()
				await clock.tickAsync(100)
				assert.equal(taskState.abandoned, false)

				await Controller.prototype.clearTask.call(controller as unknown as Controller)
				assert.equal(controller.task, undefined)
				assert.equal(notified, true)
				assert.equal(taskState.abandoned, true)
				await clock.tickAsync(100)
				await rejection
				assert.equal(clock.countTimers(), 0)
			} finally {
				clock.restore()
			}
		})
	}

	it("does not start a new resume ask for a task that has already been cleared", async () => {
		const { clineMessages, fakeTask } = createFakeTask({
			abort: true,
			abandoned: true,
			askResponse: undefined,
			askResponseText: undefined,
			askResponseImages: undefined,
			askResponseFiles: undefined,
			lastMessageTs: undefined,
		})
		await assert.rejects(Task.prototype.ask.call(fakeTask as unknown as Task, "resume_task"), /Cline instance aborted/)
		assert.equal(clineMessages.length, 0)
	})

	it("keeps resume asks waiting for a user response even when the task is aborted", async () => {
		const clock = sinon.useFakeTimers()
		const taskState: {
			abort: boolean
			askResponse: string | undefined
			askResponseText: string | undefined
			askResponseImages: string[] | undefined
			askResponseFiles: string[] | undefined
			lastMessageTs: number | undefined
		} = {
			abort: true,
			askResponse: undefined,
			askResponseText: undefined,
			askResponseImages: undefined,
			askResponseFiles: undefined,
			lastMessageTs: undefined,
		}
		const { clineMessages, fakeTask } = createFakeTask(taskState)

		try {
			const askPromise = (
				Task.prototype as unknown as {
					ask: (type: "resume_task") => Promise<{ response: string; text?: string }>
				}
			).ask.call(fakeTask, "resume_task")

			let settled = false
			void askPromise.then(
				() => {
					settled = true
				},
				() => {
					settled = true
				},
			)

			await flushMicrotasks()
			assert.equal(clineMessages.length, 1)
			assert.equal(clineMessages[0].ask, "resume_task")
			assert.notEqual(taskState.lastMessageTs, undefined)

			await clock.tickAsync(1_000)
			assert.equal(settled, false)
			assert.equal(taskState.askResponse, undefined)

			taskState.askResponse = "yesButtonClicked"
			taskState.askResponseText = "resume"

			await clock.tickAsync(100)
			const result = await askPromise

			assert.equal(result.response, "yesButtonClicked")
			assert.equal(result.text, "resume")
		} finally {
			clock.restore()
		}
	})

	it("keeps resume-completed asks waiting for a user response even when the task is aborted", async () => {
		const clock = sinon.useFakeTimers()
		const taskState: {
			abort: boolean
			askResponse: string | undefined
			askResponseText: string | undefined
			askResponseImages: string[] | undefined
			askResponseFiles: string[] | undefined
			lastMessageTs: number | undefined
		} = {
			abort: true,
			askResponse: undefined,
			askResponseText: undefined,
			askResponseImages: undefined,
			askResponseFiles: undefined,
			lastMessageTs: undefined,
		}
		const { clineMessages, fakeTask } = createFakeTask(taskState)

		try {
			const askPromise = (
				Task.prototype as unknown as {
					ask: (type: "resume_completed_task") => Promise<{ response: string; text?: string }>
				}
			).ask.call(fakeTask, "resume_completed_task")

			let settled = false
			void askPromise.then(
				() => {
					settled = true
				},
				() => {
					settled = true
				},
			)

			await flushMicrotasks()
			assert.equal(clineMessages.length, 1)
			assert.equal(clineMessages[0].ask, "resume_completed_task")
			assert.notEqual(taskState.lastMessageTs, undefined)

			await clock.tickAsync(1_000)
			assert.equal(settled, false)
			assert.equal(taskState.askResponse, undefined)

			taskState.askResponse = "yesButtonClicked"
			taskState.askResponseText = "resume completed"

			await clock.tickAsync(100)
			const result = await askPromise

			assert.equal(result.response, "yesButtonClicked")
			assert.equal(result.text, "resume completed")
		} finally {
			clock.restore()
		}
	})

	it("still wakes non-resume asks when abort is triggered after the ask is shown", async () => {
		const clock = sinon.useFakeTimers()
		const taskState: {
			abort: boolean
			askResponse: string | undefined
			askResponseText: string | undefined
			askResponseImages: string[] | undefined
			askResponseFiles: string[] | undefined
			lastMessageTs: number | undefined
		} = {
			abort: false,
			askResponse: undefined,
			askResponseText: undefined,
			askResponseImages: undefined,
			askResponseFiles: undefined,
			lastMessageTs: undefined,
		}
		const { clineMessages, fakeTask } = createFakeTask(taskState)

		try {
			const askPromise = (
				Task.prototype as unknown as {
					ask: (type: "completion_result") => Promise<{ response: string }>
				}
			).ask.call(fakeTask, "completion_result")

			await flushMicrotasks()
			assert.equal(clineMessages.length, 1)
			assert.equal(clineMessages[0].ask, "completion_result")

			const rejectionPromise = assert.rejects(askPromise, /Cline instance aborted/)
			taskState.abort = true

			await clock.tickAsync(100)
			await rejectionPromise
		} finally {
			clock.restore()
		}
	})

	it("emits notification hooks for non-command_output asks", async () => {
		const clock = sinon.useFakeTimers()
		const notificationStub = sinon.stub(NotificationHook, "emitUserAttentionNotification").resolves()
		const taskState: {
			abort: boolean
			askResponse: string | undefined
			askResponseText: string | undefined
			askResponseImages: string[] | undefined
			askResponseFiles: string[] | undefined
			lastMessageTs: number | undefined
		} = {
			abort: false,
			askResponse: undefined,
			askResponseText: undefined,
			askResponseImages: undefined,
			askResponseFiles: undefined,
			lastMessageTs: undefined,
		}
		const { fakeTask } = createFakeTask(taskState)

		try {
			const askPromise = (
				Task.prototype as unknown as {
					ask: (type: "completion_result", text?: string) => Promise<{ response: string }>
				}
			).ask.call(fakeTask, "completion_result", "Need approval")

			await flushMicrotasks()
			sinon.assert.calledOnce(notificationStub)
			assert.equal(notificationStub.firstCall.args[1].source, "completion_result")
			assert.equal(notificationStub.firstCall.args[1].message, "Need approval")

			taskState.askResponse = "yesButtonClicked"
			await clock.tickAsync(100)
			await askPromise
		} finally {
			notificationStub.restore()
			clock.restore()
		}
	})

	it("skips notification hooks for command_output asks", async () => {
		const clock = sinon.useFakeTimers()
		const notificationStub = sinon.stub(NotificationHook, "emitUserAttentionNotification").resolves()
		const taskState: {
			abort: boolean
			askResponse: string | undefined
			askResponseText: string | undefined
			askResponseImages: string[] | undefined
			askResponseFiles: string[] | undefined
			lastMessageTs: number | undefined
		} = {
			abort: false,
			askResponse: undefined,
			askResponseText: undefined,
			askResponseImages: undefined,
			askResponseFiles: undefined,
			lastMessageTs: undefined,
		}
		const { fakeTask } = createFakeTask(taskState)

		try {
			const askPromise = (
				Task.prototype as unknown as {
					ask: (type: "command_output", text?: string) => Promise<{ response: string }>
				}
			).ask.call(fakeTask, "command_output", "stream update")

			await flushMicrotasks()
			sinon.assert.notCalled(notificationStub)

			taskState.askResponse = "yesButtonClicked"
			await clock.tickAsync(100)
			await askPromise
		} finally {
			notificationStub.restore()
			clock.restore()
		}
	})
})
