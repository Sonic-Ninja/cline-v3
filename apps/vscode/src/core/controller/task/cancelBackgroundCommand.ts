import { Empty } from "@shared/proto/cline/common"
import { CancelBackgroundCommandRequest } from "@shared/proto/cline/task"
import { Controller } from ".."

/**
 * Cancels running commands of the current task.
 * @param controller The controller instance
 * @param request Names the command to stop by the timestamp of its chat message. Without one,
 * every command the task is waiting on and every background-exec command is cancelled.
 */
export async function cancelBackgroundCommand(controller: Controller, request: CancelBackgroundCommandRequest): Promise<Empty> {
	await controller.cancelBackgroundCommand(request.commandTs)
	return Empty.create()
}
