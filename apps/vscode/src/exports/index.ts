import { Controller } from "@core/controller"
import { sendChatButtonClickedEvent } from "@core/controller/ui/subscribeToChatButtonClicked"
import { Logger } from "@/shared/services/Logger"
import { ClineAPI } from "./cline"

export function createClineAPI(sidebarController: Controller): ClineAPI {
	const api: ClineAPI = {
		startNewTask: async (task?: string, images?: string[]) => {
			await sidebarController.clearTask()
			await sidebarController.postStateToWebview()

			await sendChatButtonClickedEvent()
			await sidebarController.initTask(task, images)
		},

		getPendingAskIdentity: () => sidebarController.task?.getPendingAskIdentity(),

		sendMessage: async (message, images, identity) => {
			const task = sidebarController.task
			if (task) {
				if (!identity?.taskId || !identity.askId) {
					throw new Error("A captured task and ask identity is required to respond")
				}
				const accepted = await task.handleWebviewAskResponse(
					"messageResponse",
					message || "",
					images || [],
					undefined,
					identity,
				)
				if (!accepted) {
					throw new Error("The question is no longer pending; review the current prompt before responding")
				}
			} else {
				Logger.error("No active task to send message to")
			}
		},

		pressPrimaryButton: async (identity) => {
			const task = sidebarController.task
			if (task) {
				if (!identity?.taskId || !identity.askId) {
					throw new Error("A captured task and ask identity is required to respond")
				}
				const accepted = await task.handleWebviewAskResponse("yesButtonClicked", "", [], undefined, identity)
				if (!accepted) {
					throw new Error("The question is no longer pending; review the current prompt before responding")
				}
			} else {
				Logger.error("No active task to press button for")
			}
		},

		pressSecondaryButton: async (identity) => {
			const task = sidebarController.task
			if (task) {
				if (!identity?.taskId || !identity.askId) {
					throw new Error("A captured task and ask identity is required to respond")
				}
				const accepted = await task.handleWebviewAskResponse("noButtonClicked", "", [], undefined, identity)
				if (!accepted) {
					throw new Error("The question is no longer pending; review the current prompt before responding")
				}
			} else {
				Logger.error("No active task to press button for")
			}
		},
	}

	return api
}
