import assert from "node:assert/strict"
import type { Controller } from "@core/controller"
import { CommandContext } from "@shared/proto/cline/commands"
import { AskResponseRequest } from "@shared/proto/cline/task"
import { describe, it } from "mocha"
import proxyquire from "proxyquire"
import sinon from "sinon"
import type { AskResponseIdentity, ClineAPI } from "@/exports/cline"

const load = proxyquire.noCallThru()
const { createClineAPI } = load("../../../exports", {
	"@core/controller/ui/subscribeToChatButtonClicked": { sendChatButtonClickedEvent: async () => {} },
	"@/shared/services/Logger": { Logger: { error: () => {} } },
}) as typeof import("../../../exports")
const { condense } = load("../slash/condense", {}) as typeof import("../slash/condense")
const { reportBug } = load("../slash/reportBug", {}) as typeof import("../slash/reportBug")

const originalIdentity = { taskId: "task-a", askId: "ask-a" }

function taskFixture(identity: AskResponseIdentity = originalIdentity) {
	return {
		getPendingAskIdentity: sinon.stub().returns(identity),
		handleWebviewAskResponse: sinon.stub().resolves(true),
	}
}

function asController(controller: unknown): Controller {
	return controller as Controller
}

describe("Extension approval response producers", () => {
	it("exposes a pending identity for clients to capture before asynchronous work", () => {
		const task = taskFixture()
		const controller = { task }
		const api = createClineAPI(asController(controller))
		assert.deepEqual(api.getPendingAskIdentity(), originalIdentity)
		task.getPendingAskIdentity.returns(undefined)
		assert.equal(api.getPendingAskIdentity(), undefined)
	})

	const responders: Array<[string, (api: ClineAPI, identity: AskResponseIdentity | undefined) => Promise<void>]> = [
		["message", (api, identity) => api.sendMessage("feedback", [], identity)],
		["approval", (api, identity) => api.pressPrimaryButton(identity)],
		["rejection", (api, identity) => api.pressSecondaryButton(identity)],
	]
	for (const [name, respond] of responders) {
		it(`does not replace an explicitly missing captured ${name} token with the newest ask`, async () => {
			const task = taskFixture()
			await assert.rejects(respond(createClineAPI(asController({ task })), undefined), /captured task and ask identity/)
			sinon.assert.notCalled(task.getPendingAskIdentity)
			sinon.assert.notCalled(task.handleWebviewAskResponse)
		})

		it(`keeps an explicitly captured ${name} identity when the active task changes`, async () => {
			const oldTask = taskFixture()
			const controller = { task: oldTask }
			const api = createClineAPI(asController(controller))
			const identity = api.getPendingAskIdentity()
			assert.ok(identity)
			const replacement = taskFixture({ taskId: "task-b", askId: "ask-b" })
			controller.task = replacement
			await respond(api, identity)
			sinon.assert.notCalled(oldTask.handleWebviewAskResponse)
			sinon.assert.notCalled(replacement.getPendingAskIdentity)
			assert.deepEqual(replacement.handleWebviewAskResponse.firstCall.args[4], originalIdentity)
		})
	}

	it("rejects an identityless direct button call instead of binding the current ask", async () => {
		const task = taskFixture()
		await assert.rejects(createClineAPI(asController({ task })).pressPrimaryButton(), /captured task and ask identity/)
		sinon.assert.notCalled(task.getPendingAskIdentity)
		sinon.assert.notCalled(task.handleWebviewAskResponse)
	})

	it("reports a stale explicit response rejected by the core", async () => {
		const task = taskFixture()
		task.handleWebviewAskResponse.resolves(false)
		await assert.rejects(createClineAPI(asController({ task })).pressPrimaryButton(originalIdentity), /no longer pending/)
	})

	for (const [kind, handler] of [
		["condense", condense],
		["report_bug", reportBug],
	] as const) {
		it(`${kind} accepts only the exact question identity`, async () => {
			const task = taskFixture()
			const controller = asController({ task })
			await assert.rejects(handler(controller, AskResponseRequest.create()), /no longer pending/)
			await assert.rejects(
				handler(controller, AskResponseRequest.create({ taskId: "task-b", askId: "ask-a" })),
				/no longer pending/,
			)
			await assert.rejects(
				handler(controller, AskResponseRequest.create({ taskId: "task-a", askId: "old-ask" })),
				/no longer pending/,
			)
			sinon.assert.notCalled(task.handleWebviewAskResponse)
			await handler(controller, AskResponseRequest.create(originalIdentity))
			sinon.assert.calledWithExactly(task.getPendingAskIdentity, kind)
			sinon.assert.calledOnceWithExactly(
				task.handleWebviewAskResponse,
				"yesButtonClicked",
				undefined,
				undefined,
				undefined,
				originalIdentity,
			)
		})

		it(`${kind} reports a response rejected by the core instead of acknowledging success`, async () => {
			const task = taskFixture()
			task.handleWebviewAskResponse.resolves(false)
			await assert.rejects(
				handler(asController({ task }), AskResponseRequest.create(originalIdentity)),
				/no longer pending/,
			)
		})

		it(`${kind} cannot approve an unrelated pending ask`, async () => {
			const task = taskFixture()
			task.getPendingAskIdentity.returns(undefined)
			await assert.rejects(
				handler(asController({ task }), AskResponseRequest.create(originalIdentity)),
				/no longer pending/,
			)
			sinon.assert.notCalled(task.handleWebviewAskResponse)
		})
	}
})

function notebookCommandFixture(command: "addToCline" | "improveWithCline") {
	let resolveMention!: (value: string) => void
	const mention = new Promise<string>((resolve) => {
		resolveMention = resolve
	})
	const getFileMentionFromPath = sinon.stub().returns(mention)
	const commands = load(`../commands/${command}`, {
		"@/core/mentions": { getFileMentionFromPath },
		"@/integrations/diagnostics": { singleFileDiagnosticsToProblemsString: async () => "" },
		"@/services/telemetry": { telemetryService: { captureButtonClick: () => {} } },
		"@/shared/services/Logger": { Logger: { log: () => {} } },
		"@/hosts/host-provider": { HostProvider: { window: { showMessage: () => {} } } },
		"../ui/subscribeToAddToInput": { sendAddToInputEvent: async () => {} },
	})
	return {
		invoke: commands[command] as (
			controller: Controller,
			request: CommandContext,
			notebookContext: string,
		) => Promise<unknown>,
		resolveMention,
	}
}

describe("Notebook response routing across asynchronous file resolution", () => {
	for (const command of ["addToCline", "improveWithCline"] as const) {
		it(`${command} keeps the original question identity if a newer ask appears`, async () => {
			const { invoke, resolveMention } = notebookCommandFixture(command)
			const task = taskFixture()
			const controller = { task, initTask: sinon.stub().resolves() }
			const pending = invoke(asController(controller), CommandContext.create({ selectedText: "x" }), "cell")
			task.getPendingAskIdentity.returns({ taskId: "task-a", askId: "ask-b" })
			resolveMention("@/notebook.ipynb")
			await pending
			sinon.assert.calledOnce(task.getPendingAskIdentity)
			assert.deepEqual(task.handleWebviewAskResponse.firstCall.args[4], originalIdentity)
		})

		it(`${command} cannot route feedback into a replacement task`, async () => {
			const { invoke, resolveMention } = notebookCommandFixture(command)
			const task = taskFixture()
			const replacement = taskFixture({ taskId: "task-b", askId: "ask-b" })
			const controller = { task, initTask: sinon.stub().resolves() }
			const pending = invoke(asController(controller), CommandContext.create({ selectedText: "x" }), "cell")
			controller.task = replacement
			resolveMention("@/notebook.ipynb")
			await pending
			sinon.assert.notCalled(task.handleWebviewAskResponse)
			sinon.assert.notCalled(replacement.handleWebviewAskResponse)
			sinon.assert.notCalled(controller.initTask)
		})

		it(`${command} cannot overwrite a task created while file resolution was pending`, async () => {
			const { invoke, resolveMention } = notebookCommandFixture(command)
			const controller = {
				task: undefined as ReturnType<typeof taskFixture> | undefined,
				initTask: sinon.stub().resolves(),
			}
			const pending = invoke(asController(controller), CommandContext.create({ selectedText: "x" }), "cell")
			controller.task = taskFixture()
			resolveMention("@/notebook.ipynb")
			await pending
			sinon.assert.notCalled(controller.task.handleWebviewAskResponse)
			sinon.assert.notCalled(controller.initTask)
		})
	}
})
