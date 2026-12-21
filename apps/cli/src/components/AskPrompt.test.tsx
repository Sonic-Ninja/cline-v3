import type { ClineMessage } from "@shared/ExtensionMessage"
import { cleanup, render } from "ink-testing-library"
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AskPrompt } from "./AskPrompt"

const state = vi.hoisted(() => ({
	message: undefined as ClineMessage | undefined,
	task: {
		taskId: "task-a",
		handleWebviewAskResponse: vi.fn(),
		getPendingAskIdentity: vi.fn(),
	},
	togglePlanActMode: vi.fn(),
}))

vi.mock("../context/TaskContext", () => ({
	useTaskController: () => ({
		task: state.task,
		togglePlanActMode: state.togglePlanActMode,
	}),
}))
vi.mock("../hooks/useStateSubscriber", () => ({
	useLastCompletedAskMessage: () => state.message,
}))

describe("AskPrompt correlated responses", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		state.task.taskId = "task-a"
		state.task.handleWebviewAskResponse.mockResolvedValue(true)
		state.message = {
			ts: 1,
			type: "ask",
			ask: "tool",
			taskId: "task-a",
			askId: "ask-a",
			text: "Review this tool",
		}
	})
	afterEach(cleanup)

	it("sends the identity of the displayed approval and reports accepted responses", async () => {
		const onRespond = vi.fn()
		const { stdin } = render(<AskPrompt onRespond={onRespond} />)
		stdin.write("y")
		await vi.waitFor(() =>
			expect(state.task.handleWebviewAskResponse).toHaveBeenCalledExactlyOnceWith(
				"yesButtonClicked",
				undefined,
				undefined,
				undefined,
				{ taskId: "task-a", askId: "ask-a" },
			),
		)
		expect(onRespond).toHaveBeenCalledExactlyOnceWith("yesButtonClicked")
	})

	it.each(["missing identity", "different task"])("ignores an approval with %s", async (scenario) => {
		if (scenario === "missing identity") state.message!.askId = undefined
		else state.task.taskId = "task-b"
		const { stdin, rerender } = render(<AskPrompt />)
		stdin.write("y")
		rerender(<AskPrompt />)
		await new Promise((resolve) => setImmediate(resolve))
		expect(state.task.handleWebviewAskResponse).not.toHaveBeenCalled()
	})

	it("does not report a stale response as accepted or retry against a newer ask", async () => {
		state.task.handleWebviewAskResponse.mockResolvedValue(false)
		const onRespond = vi.fn()
		const { stdin } = render(<AskPrompt onRespond={onRespond} />)
		stdin.write("y")
		await vi.waitFor(() => expect(state.task.handleWebviewAskResponse).toHaveBeenCalledOnce())
		expect(onRespond).not.toHaveBeenCalled()
		stdin.write("n")
		await vi.waitFor(() => expect(state.task.handleWebviewAskResponse).toHaveBeenCalledTimes(2))
		expect(state.task.handleWebviewAskResponse).toHaveBeenLastCalledWith("noButtonClicked", undefined, undefined, undefined, {
			taskId: "task-a",
			askId: "ask-a",
		})
	})
})
