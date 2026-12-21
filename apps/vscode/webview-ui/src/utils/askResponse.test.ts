import type { ClineMessage } from "@shared/ExtensionMessage"
import { AskResponseRequest } from "@shared/proto/cline/task"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TaskServiceClient } from "@/services/grpc-client"
import { captureAskIdentity, sendAskResponse } from "./askResponse"

vi.mock("@/services/grpc-client", () => ({ TaskServiceClient: { askResponse: vi.fn() } }))
const prompt = (overrides: Partial<ClineMessage> = {}): ClineMessage => ({
	type: "ask",
	ask: "tool",
	ts: 10,
	taskId: "task-a",
	askId: "ask-a",
	...overrides,
})

beforeEach(() => vi.mocked(TaskServiceClient.askResponse).mockReset().mockResolvedValue({}))

describe("displayed ask response identity", () => {
	it.each([
		undefined,
		prompt({ type: "say" }),
		prompt({ partial: true }),
		prompt({ taskId: undefined }),
		prompt({ askId: undefined }),
	])("does not submit an unidentifiable or unfinished prompt (%j)", async (message) => {
		await expect(sendAskResponse(captureAskIdentity(message), { responseType: "yesButtonClicked" })).rejects.toThrow(
			/no longer available/,
		)
		expect(TaskServiceClient.askResponse).not.toHaveBeenCalled()
	})

	it("retains the original prompt when its source changes and snapshots attached files", async () => {
		const message = prompt()
		const identity = captureAskIdentity(message)
		message.taskId = "task-b"
		message.askId = "ask-b"
		const files = ["original-file"]
		const sending = sendAskResponse(identity, { responseType: "messageResponse", files })
		files[0] = "replacement-file"
		await sending
		const request = vi.mocked(TaskServiceClient.askResponse).mock.calls[0][0]
		expect(request).toMatchObject({ taskId: "task-a", askId: "ask-a", files: ["original-file"] })
		expect(AskResponseRequest.decode(AskResponseRequest.encode(request).finish())).toMatchObject({
			taskId: "task-a",
			askId: "ask-a",
		})
	})

	it("does not retry a rejected response against another prompt", async () => {
		vi.mocked(TaskServiceClient.askResponse).mockRejectedValueOnce(new Error("Stale ask"))
		await expect(sendAskResponse(captureAskIdentity(prompt()), { responseType: "yesButtonClicked" })).rejects.toThrow(
			/Review the current request/,
		)
		expect(TaskServiceClient.askResponse).toHaveBeenCalledTimes(1)
	})
})
