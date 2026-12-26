import type { ClineMessage } from "@shared/ExtensionMessage"
import { EmptyRequest } from "@shared/proto/cline/common"
import { CancelBackgroundCommandRequest, NewTaskRequest } from "@shared/proto/cline/task"
import { useCallback, useEffect, useRef, useState } from "react"
import { useExtensionState } from "@/context/ExtensionStateContext"
import { SlashServiceClient, TaskServiceClient } from "@/services/grpc-client"
import {
	type AskResponsePayload,
	type AskResponseSender,
	captureAskIdentity,
	sendAskResponse,
} from "@/utils/askResponse"
import type { ButtonActionType } from "../shared/buttonConfig"
import type { ChatState, MessageHandlers } from "../types/chatTypes"

/**
 * Custom hook for managing message handlers
 * Handles sending messages, button clicks, and task management
 */
export function useMessageHandlers(messages: ClineMessage[], chatState: ChatState): MessageHandlers {
	const { backgroundCommandRunning } = useExtensionState()
	const {
		setInputValue,
		activeQuote,
		setActiveQuote,
		setSelectedImages,
		setSelectedFiles,
		setSendingDisabled,
		setEnableButtons,
		clineAsk,
		lastMessage,
	} = chatState
	const cancelInFlightRef = useRef(false)
	const [responseError, setResponseError] = useState<string>()
	const identity = captureAskIdentity(lastMessage)
	useEffect(() => setResponseError(undefined), [identity?.taskId, identity?.askId])
	const sendResponse = useCallback(
		async (payload: AskResponsePayload, send?: AskResponseSender) => {
			try {
				await sendAskResponse(identity, payload, send)
				setResponseError(undefined)
			} catch (error) {
				setResponseError((error as Error).message)
				throw error
			}
		},
		[identity?.taskId, identity?.askId],
	)

	// Stop one running command, named by the timestamp of its chat message. The task is not
	// cancelled: the agent gets a "cancelled by the user" tool result and the conversation continues.
	const stopCommand = useCallback(async (commandTs: number) => {
		try {
			await TaskServiceClient.cancelBackgroundCommand(CancelBackgroundCommandRequest.create({ commandTs }))
			// A stop that succeeds clears the error left by an earlier failed attempt
			setResponseError(undefined)
		} catch (error) {
			console.error("Failed to stop command:", error)
			setResponseError((error as Error).message)
			// Rethrow so the caller can re-enable its buttons and the user can retry
			throw error
		}
	}, [])

	// Handle sending a message
	const handleSendMessage = useCallback(
		async (text: string, images: string[], files: string[]) => {
			try {
				let messageToSend = text.trim()
				const hasContent = messageToSend || images.length > 0 || files.length > 0

				// Prepend the active quote if it exists
				if (activeQuote && hasContent) {
					const prefix = "[context] \n> "
					const formattedQuote = activeQuote
					const suffix = "\n[/context] \n\n"
					messageToSend = `${prefix} ${formattedQuote} ${suffix} ${messageToSend}`
				}

				if (hasContent) {
					console.log("[ChatView] handleSendMessage - Sending message:", messageToSend)
					let messageSent = false

					if (messages.length === 0) {
						await TaskServiceClient.newTask(
							NewTaskRequest.create({
								text: messageToSend,
								images,
								files,
							}),
						)
						messageSent = true
					} else if (clineAsk) {
						// For resume_task and resume_completed_task, use yesButtonClicked to match Resume button behavior
						// This ensures Enter key and Resume button work identically
						if (clineAsk === "resume_task" || clineAsk === "resume_completed_task") {
							await sendResponse({
								responseType: "yesButtonClicked",
								text: messageToSend,
								images,
								files,
							})
							messageSent = true
						} else {
							// All other ask types use messageResponse
							switch (clineAsk) {
								case "followup":
								case "plan_mode_respond":
								case "tool":
								case "browser_action_launch":
								case "command":
								case "command_output":
								case "use_mcp_server":
								case "use_subagents":
								case "completion_result":
								case "mistake_limit_reached":
								case "api_req_failed":
								case "new_task":
								case "condense":
								case "report_bug":
									await sendResponse({
										responseType: "messageResponse",
										text: messageToSend,
										images,
										files,
									})
									messageSent = true
									break
							}
						}
					} else if (messages.length > 0) {
						// Keep the draft when there is no complete displayed request to answer.
						await sendResponse({ responseType: "messageResponse", text: messageToSend, images, files })
					}

					// Only clear input and disable UI if message was actually sent
					if (messageSent) {
						setInputValue("")
						setActiveQuote(null)
						setSendingDisabled(true)
						setSelectedImages([])
						setSelectedFiles([])
						setEnableButtons(false)

						// Reset auto-scroll
						if ("disableAutoScrollRef" in chatState) {
							;(chatState as any).disableAutoScrollRef.current = false
						}
					}
				}
			} catch (error) {
				setResponseError((error as Error).message)
			}
		},
		[
			messages.length,
			sendResponse,
			clineAsk,
			activeQuote,
			setInputValue,
			setActiveQuote,
			setSendingDisabled,
			setSelectedImages,
			setSelectedFiles,
			setEnableButtons,
			chatState,
		],
	)

	// Start a new task
	const startNewTask = useCallback(async () => {
		setActiveQuote(null)
		await TaskServiceClient.clearTask(EmptyRequest.create({}))
	}, [setActiveQuote])

	// Clear input state helper
	const clearInputState = useCallback(() => {
		setInputValue("")
		setActiveQuote(null)
		setSelectedImages([])
		setSelectedFiles([])
	}, [setInputValue, setActiveQuote, setSelectedImages, setSelectedFiles])

	// Execute button action based on type
	const executeButtonAction = useCallback(
		async (actionType: ButtonActionType, text?: string, images?: string[], files?: string[]) => {
			const trimmedInput = text?.trim()
			const hasContent = trimmedInput || (images && images.length > 0) || (files && files.length > 0)

			switch (actionType) {
				case "retry":
					// For API retry (api_req_failed), always send simple approval without content
					await sendResponse({
						responseType: "yesButtonClicked",
					})
					clearInputState()
					break
				case "approve":
					if (hasContent) {
						await sendResponse({
							responseType: "yesButtonClicked",
							text: trimmedInput,
							images: images,
							files: files,
						})
					} else {
						await sendResponse({
							responseType: "yesButtonClicked",
						})
					}
					clearInputState()
					break

				case "reject":
					if (hasContent) {
						await sendResponse({
							responseType: "noButtonClicked",
							text: trimmedInput,
							images: images,
							files: files,
						})
					} else {
						await sendResponse({
							responseType: "noButtonClicked",
						})
					}
					clearInputState()
					break

				case "proceed":
					if (hasContent) {
						await sendResponse({
							responseType: "yesButtonClicked",
							text: trimmedInput,
							images: images,
							files: files,
						})
					} else {
						await sendResponse({
							responseType: "yesButtonClicked",
						})
					}
					clearInputState()
					break

				case "new_task":
					if (clineAsk === "new_task") {
						await TaskServiceClient.newTask(
							NewTaskRequest.create({
								text: lastMessage?.text,
								images: [],
								files: [],
							}),
						)
					} else {
						await startNewTask()
					}
					break

				case "cancel": {
					if (cancelInFlightRef.current) {
						return
					}
					cancelInFlightRef.current = true
					setSendingDisabled(true)
					setEnableButtons(false)
					try {
						if (backgroundCommandRunning) {
							// No command is named, so every command the task is waiting on is cancelled
							await TaskServiceClient.cancelBackgroundCommand(CancelBackgroundCommandRequest.create({})).catch((err) =>
								console.error("Failed to cancel background command:", err),
							)
						}
						await TaskServiceClient.cancelTask(EmptyRequest.create({}))
					} finally {
						cancelInFlightRef.current = false
						// Clear any pending state that might interfere with resume
						setSendingDisabled(false)
						setEnableButtons(true)
					}
					break
				}

				case "stop_command": {
					// The footer offers this for the command message it is showing, so stop that
					// command only. Nothing is stopped if the last message is not a command.
					if (lastMessage && (lastMessage.ask === "command" || lastMessage.say === "command")) {
						await stopCommand(lastMessage.ts)
					}
					break
				}

				case "utility":
					switch (clineAsk) {
						case "condense":
							await sendResponse({ responseType: "yesButtonClicked" }, (request) =>
								SlashServiceClient.condense(request),
							)
							break
						case "report_bug":
							await sendResponse({ responseType: "yesButtonClicked" }, (request) =>
								SlashServiceClient.reportBug(request),
							)
							break
					}
					break
			}

			if ("disableAutoScrollRef" in chatState) {
				;(chatState as any).disableAutoScrollRef.current = false
			}
		},
		[
			clineAsk,
			sendResponse,
			lastMessage,
			messages,
			clearInputState,
			handleSendMessage,
			startNewTask,
			chatState,
			backgroundCommandRunning,
			stopCommand,
			setSendingDisabled,
			setEnableButtons,
		],
	)

	// Handle task close button click
	const handleTaskCloseButtonClick = useCallback(() => {
		startNewTask()
	}, [startNewTask])

	return {
		responseError,
		stopCommand,
		handleSendMessage,
		executeButtonAction,
		handleTaskCloseButtonClick,
		startNewTask,
	}
}
