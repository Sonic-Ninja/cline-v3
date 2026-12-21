import { Empty } from "@shared/proto/cline/common"
import { AskResponseRequest } from "@shared/proto/cline/task"
import { Logger } from "@/shared/services/Logger"
import { ClineAskResponse } from "../../../shared/WebviewMessage"
import { Controller } from ".."

/**
 * Handles a response from the webview for a previous ask operation
 *
 * @param controller The controller instance
 * @param request The request containing response type, optional text and optional images
 * @returns Empty response
 */
export async function askResponse(controller: Controller, request: AskResponseRequest): Promise<Empty> {
	try {
		if (!controller.task) {
			throw new Error("No active task to receive this response. Open the current task and try again.")
		}

		// Map the string responseType to the ClineAskResponse enum
		let responseType: ClineAskResponse
		switch (request.responseType) {
			case "yesButtonClicked":
				responseType = "yesButtonClicked"
				break
			case "noButtonClicked":
				responseType = "noButtonClicked"
				break
			case "messageResponse":
				responseType = "messageResponse"
				break
			default:
				throw new Error("Unknown approval response type.")
		}

		// Call the task's handler for webview responses
		const accepted = await controller.task.handleWebviewAskResponse(
			responseType,
			request.text,
			request.images,
			request.files,
			{
				taskId: request.taskId,
				askId: request.askId,
			},
		)
		if (!accepted) {
			throw new Error(
				"This prompt is no longer awaiting that response, or its approval identity is missing. Review the current prompt and try again.",
			)
		}

		return Empty.create()
	} catch (error) {
		Logger.error("Error in askResponse handler:", error)
		throw error
	}
}
