/**
 * Tests for ChatView component exit and cleanup behavior
 *
 * These tests verify that when the user exits (via shutdown event or other means),
 * the input field is properly hidden before the app terminates.
 */

import { Text } from "ink"
import { cleanup, render } from "ink-testing-library"
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useTaskState } from "../context/TaskContext"
import { getButtonConfig } from "./ActionButtons"
import { ChatView } from "./ChatView"

// Observe the rendered shutdown state instead of assuming Ink flushes in 60ms.
const waitForInputHidden = (lastFrame: () => string | undefined) =>
	vi.waitFor(() => expect(lastFrame()).not.toContain("Input:"), {
		timeout: 2000,
		interval: 10,
	})

afterEach(() => cleanup())

// Type for our exit mock function
type ExitMockFn = ReturnType<typeof vi.fn> & (() => void)

// Track shutdown event state
const shutdownMockState = {
	listeners: [] as Array<() => void>,
	fire: () => {
		shutdownMockState.listeners.forEach((listener) => listener())
	},
	reset: () => {
		shutdownMockState.listeners = []
	},
}

// Mock vscode-shim shutdownEvent
vi.mock("../vscode-shim", () => ({
	shutdownEvent: {
		event: (listener: () => void) => {
			shutdownMockState.listeners.push(listener)
			return {
				dispose: () => {
					const idx = shutdownMockState.listeners.indexOf(listener)
					if (idx >= 0) shutdownMockState.listeners.splice(idx, 1)
				},
			}
		},
		fire: () => shutdownMockState.fire(),
	},
}))

// Mock TaskContext
vi.mock("../context/TaskContext", () => ({
	useTaskState: vi.fn(() => ({
		clineMessages: [],
		mode: "act",
	})),
	useTaskContext: vi.fn(() => ({
		controller: null,
	})),
}))

// Mock useIsSpinnerActive hook
vi.mock("../hooks/useStateSubscriber", () => ({
	useIsSpinnerActive: vi.fn(() => ({
		isActive: false,
		startTime: null,
	})),
}))

// Mock StateManager
vi.mock("@/core/storage/StateManager", () => ({
	StateManager: {
		get: vi.fn(() => ({
			getGlobalSettingsKey: vi.fn((key: string) => {
				if (key === "mode") return "act"
				if (key === "yoloModeToggled") return false
				if (key === "actModeApiModelId") return "claude-sonnet-4-20250514"
				return null
			}),
			setGlobalState: vi.fn(),
		})),
	},
}))

// Mock child components that aren't under test
vi.mock("./ActionButtons", async (importOriginal) => ({
	...(await importOriginal<typeof import("./ActionButtons")>()),
	ActionButtons: () => React.createElement(Text, null, "ActionButtons"),
	getButtonConfig: vi.fn(() => ({ enableButtons: false })),
}))

vi.mock("./AsciiMotionCli", () => ({
	AsciiMotionCli: () => React.createElement(Text, null, "AsciiMotion"),
	StaticRobotFrame: () => React.createElement(Text, null, "StaticRobot"),
}))

vi.mock("./ChatMessage", () => ({
	ChatMessage: ({ message }: { message?: { ts?: number } }) => React.createElement(Text, null, `Message: ${message?.ts}`),
}))

vi.mock("./FileMentionMenu", () => ({
	FileMentionMenu: () => React.createElement(Text, null, "FileMentionMenu"),
}))

vi.mock("./HighlightedInput", () => ({
	HighlightedInput: ({ text }: { text?: string }) => React.createElement(Text, null, `Input: ${text}`),
}))

vi.mock("./HistoryPanelContent", () => ({
	HistoryPanelContent: () => React.createElement(Text, null, "HistoryPanel"),
}))

vi.mock("./SettingsPanelContent", () => ({
	SettingsPanelContent: () => React.createElement(Text, null, "SettingsPanel"),
}))

vi.mock("./SkillsPanelContent", () => ({
	SkillsPanelContent: () => React.createElement(Text, null, "SkillsPanel"),
}))

vi.mock("./HelpPanelContent", () => ({
	HelpPanelContent: () => React.createElement(Text, null, "HelpPanel"),
}))

vi.mock("./ModelPicker", () => ({ providerModels: {} }))

vi.mock("./SlashCommandMenu", () => ({
	SlashCommandMenu: () => React.createElement(Text, null, "SlashMenu"),
}))

vi.mock("./ThinkingIndicator", () => ({
	ThinkingIndicator: () => React.createElement(Text, null, "ThinkingIndicator"),
}))

// Mock utility functions
vi.mock("../utils/file-search", () => ({
	checkAndWarnRipgrepMissing: vi.fn(() => false),
	extractMentionQuery: vi.fn(() => ({
		inMentionMode: false,
		query: "",
		atIndex: -1,
	})),
	getRipgrepInstallInstructions: vi.fn(() => "brew install ripgrep"),
	insertMention: vi.fn((text: string) => text),
	searchWorkspaceFiles: vi.fn(async () => []),
}))

vi.mock("../utils/slash-commands", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../utils/slash-commands")>()
	return {
		...actual,
		extractSlashQuery: vi.fn(() => ({
			inSlashMode: false,
			query: "",
			slashIndex: -1,
		})),
		filterCommands: vi.fn(() => []),
		insertSlashCommand: vi.fn((text: string) => text),
		sortCommandsWorkflowsFirst: vi.fn((cmds: unknown[]) => cmds),
	}
})

vi.mock("../utils/input", () => ({
	isMouseEscapeSequence: vi.fn(() => false),
}))

vi.mock("../utils/parser", async (importOriginal) => ({
	...(await importOriginal<typeof import("../utils/parser")>()),
	parseImagesFromInput: vi.fn((text: string) => ({
		prompt: text,
		imagePaths: [],
	})),
}))

vi.mock("../utils/tools", () => ({
	isFileEditTool: vi.fn(() => false),
	parseToolFromMessage: vi.fn(() => null),
}))

vi.mock("../utils/display", () => ({
	setTerminalTitle: vi.fn(),
}))

vi.mock("../utils/cursor", () => ({
	moveCursorUp: vi.fn((_text: string, pos: number) => pos),
	moveCursorDown: vi.fn((_text: string, pos: number) => pos),
}))

vi.mock("@/core/controller/slash/getAvailableSlashCommands", () => ({
	getAvailableSlashCommands: vi.fn(async () => ({ commands: [] })),
}))

vi.mock("@/core/controller/task/showTaskWithId", () => ({
	showTaskWithId: vi.fn(async () => {}),
}))

vi.mock("@shared/combineCommandSequences", () => ({
	combineCommandSequences: vi.fn((messages: unknown[]) => messages),
}))

vi.mock("@shared/getApiMetrics", () => ({
	getApiMetrics: vi.fn(() => ({
		totalTokensIn: 0,
		totalTokensOut: 0,
		totalCost: 0,
	})),
	getLastApiReqTotalTokens: vi.fn(() => 0),
}))

vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("child_process")>()),
	exec: vi.fn(),
	execSync: vi.fn(() => "main"),
}))

// Mock telemetry service to prevent HostProvider errors in shutdown handler
vi.mock("@/services/telemetry", () => ({
	telemetryService: {
		captureHostEvent: vi.fn(),
	},
}))

// Helper to create a typed mock for onExit
const createExitMock = (): ExitMockFn => vi.fn() as ExitMockFn

describe("ChatView Exit and Cleanup", () => {
	let mockOnExit: ExitMockFn

	beforeEach(() => {
		vi.clearAllMocks()
		shutdownMockState.reset()
		mockOnExit = createExitMock()
	})

	afterEach(() => {
		vi.restoreAllMocks()
	})

	describe("Initial render state", () => {
		it("should render with input field, footer, and mode toggle visible", () => {
			const { lastFrame } = render(<ChatView onExit={mockOnExit} />)
			const frame = lastFrame()

			// Input field visible
			expect(frame).toContain("Input:")
			// Footer with help text
			expect(frame).toContain("@ for files")
			expect(frame).toContain("/ for commands")
			// Mode toggle
			expect(frame).toContain("Plan")
			expect(frame).toContain("Act")
		})
	})

	describe("Shutdown event handling", () => {
		it("should subscribe on mount and unsubscribe on unmount", () => {
			const { unmount } = render(<ChatView onExit={mockOnExit} />)
			expect(shutdownMockState.listeners.length).toBe(1)

			unmount()
			expect(shutdownMockState.listeners.length).toBe(0)
		})

		it("should hide input when shutdown event fires", async () => {
			const { lastFrame } = render(<ChatView onExit={mockOnExit} />)

			// Input should be visible initially
			expect(lastFrame()).toContain("Input:")

			// Fire shutdown event (simulates Ctrl+C)
			shutdownMockState.fire()
			await waitForInputHidden(lastFrame)

			// Input should be hidden after shutdown
			expect(lastFrame()).not.toContain("Input:")
		})

		it("should preserve footer when shutdown event fires", async () => {
			const { lastFrame } = render(<ChatView onExit={mockOnExit} />)

			// Footer should be visible initially
			expect(lastFrame()).toContain("@ for files")

			// Fire shutdown event
			shutdownMockState.fire()
			await waitForInputHidden(lastFrame)

			// Footer should still be present (only input is hidden)
			expect(lastFrame()).toContain("@ for files")
		})
	})

	describe("Edge cases", () => {
		it("should handle shutdown event when onExit prop is undefined", async () => {
			const { lastFrame } = render(<ChatView />)

			// Fire shutdown event
			shutdownMockState.fire()
			await waitForInputHidden(lastFrame)

			// Should not throw, UI should still hide
			expect(lastFrame()).not.toContain("Input:")
		})

		it("should handle multiple shutdown events gracefully", async () => {
			const { lastFrame } = render(<ChatView onExit={mockOnExit} />)

			// Fire multiple shutdown events
			shutdownMockState.fire()
			shutdownMockState.fire()
			shutdownMockState.fire()

			await waitForInputHidden(lastFrame)

			// UI should still hide properly
			expect(lastFrame()).not.toContain("Input:")
		})
	})
})

describe("ChatView UI State During Exit", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		shutdownMockState.reset()
	})

	it("should preserve static content and footer, only hide input during exit", async () => {
		const onExit = createExitMock()
		const { lastFrame } = render(<ChatView onExit={onExit} />)

		// Footer contains auto-approve toggle
		expect(lastFrame()).toContain("Auto-approve")
		expect(lastFrame()).toContain("What can I do for you?")
		expect(lastFrame()).toContain("Input:")

		// Fire shutdown event
		shutdownMockState.fire()
		await waitForInputHidden(lastFrame)

		const frameAfter = lastFrame()

		// Static content should still be present
		expect(frameAfter).toContain("What can I do for you?")
		// Footer should still be present (only input is hidden)
		expect(frameAfter).toContain("Auto-approve")
		// Input should be hidden
		expect(frameAfter).not.toContain("Input:")
	})
})

describe("ChatView correlated approvals and resume", () => {
	const createController = () => ({
		task: {
			taskId: "requested-task",
			getPendingAskIdentity: vi.fn<(type: string) => { taskId: string; askId: string } | undefined>(() => undefined),
			handleWebviewAskResponse: vi.fn().mockResolvedValue(true),
		},
		initTask: vi.fn(),
	})

	beforeEach(() => {
		vi.clearAllMocks()
		shutdownMockState.reset()
	})
	afterEach(() => {
		vi.useRealTimers()
		vi.mocked(useTaskState).mockReturnValue({
			clineMessages: [],
			mode: "act",
		} as ReturnType<typeof useTaskState>)
		vi.mocked(getButtonConfig).mockReturnValue({
			enableButtons: false,
			sendingDisabled: false,
		})
	})

	it("attaches the displayed ask token to keyboard approval", async () => {
		const controller = createController()
		vi.mocked(useTaskState).mockReturnValue({
			clineMessages: [
				{
					ts: 1,
					type: "ask",
					ask: "tool",
					taskId: "requested-task",
					askId: "displayed-ask",
					text: "Approval",
				},
			],
			mode: "act",
		} as ReturnType<typeof useTaskState>)
		vi.mocked(getButtonConfig).mockReturnValue({
			enableButtons: true,
			sendingDisabled: false,
			primaryText: "Approve",
			primaryAction: "approve",
		})
		const { stdin } = render(<ChatView controller={controller} />)
		stdin.write("1")
		await vi.waitFor(() =>
			expect(controller.task.handleWebviewAskResponse).toHaveBeenCalledExactlyOnceWith(
				"yesButtonClicked",
				undefined,
				undefined,
				undefined,
				{ taskId: "requested-task", askId: "displayed-ask" },
			),
		)
	})

	it("preserves draft text and restores controls when the ask response is rejected", async () => {
		const controller = createController()
		controller.task.handleWebviewAskResponse.mockResolvedValue(false)
		let resolveResponse!: (accepted: boolean) => void
		const response = new Promise<boolean>((resolve) => { resolveResponse = resolve })
		controller.task.handleWebviewAskResponse.mockReturnValueOnce(response)
		vi.mocked(useTaskState).mockReturnValue({
			clineMessages: [
				{
					ts: 1,
					type: "ask",
					ask: "followup",
					taskId: "requested-task",
					askId: "stale-ask",
					text: JSON.stringify({ question: "Question", options: ["Continue"] }),
				},
			],
			mode: "act",
		} as ReturnType<typeof useTaskState>)
		const { stdin, lastFrame, rerender } = render(<ChatView controller={controller} />)
		await act(async () => { stdin.write("Keep my draft") })
		await vi.waitFor(() => expect(lastFrame()).toContain("Input: Keep my draft"), { timeout: 2000, interval: 10 })
		await act(async () => { stdin.write("\r") })
		await vi.waitFor(() => expect(controller.task.handleWebviewAskResponse).toHaveBeenCalledOnce())
		await act(async () => { rerender(<ChatView controller={controller} />) })
		await vi.waitFor(() => {
			expect(lastFrame()).toContain("(1-1 or type)")
			expect(lastFrame()).toContain("Input: Keep my draft")
		}, { timeout: 2000, interval: 10 })
		// A second Enter while the answer is pending must not dispatch again or
		// route the draft into the new-task handler.
		await act(async () => { stdin.write("\r") })
		expect(controller.task.handleWebviewAskResponse).toHaveBeenCalledOnce()
		await act(async () => {
			resolveResponse(false)
			await response
			rerender(<ChatView controller={controller} />)
		})
		await vi.waitFor(() => expect(lastFrame()).toContain("(1-1 or type)"), { timeout: 2000, interval: 10 })
		await act(async () => { stdin.write("\r") })
		await vi.waitFor(() => expect(controller.task.handleWebviewAskResponse).toHaveBeenCalledTimes(2))
		expect(controller.initTask).not.toHaveBeenCalled()
		expect(lastFrame()).toContain("Input: Keep my draft")
		expect(controller.task.handleWebviewAskResponse).toHaveBeenLastCalledWith(
			"messageResponse",
			"Keep my draft",
			undefined,
			undefined,
			{ taskId: "requested-task", askId: "stale-ask" },
		)
	})

	it("waits for the requested task's resume ask instead of answering a current tool ask", async () => {
		vi.useFakeTimers()
		const controller = createController()
		const onError = vi.fn()
		render(<ChatView controller={controller} taskId="requested-task" initialPrompt="Continue" onError={onError} />)
		await vi.advanceTimersByTimeAsync(100)
		expect(controller.task.getPendingAskIdentity).toHaveBeenCalledWith("resume_task")
		expect(controller.task.getPendingAskIdentity).toHaveBeenCalledWith("resume_completed_task")
		expect(controller.task.handleWebviewAskResponse).not.toHaveBeenCalled()
		controller.task.getPendingAskIdentity.mockImplementation((type) =>
			type === "resume_task" ? { taskId: "requested-task", askId: "resume-ask" } : undefined,
		)
		await vi.advanceTimersByTimeAsync(100)
		expect(controller.task.handleWebviewAskResponse).toHaveBeenCalledExactlyOnceWith(
			"messageResponse",
			"Continue",
			undefined,
			undefined,
			{ taskId: "requested-task", askId: "resume-ask" },
		)
		expect(controller.initTask).not.toHaveBeenCalled()
		expect(onError).not.toHaveBeenCalled()
	})

	it("fails readiness without answering an unrelated task or creating a new task", async () => {
		vi.useFakeTimers()
		const controller = createController()
		controller.task.taskId = "unrelated-task"
		controller.task.getPendingAskIdentity.mockReturnValue({
			taskId: "unrelated-task",
			askId: "unrelated-ask",
		})
		const onError = vi.fn()
		render(<ChatView controller={controller} taskId="requested-task" initialPrompt="Continue" onError={onError} />)
		await vi.advanceTimersByTimeAsync(5100)
		expect(controller.task.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(controller.initTask).not.toHaveBeenCalled()
		expect(onError).toHaveBeenCalledOnce()
	})

	it("does not submit a delayed resume after the view unmounts", async () => {
		vi.useFakeTimers()
		const controller = createController()
		const { unmount } = render(<ChatView controller={controller} taskId="requested-task" initialPrompt="Continue" />)
		await vi.advanceTimersByTimeAsync(100)
		unmount()
		controller.task.getPendingAskIdentity.mockReturnValue({
			taskId: "requested-task",
			askId: "late-ask",
		})
		await vi.advanceTimersByTimeAsync(100)
		expect(controller.task.handleWebviewAskResponse).not.toHaveBeenCalled()
	})

	it("does not follow a replacement Task with the same ID while waiting for resume", async () => {
		vi.useFakeTimers()
		const controller = createController()
		const original = controller.task
		const replacement = createController().task
		replacement.getPendingAskIdentity.mockReturnValue({ taskId: "requested-task", askId: "replacement-ask" })
		const onError = vi.fn()
		render(<ChatView controller={controller} taskId="requested-task" initialPrompt="Continue" onError={onError} />)
		await vi.advanceTimersByTimeAsync(100)
		controller.task = replacement
		await vi.advanceTimersByTimeAsync(100)
		expect(original.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(replacement.handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(onError).toHaveBeenCalledOnce()
	})
})
