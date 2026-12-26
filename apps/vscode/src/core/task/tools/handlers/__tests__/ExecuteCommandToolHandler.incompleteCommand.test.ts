import { strict as assert } from "node:assert"
import { ClineDefaultTool } from "@shared/tools"
import { afterEach, beforeEach, describe, it } from "mocha"
import sinon from "sinon"
import { TaskState } from "../../../TaskState"
import { ToolValidator } from "../../ToolValidator"
import type { TaskConfig } from "../../types/TaskConfig"
import { ExecuteCommandToolHandler } from "../ExecuteCommandToolHandler"

/**
 * Tests for the pre-approval completeness check in ExecuteCommandToolHandler.execute().
 *
 * An incomplete command (e.g. an unclosed quote) must be refused before the user is asked to
 * approve it and before anything is sent to the terminal, and the model must be told why.
 */

const INCOMPLETE_ERROR = "The command was not executed because it is incomplete: it contains a double quote"

function createConfig(options: { isSubagentExecution?: boolean; incompleteCommandError?: string; omitCheck?: boolean } = {}) {
	const taskState = new TaskState()

	const callbacks: Record<string, sinon.SinonStub> = {
		say: sinon.stub().resolves(undefined),
		ask: sinon.stub().resolves({ response: "yesButtonClicked" }),
		saveCheckpoint: sinon.stub().resolves(),
		sayAndCreateMissingParamError: sinon.stub().resolves("missing"),
		removeLastPartialMessageIfExistsWithType: sinon.stub().resolves(),
		shouldAutoApproveToolWithPath: sinon.stub().resolves(true),
		postStateToWebview: sinon.stub().resolves(),
		cancelTask: sinon.stub().resolves(),
		updateTaskHistory: sinon.stub().resolves([]),
		switchToActMode: sinon.stub().resolves(false),
		setActiveHookExecution: sinon.stub().resolves(),
		clearActiveHookExecution: sinon.stub().resolves(),
		getActiveHookExecution: sinon.stub().resolves(undefined),
		runUserPromptSubmitHook: sinon.stub().resolves({}),
		executeCommandTool: sinon.stub().resolves([false, "ok"]),
		cancelRunningCommandTool: sinon.stub().resolves(false),
		doesLatestTaskCompletionHaveNewChanges: sinon.stub().resolves(false),
		updateFCListFromToolResponse: sinon.stub().resolves(),
		shouldAutoApproveTool: sinon.stub().returns([true, true]),
		reinitExistingTaskFromId: sinon.stub().resolves(),
		applyLatestBrowserSettings: sinon.stub().resolves(undefined),
	}
	if (!options.omitCheck) {
		callbacks.getIncompleteCommandError = sinon.stub().returns(options.incompleteCommandError)
	}

	const config = {
		taskId: "task-1",
		ulid: "ulid-1",
		cwd: "/tmp/workspace",
		mode: "act",
		strictPlanModeEnabled: false,
		yoloModeToggled: false,
		doubleCheckCompletionEnabled: false,
		vscodeTerminalExecutionMode: "vscodeTerminal",
		enableParallelToolCalling: true,
		isSubagentExecution: options.isSubagentExecution ?? false,
		taskState,
		messageState: {},
		api: {
			getModel: () => ({ id: "test-model", info: { supportsImages: false } }),
		},
		autoApprovalSettings: {
			enableNotifications: false,
			actions: { executeSafeCommands: true, executeAllCommands: true },
		},
		autoApprover: {
			shouldAutoApproveTool: sinon.stub().returns([true, true]),
		},
		browserSettings: {},
		focusChainSettings: {},
		services: {
			stateManager: {
				getGlobalStateKey: () => undefined,
				getGlobalSettingsKey: (key: string) => {
					if (key === "mode") return "act"
					if (key === "hooksEnabled") return false
					return undefined
				},
				getApiConfiguration: () => ({
					planModeApiProvider: "openai",
					actModeApiProvider: "openai",
				}),
			},
			fileContextTracker: {},
			mcpHub: {},
			browserSession: {},
			urlContentFetcher: {},
			diffViewProvider: {},
			clineIgnoreController: { validateCommand: () => undefined },
			commandPermissionController: { validateCommand: () => ({ allowed: true, reason: "no_config" }) },
			contextManager: {},
		},
		callbacks,
		coordinator: { getHandler: sinon.stub() },
	} as unknown as TaskConfig

	const handler = new ExecuteCommandToolHandler(new ToolValidator({ validateAccess: () => true } as any))

	return { config, callbacks, taskState, handler }
}

function makeBlock(command: string) {
	return {
		type: "tool_use" as const,
		name: ClineDefaultTool.BASH,
		params: { command, requires_approval: "false" },
		partial: false,
	}
}

describe("ExecuteCommandToolHandler.execute – incomplete commands", () => {
	let sandbox: sinon.SinonSandbox

	beforeEach(() => {
		sandbox = sinon.createSandbox()
	})

	afterEach(() => {
		sandbox.restore()
	})

	it("refuses an incomplete command before approval and without touching the terminal", async () => {
		const { config, callbacks, taskState, handler } = createConfig({ incompleteCommandError: INCOMPLETE_ERROR })
		const command = 'git commit -m "Fix terminal execution'

		const result = await handler.execute(config, makeBlock(command))

		// The model is told what is wrong instead of the command being run
		assert.ok(String(result).includes(INCOMPLETE_ERROR))
		sinon.assert.calledOnceWithExactly(callbacks.getIncompleteCommandError, command)
		sinon.assert.notCalled(callbacks.executeCommandTool)

		// The user is never asked to approve it, and any streamed approval prompt is removed
		sinon.assert.notCalled(callbacks.ask)
		sinon.assert.calledWith(callbacks.removeLastPartialMessageIfExistsWithType, "ask", "command")
		sinon.assert.calledWith(callbacks.say, "error", INCOMPLETE_ERROR)

		assert.equal(taskState.consecutiveMistakeCount, 1)
		assert.equal(taskState.didRejectTool, false)
	})

	it("runs a command the check reports no issue for", async () => {
		const { config, callbacks, taskState, handler } = createConfig({ incompleteCommandError: undefined })

		const result = await handler.execute(config, makeBlock('git commit -m "Fix terminal execution"'))

		assert.equal(result, "ok")
		sinon.assert.calledOnce(callbacks.getIncompleteCommandError)
		sinon.assert.calledOnce(callbacks.executeCommandTool)
		assert.equal(callbacks.executeCommandTool.firstCall.args[0], 'git commit -m "Fix terminal execution"')
		assert.equal(taskState.consecutiveMistakeCount, 0)
	})

	it("runs the command when the optional check callback is not provided", async () => {
		const { config, callbacks, handler } = createConfig({ omitCheck: true })

		const result = await handler.execute(config, makeBlock("ls -la"))

		assert.equal(result, "ok")
		sinon.assert.calledOnce(callbacks.executeCommandTool)
	})

	it("does not check subagent commands, which run in the non-interactive background shell", async () => {
		const { config, callbacks, handler } = createConfig({
			isSubagentExecution: true,
			incompleteCommandError: INCOMPLETE_ERROR,
		})

		const result = await handler.execute(config, makeBlock('echo "unclosed'))

		assert.equal(result, "ok")
		sinon.assert.notCalled(callbacks.getIncompleteCommandError)
		sinon.assert.calledOnce(callbacks.executeCommandTool)
	})

	it("counts repeated incomplete commands towards the mistake limit", async () => {
		const { config, callbacks, taskState, handler } = createConfig({ incompleteCommandError: INCOMPLETE_ERROR })

		await handler.execute(config, makeBlock('echo "one'))
		await handler.execute(config, makeBlock('echo "two'))
		await handler.execute(config, makeBlock('echo "three'))

		assert.equal(taskState.consecutiveMistakeCount, 3)
		sinon.assert.notCalled(callbacks.executeCommandTool)
	})

	it("adds an incomplete command to the mistakes made before it", async () => {
		const { config, taskState, handler } = createConfig({ incompleteCommandError: INCOMPLETE_ERROR })
		taskState.consecutiveMistakeCount = 2

		await handler.execute(config, makeBlock('echo "unclosed'))

		assert.equal(taskState.consecutiveMistakeCount, 3)
	})

	it("resets the mistake count when a complete command runs after incomplete ones", async () => {
		const { config, callbacks, taskState, handler } = createConfig({ incompleteCommandError: undefined })
		callbacks.getIncompleteCommandError.onFirstCall().returns(INCOMPLETE_ERROR)
		callbacks.getIncompleteCommandError.onSecondCall().returns(INCOMPLETE_ERROR)

		await handler.execute(config, makeBlock('echo "one'))
		await handler.execute(config, makeBlock('echo "two'))
		assert.equal(taskState.consecutiveMistakeCount, 2)

		const result = await handler.execute(config, makeBlock('echo "three"'))

		assert.equal(result, "ok")
		sinon.assert.calledOnce(callbacks.executeCommandTool)
		assert.equal(taskState.consecutiveMistakeCount, 0)
	})
})
