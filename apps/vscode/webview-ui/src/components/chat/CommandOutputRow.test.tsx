import type { ClineMessage } from "@shared/ExtensionMessage"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { CommandOutputRow } from "./CommandOutputRow"

vi.mock("@/services/grpc-client", () => ({ FileServiceClient: { openFile: vi.fn() } }))
vi.mock("../common/CodeBlock", () => ({ default: ({ source }: { source: string }) => <pre>{source}</pre> }))

/**
 * The row's Stop button must follow the row's own command: shown only while the extension
 * reports that command as running, whatever other commands are doing.
 */

const commandMessage = (text = "sleep 60"): ClineMessage => ({ type: "ask", ask: "command", ts: 10, text })

function renderRow(props: Partial<React.ComponentProps<typeof CommandOutputRow>> = {}) {
	const onCancelCommand = vi.fn()
	render(
		<CommandOutputRow
			isOutputFullyExpanded={false}
			message={commandMessage()}
			onCancelCommand={onCancelCommand}
			setIsOutputFullyExpanded={vi.fn()}
			{...props}
		/>,
	)
	return { onCancelCommand }
}

const stopButton = () => screen.queryByRole("button", { name: "stop" })
const cancelButton = () => screen.queryByRole("button", { name: "cancel" })

describe("CommandOutputRow stop button", () => {
	it("is not shown while the command is awaiting approval", () => {
		renderRow({ isCommandPending: true, isCommandRunning: false })
		expect(stopButton()).toBeNull()
		expect(cancelButton()).toBeNull()
	})

	it("is not shown for a pending command while a different command is running", () => {
		// Another command was left running, so this row's own command is not reported as running
		renderRow({ isCommandPending: true, isCommandRunning: false })
		expect(stopButton()).toBeNull()
	})

	it("is shown once the row's command is running, before it has produced output", () => {
		const { onCancelCommand } = renderRow({ isCommandPending: true, isCommandRunning: true })
		const stop = stopButton()
		expect(stop).not.toBeNull()
		fireEvent.click(stop!)
		expect(onCancelCommand).toHaveBeenCalledTimes(1)
	})

	it("is shown while the row's command is running with output", () => {
		renderRow({
			message: commandMessage("npm run dev\nOutput:\nserver started"),
			isCommandExecuting: true,
			isCommandRunning: true,
		})
		expect(stopButton()).not.toBeNull()
	})

	it("is shown for a running command that has no output and is no longer the last row", () => {
		// Neither "executing" (no output) nor "pending" (not last), but still running
		renderRow({ isCommandExecuting: false, isCommandPending: false, isCommandRunning: true })
		expect(stopButton()).not.toBeNull()
	})

	it("is not shown for a row with output whose command is no longer running", () => {
		renderRow({
			message: commandMessage("npm run dev\nOutput:\nserver started"),
			isCommandExecuting: true,
			isCommandRunning: false,
		})
		expect(stopButton()).toBeNull()
	})

	it("is labelled cancel in background exec mode", () => {
		renderRow({ isCommandExecuting: true, isCommandRunning: true, isBackgroundExec: true })
		expect(cancelButton()).not.toBeNull()
		expect(stopButton()).toBeNull()
	})

	it("is not shown when the row has no stop handler", () => {
		renderRow({ isCommandRunning: true, onCancelCommand: undefined })
		expect(stopButton()).toBeNull()
	})
})
