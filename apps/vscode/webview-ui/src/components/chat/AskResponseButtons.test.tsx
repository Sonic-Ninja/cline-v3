import type { ClineMessage } from "@shared/ExtensionMessage"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TaskServiceClient } from "@/services/grpc-client"
import { OptionsButtons } from "./OptionsButtons"

vi.mock("@/components/common/CodeBlock", () => ({ CODE_BLOCK_BG_COLOR: "black" }))
vi.mock("@vscode/webview-ui-toolkit/react", () => ({
	VSCodeButton: ({ appearance: _appearance, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { appearance?: string }) => (
		<button {...props} />
	),
}))
vi.mock("@/components/common/VSCodeButtonLink", () => ({
	default: (props: AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />,
}))
vi.mock("@/services/grpc-client", () => ({
	TaskServiceClient: { askResponse: vi.fn() },
}))
const prompt = (askId = "ask-a"): ClineMessage => ({ type: "ask", ask: "followup", ts: 10, taskId: "task-a", askId })
beforeEach(() => vi.mocked(TaskServiceClient.askResponse).mockReset().mockResolvedValue({}))

describe("row-specific response buttons", () => {
	it("sends the option row's identity and feedback", async () => {
		render(<OptionsButtons askMessage={prompt()} inputValue="details" isActive options={["Choice"]} />)
		fireEvent.click(screen.getByRole("button", { name: "Choice" }))
		await waitFor(() =>
			expect(TaskServiceClient.askResponse).toHaveBeenCalledWith(
				expect.objectContaining({
					taskId: "task-a",
					askId: "ask-a",
					responseType: "messageResponse",
					text: "Choice: details",
				}),
			),
		)
	})

	it("disables historical, missing-identity and partial option rows", () => {
		const { rerender } = render(<OptionsButtons askMessage={prompt()} isActive={false} options={["Choice"]} />)
		expect(screen.getByRole("button", { name: "Choice" })).toBeDisabled()
		rerender(<OptionsButtons isActive options={["Choice"]} />)
		expect(screen.getByRole("button", { name: "Choice" })).toBeDisabled()
		rerender(<OptionsButtons askMessage={{ ...prompt(), partial: true }} isActive options={["Choice"]} />)
		expect(screen.getByRole("button", { name: "Choice" })).toBeDisabled()
	})

	it("does not retarget an option request after the displayed ask changes", async () => {
		let reject!: (error: Error) => void
		vi.mocked(TaskServiceClient.askResponse).mockImplementationOnce(
			() =>
				new Promise((_, rejectRequest) => {
					reject = rejectRequest
				}),
		)
		const { rerender } = render(<OptionsButtons askMessage={prompt()} isActive options={["Choice"]} />)
		fireEvent.click(screen.getByRole("button", { name: "Choice" }))
		rerender(<OptionsButtons askMessage={prompt("ask-b")} isActive options={["Choice"]} />)
		await act(async () => {
			reject(new Error("stale request"))
		})
		expect(TaskServiceClient.askResponse).toHaveBeenCalledTimes(1)
		expect(TaskServiceClient.askResponse).toHaveBeenCalledWith(expect.objectContaining({ askId: "ask-a" }))
		expect(screen.getByRole("alert")).toHaveTextContent(/Review the current request/)
	})
})
