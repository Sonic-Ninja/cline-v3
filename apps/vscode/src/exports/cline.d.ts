/** Identity of one pending question. Capture before asynchronous work and echo it when responding. */
export interface AskResponseIdentity {
	taskId: string
	askId: string
}

export interface ClineAPI {
	/**
	 * Starts a new task with an optional initial message and images.
	 * @param task Optional initial task message.
	 * @param images Optional array of image data URIs (e.g., "data:image/webp;base64,...").
	 */
	startNewTask(task?: string, images?: string[]): Promise<void>

	/** Returns the current pending question's identity, or undefined if no response is pending. */
	getPendingAskIdentity(): AskResponseIdentity | undefined

	/**
	 * Sends a message to the current task.
	 * @param message Optional message to send.
	 * @param identity Required previously captured identity. Missing or stale identities are rejected.
	 * @param images Optional array of image data URIs (e.g., "data:image/webp;base64,...").
	 */
	sendMessage(message?: string, images?: string[], identity?: AskResponseIdentity): Promise<void>

	/**
	 * Simulates pressing the primary button in the chat interface.
	 * @param identity Required previously captured identity. Missing or stale identities are rejected.
	 */
	pressPrimaryButton(identity?: AskResponseIdentity): Promise<void>

	/**
	 * Simulates pressing the secondary button in the chat interface.
	 * @param identity Required previously captured identity. Missing or stale identities are rejected.
	 */
	pressSecondaryButton(identity?: AskResponseIdentity): Promise<void>
}
