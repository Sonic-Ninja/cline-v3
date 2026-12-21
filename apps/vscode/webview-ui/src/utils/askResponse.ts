import type { ClineMessage } from "@shared/ExtensionMessage"
import { AskResponseRequest } from "@shared/proto/cline/task"
import { TaskServiceClient } from "@/services/grpc-client"

export type AskIdentity = Readonly<{ taskId: string; askId: string }>
export type AskResponsePayload = Pick<AskResponseRequest, "responseType"> &
	Partial<Pick<AskResponseRequest, "text" | "images" | "files">>

export const ASK_RESPONSE_ERROR = "The response could not be sent. Review the current request and try again."

/** Capture the displayed prompt, never whichever prompt becomes current after async work. */
export function captureAskIdentity(message?: ClineMessage): AskIdentity | undefined {
	if (message?.type !== "ask" || message.partial || !message.taskId || !message.askId) return undefined
	return Object.freeze({ taskId: message.taskId, askId: message.askId })
}

export type AskResponseSender = (request: AskResponseRequest) => Promise<unknown>

export async function sendAskResponse(
	identity: AskIdentity | undefined,
	payload: AskResponsePayload,
	send: AskResponseSender = (request) => TaskServiceClient.askResponse(request),
): Promise<void> {
	if (!identity?.taskId || !identity.askId) {
		throw new Error("This request is no longer available. Review the current request before responding.")
	}
	const request = AskResponseRequest.create({
		...payload,
		taskId: identity.taskId,
		askId: identity.askId,
		images: payload.images?.slice(),
		files: payload.files?.slice(),
	})
	try {
		await send(request)
	} catch {
		throw new Error(ASK_RESPONSE_ERROR)
	}
}
