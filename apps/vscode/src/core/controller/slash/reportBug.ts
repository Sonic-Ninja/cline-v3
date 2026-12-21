import { Empty } from "@shared/proto/cline/common"
import { AskResponseRequest } from "@shared/proto/cline/task"
import { Controller } from ".."

/** Accepts only a response to the displayed report_bug ask. */
export async function reportBug(controller: Controller, request: AskResponseRequest): Promise<Empty> {
	const task = controller.task
	const identity = task?.getPendingAskIdentity("report_bug")
	if (!task || !identity || identity.taskId !== request.taskId || identity.askId !== request.askId) {
		throw new Error("The report_bug question is no longer pending; refresh before responding")
	}
	const accepted = await task.handleWebviewAskResponse("yesButtonClicked", undefined, undefined, undefined, {
		taskId: request.taskId,
		askId: request.askId,
	})
	if (!accepted) {
		throw new Error("The report_bug question is no longer pending; refresh before responding")
	}
	return Empty.create()
}
