import type { ClineMessage } from "@shared/ExtensionMessage"
import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { SlashServiceClient, TaskServiceClient } from "@/services/grpc-client"
import { useChatState } from "./useChatState"
import { useMessageHandlers } from "./useMessageHandlers"

vi.mock("@/context/ExtensionStateContext", () => ({ useExtensionState: () => ({ backgroundCommandRunning: false }) }))
vi.mock("@/services/grpc-client", () => ({
	TaskServiceClient: {
		askResponse: vi.fn(),
		newTask: vi.fn(),
		clearTask: vi.fn(),
		cancelTask: vi.fn(),
		cancelBackgroundCommand: vi.fn(),
	},
	SlashServiceClient: { condense: vi.fn(), reportBug: vi.fn() },
}))
const prompt = (ask: ClineMessage["ask"] = "tool", overrides: Partial<ClineMessage> = {}): ClineMessage => ({
	type: "ask",
	ask,
	ts: 10,
	taskId: "task-a",
	askId: "ask-a",
	...overrides,
})
const useHandlers = (message: ClineMessage) => {
	const state = useChatState([message])
	return { handlers: useMessageHandlers([message], state), state }
}
beforeEach(() => {
	vi.clearAllMocks()
	vi.mocked(TaskServiceClient.askResponse).mockResolvedValue({})
	vi.mocked(TaskServiceClient.cancelTask).mockResolvedValue({})
	vi.mocked(TaskServiceClient.cancelBackgroundCommand).mockResolvedValue({})
	vi.mocked(SlashServiceClient.condense).mockResolvedValue({})
	vi.mocked(SlashServiceClient.reportBug).mockResolvedValue({})
})

describe("webview ask response producers", () => {
	it.each(["approve", "reject", "retry", "proceed"] as const)("binds %s to the displayed prompt", async (action) => {
		const { result } = renderHook(() => useHandlers(prompt()))
		await act(async () => {
			await result.current.handlers.executeButtonAction(action, "feedback", ["image"], ["file"])
		})
		expect(TaskServiceClient.askResponse).toHaveBeenCalledWith(
			expect.objectContaining({
				taskId: "task-a",
				askId: "ask-a",
				responseType: action === "reject" ? "noButtonClicked" : "yesButtonClicked",
			}),
		)
	})

	it.each([
		"followup",
		"plan_mode_respond",
		"command_output",
		"resume_task",
		"resume_completed_task",
	] as const)("binds %s text responses", async (ask) => {
		const { result } = renderHook(() => useHandlers(prompt(ask)))
		await act(async () => {
			await result.current.handlers.handleSendMessage("draft", [], [])
		})
		expect(TaskServiceClient.askResponse).toHaveBeenCalledWith(
			expect.objectContaining({
				taskId: "task-a",
				askId: "ask-a",
				text: "draft",
				responseType: ask.startsWith("resume") ? "yesButtonClicked" : "messageResponse",
			}),
		)
	})

	it("does not rebind a delayed callback after switching tasks or asks", async () => {
		const { result, rerender } = renderHook(({ message }) => useHandlers(message), { initialProps: { message: prompt() } })
		const oldClick = result.current.handlers.executeButtonAction
		rerender({ message: prompt("tool", { taskId: "task-b", askId: "ask-b" }) })
		vi.mocked(TaskServiceClient.askResponse).mockRejectedValueOnce(new Error("Stale ask"))
		await act(async () => {
			await expect(oldClick("approve")).rejects.toThrow(/Review the current request/)
		})
		expect(TaskServiceClient.askResponse).toHaveBeenCalledTimes(1)
		expect(TaskServiceClient.askResponse).toHaveBeenCalledWith(expect.objectContaining({ taskId: "task-a", askId: "ask-a" }))
	})

	it.each([
		prompt("tool", { askId: undefined }),
		prompt(undefined, { type: "say", say: "api_req_started" }),
		prompt("tool", { partial: true }),
	])("retains a draft when no valid ask is available (%j)", async (message) => {
		const { result } = renderHook(() => useHandlers(message))
		act(() => result.current.state.setInputValue("keep this draft"))
		await act(async () => {
			await result.current.handlers.handleSendMessage("keep this draft", [], [])
		})
		expect(TaskServiceClient.askResponse).not.toHaveBeenCalled()
		expect(result.current.state.inputValue).toBe("keep this draft")
		expect(result.current.handlers.responseError).toMatch(/no longer available/)
	})

	it("preserves text and attachments when the backend rejects a formerly valid ask", async () => {
		const { result } = renderHook(() => useHandlers(prompt()))
		act(() => {
			result.current.state.setInputValue("keep feedback")
			result.current.state.setSelectedImages(["image"])
			result.current.state.setSelectedFiles(["file"])
		})
		vi.mocked(TaskServiceClient.askResponse).mockRejectedValueOnce(new Error("Stale ask"))
		await act(async () => { await result.current.handlers.handleSendMessage("keep feedback", ["image"], ["file"]) })
		expect(result.current.state.inputValue).toBe("keep feedback")
		expect(result.current.state.selectedImages).toEqual(["image"])
		expect(result.current.state.selectedFiles).toEqual(["file"])
		expect(result.current.handlers.responseError).toMatch(/Review the current request/)
	})

	it("stops only the running command, without cancelling the task or answering the ask", async () => {
		const { result } = renderHook(() => useHandlers(prompt("command")))
		await act(async () => {
			await result.current.handlers.executeButtonAction("stop_command")
		})
		expect(TaskServiceClient.cancelBackgroundCommand).toHaveBeenCalledTimes(1)
		expect(TaskServiceClient.cancelTask).not.toHaveBeenCalled()
		expect(TaskServiceClient.askResponse).not.toHaveBeenCalled()
		expect(result.current.handlers.responseError).toBeUndefined()
	})

	it("reports an error when stopping the command fails, without cancelling the task", async () => {
		vi.mocked(TaskServiceClient.cancelBackgroundCommand).mockRejectedValueOnce(new Error("stop failed"))
		const { result } = renderHook(() => useHandlers(prompt("command")))
		await act(async () => {
			await result.current.handlers.executeButtonAction("stop_command")
		})
		expect(TaskServiceClient.cancelTask).not.toHaveBeenCalled()
		expect(result.current.handlers.responseError).toBe("stop failed")
	})

	it("cancels the whole task for the cancel action", async () => {
		const { result } = renderHook(() => useHandlers(prompt("command")))
		await act(async () => {
			await result.current.handlers.executeButtonAction("cancel")
		})
		expect(TaskServiceClient.cancelTask).toHaveBeenCalledTimes(1)
	})

	it.each(["condense", "report_bug"] as const)("binds %s utility RPC without feedback text", async (ask) => {
		const { result } = renderHook(() => useHandlers(prompt(ask)))
		await act(async () => {
			await result.current.handlers.executeButtonAction("utility")
		})
		const send = ask === "condense" ? SlashServiceClient.condense : SlashServiceClient.reportBug
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ taskId: "task-a", askId: "ask-a", responseType: "yesButtonClicked", text: "" }),
		)
	})
})
