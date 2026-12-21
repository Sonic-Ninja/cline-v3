import assert from "node:assert/strict"
import { Controller } from "@core/controller"
import { askResponse } from "@core/controller/task/askResponse"
import { Task } from "@core/task"
import type { ClineAsk, ClineMessage } from "@shared/ExtensionMessage"
import { convertClineMessageToProto, convertProtoToClineMessage } from "@shared/proto-conversions/cline-message"
import { AskResponseRequest } from "@shared/proto/cline/task"
import { describe, it } from "mocha"
import sinon from "sinon"
import { TaskState } from "../TaskState"

function fixture() {
	const messages: ClineMessage[] = []
	const taskState = new TaskState()
	const task = {
		taskId: "same-history-id",
		taskState,
		api: { getModel: () => ({ id: "fake-model" }) },
		stateManager: { getGlobalSettingsKey: () => false, getApiConfiguration: () => ({ actModeApiProvider: "openai" }) },
		messageStateHandler: {
			getClineMessages: () => messages,
			addToClineMessages: async (message: ClineMessage) => {
				messages.push(message)
			},
			updateClineMessage: async (index: number, updates: Partial<ClineMessage>) => {
				Object.assign(messages[index], updates)
			},
		},
		postStateToWebview: async () => undefined,
	} as unknown as Task
	task.getPendingAskIdentity = (type) => Task.prototype.getPendingAskIdentity.call(task, type)
	task.handleWebviewAskResponse = (...args) => Task.prototype.handleWebviewAskResponse.apply(task, args)
	const ask = (type: ClineAsk, partial?: boolean) => Task.prototype.ask.call(task, type, "reviewed prompt", partial)
	return { task, taskState, messages, ask }
}

describe("Task ask correlation", () => {
	it("reports rejected RPC responses instead of acknowledging them as successful", async () => {
		const request = AskResponseRequest.create({ taskId: "task", askId: "ask", responseType: "yesButtonClicked" })
		await assert.rejects(askResponse({} as Controller, request), /No active task/)
		const handleWebviewAskResponse = sinon.stub().resolves(false)
		const controller = { task: { handleWebviewAskResponse } } as unknown as Controller
		await assert.rejects(askResponse(controller, { ...request, responseType: "invalid" }), /Unknown approval/)
		sinon.assert.notCalled(handleWebviewAskResponse)
		await assert.rejects(askResponse(controller, request), /no longer awaiting/)
		sinon.assert.calledOnce(handleWebviewAskResponse)
	})
	it("forwards retry intent through the bound controller callback into replacement task initialization", async () => {
		const historyItem = { id: "history-task" }
		const initTask = sinon.stub().resolves("history-task")
		const controller = { getTaskWithId: sinon.stub().resolves({ historyItem }), initTask } as unknown as Controller
		// The exact bound method installed in TaskParams, without an argument-dropping wrapper.
		const callback = Controller.prototype.reinitExistingTaskFromId.bind(controller)
		const retry = { delay: 2000, attempts: 1 }
		await callback("history-task", retry)
		sinon.assert.calledOnceWithExactly(initTask, undefined, undefined, undefined, historyItem, undefined, retry)
	})
	for (const type of ["resume_task", "resume_completed_task", "followup", "plan_mode_respond", "command_output"] as const) {
		it(`preserves correlated text feedback for ${type}`, async () => {
			const clock = sinon.useFakeTimers()
			const { task, taskState, ask } = fixture()
			taskState.abort = type.startsWith("resume")
			try {
				const pending = ask(type)
				await clock.tickAsync(0)
				const identity = task.getPendingAskIdentity()!
				assert.equal(
					await task.handleWebviewAskResponse("messageResponse", "feedback", ["image"], ["file"], identity),
					true,
				)
				await clock.tickAsync(100)
				const result = await pending
				assert.equal(result.askId, identity.askId)
				assert.equal(result.text, "feedback")
				assert.deepEqual(result.images, ["image"])
				assert.deepEqual(result.files, ["file"])
				assert.equal(task.getPendingAskIdentity(), undefined)
			} finally {
				clock.restore()
			}
		})
	}

	it("partial prompts cannot be approved; completion creates a token without changing row timestamp", async () => {
		const clock = sinon.useFakeTimers()
		const { task, messages, ask } = fixture()
		try {
			await assert.rejects(ask("command", true), /ignored/)
			const timestamp = messages[0].ts
			assert.equal(messages[0].askId, undefined)
			assert.equal(task.getPendingAskIdentity(), undefined)
			assert.equal(
				await task.handleWebviewAskResponse("yesButtonClicked", "", [], [], { taskId: task.taskId, askId: "partial" }),
				false,
			)
			const completed = ask("command", false)
			await clock.tickAsync(0)
			const identity = task.getPendingAskIdentity()!
			assert.ok(identity.askId)
			assert.equal(messages.length, 1)
			assert.equal(messages[0].ts, timestamp)
			assert.equal(messages[0].askId, identity.askId)
			assert.equal(await task.handleWebviewAskResponse("noButtonClicked", "", [], [], identity), true)
			await clock.tickAsync(100)
			assert.equal((await completed).response, "noButtonClicked")
		} finally {
			clock.restore()
		}
	})

	it("round-trips correlation through message conversion and response serialization", () => {
		const message: ClineMessage = { ts: 1, type: "ask", ask: "command", taskId: "task", askId: "unique-ask" }
		const restored = convertProtoToClineMessage(convertClineMessageToProto(message))
		assert.equal(restored.taskId, message.taskId)
		assert.equal(restored.askId, message.askId)
		const encoded = AskResponseRequest.encode(
			AskResponseRequest.create({ taskId: restored.taskId, askId: restored.askId, responseType: "yesButtonClicked" }),
		).finish()
		const request = AskResponseRequest.decode(encoded)
		assert.equal(request.taskId, message.taskId)
		assert.equal(request.askId, message.askId)
	})

	it("binds delayed automatic resume to its original prompt instead of a later tool approval", async () => {
		const clock = sinon.useFakeTimers()
		const { task, taskState, ask } = fixture()
		taskState.autoResumeDelay = 500
		try {
			const resume = ask("resume_task").catch((error: Error) => error)
			await clock.tickAsync(0)
			const command = ask("command")
			await clock.tickAsync(100)
			assert.ok((await resume) instanceof Error)
			const commandIdentity = task.getPendingAskIdentity()!
			await clock.tickAsync(500)
			assert.equal(taskState.askResponse, undefined)
			assert.deepEqual(task.getPendingAskIdentity(), commandIdentity)
			await task.handleWebviewAskResponse("noButtonClicked", "", [], [], commandIdentity)
			await clock.tickAsync(100)
			assert.equal((await command).response, "noButtonClicked")
		} finally {
			clock.restore()
		}
	})
	it("retains automatic resume for its intended prompt", async () => {
		const clock = sinon.useFakeTimers()
		const { taskState, ask } = fixture()
		taskState.autoResumeDelay = 500
		try {
			const resume = ask("resume_task")
			await clock.tickAsync(600)
			assert.equal((await resume).response, "yesButtonClicked")
			assert.equal(taskState.autoResumeDelay, undefined)
		} finally {
			clock.restore()
		}
	})
})
