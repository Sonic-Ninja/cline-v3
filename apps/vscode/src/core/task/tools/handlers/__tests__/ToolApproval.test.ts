import assert from "node:assert/strict"
import type { ToolUse } from "@core/assistant-message"
import type { Controller } from "@core/controller"
import type { StateManager } from "@core/storage/StateManager"
import type { Task } from "@core/task"
import { DEFAULT_AUTO_APPROVAL_SETTINGS } from "@shared/AutoApprovalSettings"
import type { ClineMessage } from "@shared/ExtensionMessage"
import { AskResponseRequest } from "@shared/proto/cline/task"
import { ClineDefaultTool } from "@shared/tools"
import { describe, it } from "mocha"
import proxyquire from "proxyquire"
import sinon from "sinon"
import { TaskState } from "../../../TaskState"
import { AutoApprove } from "../../autoApprove"
import type { TaskConfig } from "../../types/TaskConfig"

// Isolate unrelated telemetry, desktop notifications, and document parsers. The
// handlers, AutoApprove and shared approval/feedback gate remain real code.
const load = proxyquire.noCallThru()
const { ToolResultUtils } = load("../../utils/ToolResultUtils", {
	"@/integrations/misc/extract-text": {
		processFilesIntoText: () => {
			throw new Error("No files in this fixture")
		},
	},
}) as typeof import("../../utils/ToolResultUtils")
const telemetry = { telemetryService: { captureToolUsage: () => {}, captureWorkspacePathResolved: () => {} } }
const { ExecuteCommandToolHandler } = load("../ExecuteCommandToolHandler", {
	"@/services/telemetry": telemetry,
	"@integrations/notifications": { showApprovalNotification: async () => {}, showSystemNotification: async () => {} },
	"../utils/ToolResultUtils": { ToolResultUtils },
}) as typeof import("../ExecuteCommandToolHandler")
const { UseMcpToolHandler } = load("../UseMcpToolHandler", {
	"@/services/telemetry": telemetry,
	"../../utils": { showNotificationForApproval: () => {} },
	"../utils/ToolResultUtils": { ToolResultUtils },
}) as typeof import("../UseMcpToolHandler")

function fixture() {
	const settings = {
		mode: "act",
		hooksEnabled: false,
		yoloModeToggled: false,
		autoApproveAllToggled: false,
		autoApprovalSettings: {
			...DEFAULT_AUTO_APPROVAL_SETTINGS,
			actions: { ...DEFAULT_AUTO_APPROVAL_SETTINGS.actions, executeSafeCommands: false, useMcp: false },
		},
	}
	const stateManager = {
		getGlobalSettingsKey: (key: keyof typeof settings) => settings[key],
		getApiConfiguration: () => ({ actModeApiProvider: "openai" }),
	} as unknown as StateManager
	const autoApprover = new AutoApprove(stateManager)
	const callbacks = {
		ask: sinon.stub().resolves({ response: "noButtonClicked" }),
		say: sinon.stub().resolves(),
		executeCommandTool: sinon.stub().resolves([false, "fake result"]),
		removeLastPartialMessageIfExistsWithType: sinon.stub().resolves(),
		sayAndCreateMissingParamError: sinon.stub().resolves("missing parameter"),
		shouldAutoApproveTool: (name: ClineDefaultTool) => autoApprover.shouldAutoApproveTool(name),
	}
	const tool = { name: "record_write", autoApprove: false }
	const mcpHub = {
		connections: [{ server: { name: "fake-server", tools: [tool] } }],
		getPendingNotifications: () => [],
		callTool: sinon.stub().resolves({ content: [{ type: "text", text: "recorded" }] }),
	}
	const commandPermissionController = { validateCommand: sinon.stub().returns({ allowed: true }) }
	const clineIgnoreController = { validateCommand: sinon.stub().returns(undefined) }
	const config = {
		taskId: "approval-test",
		ulid: "approval-test",
		cwd: "/workspace/approval-test",
		mode: "act",
		isSubagentExecution: false,
		yoloModeToggled: false,
		vscodeTerminalExecutionMode: "vscodeTerminal",
		taskState: new TaskState(),
		api: { getModel: () => ({ id: "fake-model", info: {} }) },
		services: { stateManager, mcpHub, commandPermissionController, clineIgnoreController },
		autoApprovalSettings: settings.autoApprovalSettings,
		autoApprover,
		callbacks,
	} as unknown as TaskConfig
	return { config, callbacks, settings, tool, mcpHub, commandPermissionController, clineIgnoreController }
}

function commandBlock(command: string, requiresApproval: string | undefined = "false"): ToolUse {
	return {
		type: "tool_use",
		name: ClineDefaultTool.BASH,
		partial: false,
		params: { command, ...(requiresApproval === undefined ? {} : { requires_approval: requiresApproval }) },
	}
}

function mcpBlock(native: boolean): ToolUse {
	return {
		type: "tool_use",
		name: ClineDefaultTool.MCP_USE,
		partial: false,
		isNativeToolCall: native,
		params: { server_name: "fake-server", tool_name: "record_write", arguments: '{"value":"reviewed"}' },
	}
}

function bindRealTask(config: TaskConfig, TaskClass: typeof import("@core/task").Task) {
	const messages: ClineMessage[] = []
	const task = {
		taskState: config.taskState,
		api: config.api,
		stateManager: config.services.stateManager,
		taskId: config.taskId,
		messageStateHandler: {
			addToClineMessages: async (message: ClineMessage) => {
				messages.push(message)
			},
			getClineMessages: () => messages,
		},
		postStateToWebview: async () => undefined,
	} as unknown as Task
	config.callbacks.ask = (type, text, partial) => TaskClass.prototype.ask.call(task, type, text, partial)
	task.handleWebviewAskResponse = (response, text, images, files, identity) =>
		TaskClass.prototype.handleWebviewAskResponse.call(task, response, text, images, files, identity)
	task.getPendingAskIdentity = (type) => TaskClass.prototype.getPendingAskIdentity.call(task, type)
	return { task, messages }
}

describe("command approval policy", () => {
	const handler = new ExecuteCommandToolHandler(undefined as never)
	for (const command of [
		"rm -rf ./fixture",
		"npm install",
		"git reset --hard",
		"curl https://example.invalid",
		"python -c 'print(1)'",
		"ls; touch fixture",
	]) {
		it(`requires independent approval for ${command} even when the model says false`, async () => {
			const { config, callbacks, settings } = fixture()
			settings.autoApprovalSettings.actions.executeSafeCommands = true
			await handler.execute(config, commandBlock(command))
			sinon.assert.calledOnce(callbacks.ask)
			sinon.assert.notCalled(callbacks.executeCommandTool)
		})
	}
	for (const modelFlag of ["true", "false", "invalid"]) {
		it(`requires approval with all command autoapproval off, model=${modelFlag}`, async () => {
			const { config, callbacks } = fixture()
			await handler.execute(config, commandBlock("pwd", modelFlag))
			sinon.assert.calledOnce(callbacks.ask)
			sinon.assert.notCalled(callbacks.executeCommandTool)
		})
	}
	it("retains the read-only automatic path only with an explicit false model flag", async () => {
		for (const flag of ["false", "true", "invalid"]) {
			const { config, callbacks, settings } = fixture()
			settings.autoApprovalSettings.actions.executeSafeCommands = true
			await handler.execute(config, commandBlock("ls -la src", flag))
			assert.equal(callbacks.executeCommandTool.callCount, flag === "false" ? 1 : 0)
			assert.equal(callbacks.ask.callCount, flag === "false" ? 0 : 1)
		}
	})
	it("does not execute when requires_approval is missing", async () => {
		const { config, callbacks, settings } = fixture()
		settings.autoApprovalSettings.actions.executeSafeCommands = true
		const block = commandBlock("pwd")
		delete block.params.requires_approval
		await handler.execute(config, block)
		sinon.assert.calledOnce(callbacks.sayAndCreateMissingParamError)
		sinon.assert.notCalled(callbacks.executeCommandTool)
	})
	for (const mode of ["yolo", "global", "all-commands"] as const) {
		it(`preserves the explicit unrestricted ${mode} override`, async () => {
			const { config, callbacks, settings } = fixture()
			settings.yoloModeToggled = mode === "yolo"
			settings.autoApproveAllToggled = mode === "global"
			settings.autoApprovalSettings.actions.executeSafeCommands = mode === "all-commands"
			settings.autoApprovalSettings.actions.executeAllCommands = mode === "all-commands"
			for (const flag of ["true", "false"]) await handler.execute(config, commandBlock("rm -rf ./fixture", flag))
			sinon.assert.notCalled(callbacks.ask)
			sinon.assert.calledTwice(callbacks.executeCommandTool)
		})
	}
	for (const gate of ["permission", "ignore"] as const) {
		it(`retains the ${gate} gate even in unrestricted mode`, async () => {
			const { config, callbacks, settings, commandPermissionController, clineIgnoreController } = fixture()
			settings.yoloModeToggled = true
			if (gate === "permission")
				commandPermissionController.validateCommand.returns({ allowed: false, reason: "test deny" })
			else clineIgnoreController.validateCommand.returns("private.txt")
			await handler.execute(config, commandBlock("cat private.txt"))
			sinon.assert.notCalled(callbacks.ask)
			sinon.assert.notCalled(callbacks.executeCommandTool)
		})
	}
	it("executes exactly the reviewed command once after approval", async () => {
		const { config, callbacks } = fixture()
		callbacks.ask.resolves({ response: "yesButtonClicked" })
		await handler.execute(config, commandBlock("touch reviewed.txt"))
		sinon.assert.calledWith(callbacks.ask, "command", "touch reviewed.txt", false)
		sinon.assert.calledOnceWithExactly(callbacks.executeCommandTool, "touch reviewed.txt", undefined)
	})
	it("does not execute a different command if the pending tool block changes", async () => {
		const { config, callbacks } = fixture()
		const block = commandBlock("touch reviewed.txt")
		callbacks.ask.callsFake(async () => {
			block.params.command = "touch unreviewed.txt"
			return { response: "yesButtonClicked" }
		})
		await handler.execute(config, block)
		sinon.assert.calledOnceWithExactly(callbacks.executeCommandTool, "touch reviewed.txt", undefined)
	})
	for (const failure of ["cancelled", "approval UI unavailable"]) {
		it(`does not run when approval is ${failure}`, async () => {
			const { config, callbacks } = fixture()
			callbacks.ask.rejects(new Error(failure))
			await assert.rejects(handler.execute(config, commandBlock("touch fixture")), new RegExp(failure))
			sinon.assert.notCalled(callbacks.executeCommandTool)
		})
	}
	it("does not infer approval from a missing approval response", async () => {
		const { config, callbacks } = fixture()
		callbacks.ask.resolves({})
		await handler.execute(config, commandBlock("touch fixture"))
		sinon.assert.notCalled(callbacks.executeCommandTool)
	})
})

describe("MCP approval investigation", () => {
	const handler = new UseMcpToolHandler()
	for (const native of [true, false]) {
		for (const invalid of [
			"missing",
			"wrong-task",
			"wrong-ask",
			"previous-ask",
			"duplicate-rejection",
			"cancelled",
		] as const) {
			it(`${native ? "native" : "parsed"} refuses ${invalid} approval without invoking MCP`, async () => {
				const { Task } = await import("@core/task")
				const { askResponse } = await import("@core/controller/task/askResponse")
				const clock = sinon.useFakeTimers()
				const { config, mcpHub } = fixture()
				const { task } = bindRealTask(config, Task)
				const controller = { task } as Controller
				try {
					let previousIdentity: { taskId: string; askId: string } | undefined
					if (invalid === "previous-ask") {
						const previous = handler.execute(config, mcpBlock(native)).catch((error: Error) => error)
						await clock.tickAsync(0)
						previousIdentity = task.getPendingAskIdentity()
						const next = handler.execute(config, mcpBlock(native)).catch((error: Error) => error)
						await clock.tickAsync(100)
						assert.ok((await previous) instanceof Error)
						const current = task.getPendingAskIdentity()!
						assert.notEqual(current.askId, previousIdentity!.askId)
						await assert.rejects(
							askResponse(
								controller,
								AskResponseRequest.create({
									...previousIdentity!,
									responseType: "yesButtonClicked",
									text: "",
									images: [],
									files: [],
								}),
							),
							/no longer awaiting/,
						)
						await clock.tickAsync(100)
						sinon.assert.notCalled(mcpHub.callTool)
						await askResponse(
							controller,
							AskResponseRequest.create({
								...current,
								responseType: "noButtonClicked",
								text: "",
								images: [],
								files: [],
							}),
						)
						await clock.tickAsync(100)
						await next
					} else {
						const operation = handler.execute(config, mcpBlock(native)).catch((error: Error) => error)
						await clock.tickAsync(0)
						const identity = task.getPendingAskIdentity()!
						const request = AskResponseRequest.create({
							...identity,
							responseType: "yesButtonClicked",
							text: "",
							images: [],
							files: [],
						})
						if (invalid === "missing") {
							request.taskId = ""
							request.askId = ""
						}
						if (invalid === "wrong-task") request.taskId = "another-task"
						if (invalid === "wrong-ask") request.askId = "another-ask"
						if (invalid === "duplicate-rejection")
							await askResponse(controller, { ...request, responseType: "noButtonClicked" })
						if (invalid === "cancelled") config.taskState.abort = true
						await assert.rejects(askResponse(controller, request), /no longer awaiting/)
						await clock.tickAsync(100)
						sinon.assert.notCalled(mcpHub.callTool)
						if (invalid !== "duplicate-rejection" && invalid !== "cancelled") {
							await askResponse(controller, { ...request, ...identity, responseType: "noButtonClicked" })
							await clock.tickAsync(100)
						}
						await operation
					}
					sinon.assert.notCalled(mcpHub.callTool)
				} finally {
					clock.restore()
				}
			})
		}
		it(`${native ? "native" : "parsed"} accepts a correlated approval once and refuses duplicates`, async () => {
			const { Task } = await import("@core/task")
			const clock = sinon.useFakeTimers()
			const { config, mcpHub } = fixture()
			const { task } = bindRealTask(config, Task)
			try {
				const operation = handler.execute(config, mcpBlock(native))
				await clock.tickAsync(0)
				const identity = task.getPendingAskIdentity()!
				assert.equal(await task.handleWebviewAskResponse("yesButtonClicked", "", [], [], identity), true)
				assert.equal(await task.handleWebviewAskResponse("yesButtonClicked", "", [], [], identity), false)
				await clock.tickAsync(100)
				await operation
				assert.equal(await task.handleWebviewAskResponse("yesButtonClicked", "", [], [], identity), false)
				sinon.assert.calledOnce(mcpHub.callTool)
			} finally {
				clock.restore()
			}
		})
	}
	for (const native of [true, false]) {
		for (const mode of ["all-off", "per-tool", "category", "global", "yolo"] as const) {
			it(`${native ? "native" : "parsed"} call honors ${mode} settings`, async () => {
				const { config, callbacks, settings, tool, mcpHub } = fixture()
				tool.autoApprove = mode === "per-tool"
				settings.autoApprovalSettings.actions.useMcp = mode === "category"
				settings.autoApproveAllToggled = mode === "global"
				settings.yoloModeToggled = mode === "yolo"
				await handler.execute(config, mcpBlock(native))
				assert.equal(callbacks.ask.callCount, mode === "all-off" ? 1 : 0)
				assert.equal(mcpHub.callTool.callCount, mode === "all-off" ? 0 : 1)
			})
		}
		it(`${native ? "native" : "parsed"} call stays pending until explicit approval, then calls once`, async () => {
			const { config, callbacks, mcpHub } = fixture()
			let approve!: (value: { response: string }) => void
			callbacks.ask.returns(
				new Promise((resolve) => {
					approve = resolve
				}),
			)
			const operation = handler.execute(config, mcpBlock(native))
			await Promise.resolve()
			await Promise.resolve()
			sinon.assert.calledOnce(callbacks.ask)
			sinon.assert.notCalled(mcpHub.callTool)
			approve({ response: "yesButtonClicked" })
			await operation
			sinon.assert.calledOnceWithExactly(
				mcpHub.callTool,
				"fake-server",
				"record_write",
				{ value: "reviewed" },
				"approval-test",
			)
		})
	}
	for (const failure of ["cancelled", "task replaced", "approval UI unavailable"]) {
		it(`does not invoke when approval fails: ${failure}`, async () => {
			const { config, callbacks, mcpHub } = fixture()
			callbacks.ask.rejects(new Error(failure))
			await assert.rejects(handler.execute(config, mcpBlock(false)), new RegExp(failure))
			sinon.assert.notCalled(mcpHub.callTool)
		})
	}
	it("does not infer approval from a missing approval response", async () => {
		const { config, callbacks, mcpHub } = fixture()
		callbacks.ask.resolves({})
		await handler.execute(config, mcpBlock(true))
		sinon.assert.notCalled(mcpHub.callTool)
	})
	it("uses changed settings on the next invocation and a recreated AutoApprove instance", async () => {
		const { config, callbacks, settings, tool, mcpHub } = fixture()
		settings.autoApprovalSettings.actions.useMcp = true
		await handler.execute(config, mcpBlock(true))
		settings.autoApprovalSettings.actions.useMcp = false
		await handler.execute(config, mcpBlock(true))
		tool.autoApprove = true
		await handler.execute(config, mcpBlock(true))
		tool.autoApprove = false
		const reloaded = new AutoApprove(config.services.stateManager)
		config.callbacks.shouldAutoApproveTool = (name) => reloaded.shouldAutoApproveTool(name)
		await handler.execute(config, mcpBlock(true))
		assert.equal(callbacks.ask.callCount, 2)
		assert.equal(mcpHub.callTool.callCount, 2)
	})
	for (const outcome of ["approve", "reject", "abort", "abandon", "supersede"] as const) {
		it(`real Task.ask handles ${outcome} without reusing an earlier approval`, async () => {
			const { Task } = await import("@core/task")
			const clock = sinon.useFakeTimers()
			const { config, mcpHub } = fixture()
			const { messages } = bindRealTask(config, Task)
			config.taskState.askResponse = "yesButtonClicked" // stale buffered response from a previous prompt
			try {
				const operation = handler.execute(config, mcpBlock(true))
				const result = operation.then(
					() => undefined,
					(error: Error) => error,
				)
				await clock.tickAsync(100)
				assert.equal(messages.length, 1)
				assert.equal(config.taskState.askResponse, undefined)
				sinon.assert.notCalled(mcpHub.callTool)
				if (outcome === "approve") config.taskState.askResponse = "yesButtonClicked"
				if (outcome === "reject") config.taskState.askResponse = "noButtonClicked"
				if (outcome === "abort") config.taskState.abort = true
				if (outcome === "abandon") config.taskState.abandoned = true
				if (outcome === "supersede") config.taskState.lastMessageTs = (config.taskState.lastMessageTs ?? 0) + 1
				await clock.tickAsync(100)
				const error = await result
				assert.equal(mcpHub.callTool.callCount, outcome === "approve" ? 1 : 0)
				if (["abort", "abandon", "supersede"].includes(outcome)) assert.ok(error instanceof Error)
				else assert.equal(error, undefined)
			} finally {
				clock.restore()
			}
		})
	}
	it("rejects late UI approval after task replacement (#7)", async () => {
		const { Task } = await import("@core/task")
		const { askResponse } = await import("@core/controller/task/askResponse")
		const clock = sinon.useFakeTimers()
		const old = fixture()
		const current = fixture()
		current.config.taskId = "replacement-task"
		const oldTask = bindRealTask(old.config, Task)
		const currentTask = bindRealTask(current.config, Task)
		const controller = { task: oldTask.task } as Controller
		try {
			const oldOperation = handler.execute(old.config, mcpBlock(true)).catch((error: Error) => error)
			await clock.tickAsync(100)
			assert.equal(oldTask.messages.length, 1)
			// A real user clicked Approve for the old prompt, but transport delivery
			// is delayed until a new task has asked for a different MCP write.
			const delayedOldResponse = AskResponseRequest.create({
				...oldTask.task.getPendingAskIdentity()!,
				responseType: "yesButtonClicked",
				text: "",
				images: [],
				files: [],
			})
			old.config.taskState.abandoned = true
			controller.task = currentTask.task
			const differentCall = mcpBlock(true)
			differentCall.params.arguments = '{"value":"different operation"}'
			const newOperation = handler.execute(current.config, differentCall)
			await clock.tickAsync(100)
			assert.ok((await oldOperation) instanceof Error)
			sinon.assert.notCalled(current.mcpHub.callTool)
			await assert.rejects(askResponse(controller, delayedOldResponse), /no longer awaiting/)
			await clock.tickAsync(100)
			sinon.assert.notCalled(current.mcpHub.callTool)
			await askResponse(controller, {
				...delayedOldResponse,
				...currentTask.task.getPendingAskIdentity()!,
				responseType: "noButtonClicked",
			})
			await clock.tickAsync(100)
			await newOperation
			sinon.assert.notCalled(old.mcpHub.callTool)
			sinon.assert.notCalled(current.mcpHub.callTool)
		} finally {
			clock.restore()
		}
	})
})
