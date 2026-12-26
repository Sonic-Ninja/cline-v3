import type { ClineMessage } from "@shared/ExtensionMessage"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ButtonHTMLAttributes } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ChatState, MessageHandlers } from "../../types/chatTypes"
import { ActionButtons } from "./ActionButtons"

// Timestamps of the chat messages of the commands the extension reports as running
const extensionState = vi.hoisted(() => ({ runningCommandTs: [] as number[] | undefined }))

vi.mock("@/context/ExtensionStateContext", () => ({ useExtensionState: () => extensionState }))
vi.mock("@vscode/webview-ui-toolkit/react", () => ({
	VSCodeButton: ({ appearance: _appearance, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { appearance?: string }) => (
		<button {...props} />
	),
}))

const COMMAND_TS = 10
const EARLIER_COMMAND_TS = 5

const task: ClineMessage = { type: "say", say: "task", ts: 1, text: "do something" }
const commandAsk = (overrides: Partial<ClineMessage> = {}): ClineMessage => ({
	type: "ask",
	ask: "command",
	ts: COMMAND_TS,
	taskId: "task-a",
	askId: "ask-a",
	text: "sleep 60",
	...overrides,
})

function renderButtons(lastMessage: ClineMessage, handlers: Partial<MessageHandlers> = {}) {
	const executeButtonAction = handlers.executeButtonAction ?? vi.fn().mockResolvedValue(undefined)
	const messageHandlers = {
		executeButtonAction,
		stopCommand: vi.fn().mockResolvedValue(undefined),
		handleSendMessage: vi.fn(),
		handleTaskCloseButtonClick: vi.fn(),
		startNewTask: vi.fn(),
		...handlers,
	} as MessageHandlers
	const chatState = {
		inputValue: "",
		selectedImages: [],
		selectedFiles: [],
		setSendingDisabled: vi.fn(),
		setInputValue: vi.fn(),
		setSelectedImages: vi.fn(),
		setSelectedFiles: vi.fn(),
	} as unknown as ChatState
	const scrollBehavior = {
		scrollToBottomSmooth: vi.fn(),
		disableAutoScrollRef: { current: false },
		showScrollToBottom: false,
		virtuosoRef: { current: null },
	}
	render(
		<ActionButtons
			chatState={chatState}
			messageHandlers={messageHandlers}
			messages={[task, lastMessage]}
			mode="act"
			scrollBehavior={scrollBehavior}
			task={task}
		/>,
	)
	return { executeButtonAction }
}

beforeEach(() => {
	extensionState.runningCommandTs = []
})

describe("ActionButtons for command approvals", () => {
	it("offers Run Command and Reject for an approval that has not been answered", () => {
		renderButtons(commandAsk())
		expect(screen.getByRole("button", { name: "Run Command" })).toBeEnabled()
		expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled()
		expect(screen.queryByRole("button", { name: "Stop Command" })).toBeNull()
	})

	it("offers Stop Command once the approval's own command is running without output", () => {
		extensionState.runningCommandTs = [COMMAND_TS]
		const { executeButtonAction } = renderButtons(commandAsk())
		expect(screen.queryByRole("button", { name: "Run Command" })).toBeNull()
		fireEvent.click(screen.getByRole("button", { name: "Stop Command" }))
		expect(executeButtonAction).toHaveBeenCalledTimes(1)
		expect(vi.mocked(executeButtonAction).mock.calls[0][0]).toBe("stop_command")
	})

	it("keeps Run Command and Reject for a new approval while an earlier command still runs", () => {
		// The earlier command was left running ("Proceed While Running" or a timeout). Only that
		// command is reported as running, not the one that is now asking for approval.
		extensionState.runningCommandTs = [EARLIER_COMMAND_TS]
		const { executeButtonAction } = renderButtons(commandAsk())
		expect(screen.queryByRole("button", { name: "Stop Command" })).toBeNull()
		fireEvent.click(screen.getByRole("button", { name: "Run Command" }))
		expect(vi.mocked(executeButtonAction).mock.calls[0][0]).toBe("approve")
	})

	it("offers Stop Command for the displayed command when an earlier command is running too", () => {
		extensionState.runningCommandTs = [EARLIER_COMMAND_TS, COMMAND_TS]
		renderButtons(commandAsk())
		expect(screen.getByRole("button", { name: "Stop Command" })).toBeEnabled()
		expect(screen.queryByRole("button", { name: "Run Command" })).toBeNull()
	})

	it("does not offer Stop Command while the approval is still streaming", () => {
		extensionState.runningCommandTs = [COMMAND_TS]
		renderButtons(commandAsk({ partial: true }))
		expect(screen.queryByRole("button", { name: "Stop Command" })).toBeNull()
	})

	it("keeps Run Command and Reject when the extension reports no list of running commands", () => {
		extensionState.runningCommandTs = undefined
		renderButtons(commandAsk())
		expect(screen.getByRole("button", { name: "Run Command" })).toBeEnabled()
		expect(screen.queryByRole("button", { name: "Stop Command" })).toBeNull()
	})

	it("re-enables Stop Command after a failed stop so it can be retried", async () => {
		extensionState.runningCommandTs = [COMMAND_TS]
		const executeButtonAction = vi.fn().mockRejectedValue(new Error("stop failed"))
		renderButtons(commandAsk(), { executeButtonAction })

		fireEvent.click(screen.getByRole("button", { name: "Stop Command" }))
		await waitFor(() => expect(screen.getByRole("button", { name: "Stop Command" })).toBeEnabled())

		fireEvent.click(screen.getByRole("button", { name: "Stop Command" }))
		await waitFor(() => expect(executeButtonAction).toHaveBeenCalledTimes(2))
	})

	it("disables Stop Command while a stop is in flight", () => {
		extensionState.runningCommandTs = [COMMAND_TS]
		const executeButtonAction = vi.fn().mockReturnValue(new Promise<void>(() => {}))
		renderButtons(commandAsk(), { executeButtonAction })

		const stop = screen.getByRole("button", { name: "Stop Command" })
		fireEvent.click(stop)
		expect(stop).toBeDisabled()
		fireEvent.click(stop)
		expect(executeButtonAction).toHaveBeenCalledTimes(1)
	})
})
