import { Logger } from "@/shared/services/Logger"

/**
 * Callbacks that the reconnect handler uses to interact with McpHub.
 * Injecting these allow the handler to be tested in isolation.
 */
export interface ReconnectCallbacks {
	/** Returns the current connection object, or undefined if it no longer exists */
	findConnection: () => { server: { status: string; disabled?: boolean; uid?: string; oauthAuthStatus?: string } } | undefined
	/** Atomically reconcile teardown + reconnect against concurrent user changes. */
	reconnect?: () => Promise<void>
	/** Tears down the existing connection */
	deleteConnection: () => Promise<void>
	/** Establishes a new connection */
	connectToServer: () => Promise<void>
	/** Pushes updated server state to the webview */
	notifyWebviewOfServerChanges: () => Promise<void>
	/** Appends an error message to the connection's server object */
	appendErrorMessage: (connection: { server: { status: string } }, message: string) => void
	/** Awaitable delay — injected so tests can substitute a zero-delay or fake timer */
	delay: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * Configuration for the reconnection strategy.
 */
export interface ReconnectConfig {
	/** Maximum number of consecutive reconnect attempts before giving up */
	maxAttempts: number
	/** Returns the delay in milliseconds for a given attempt (0-based). */
	getDelayMs: (attempt: number) => number
}

/** Default configuration: up to 6 attempts with exponential backoff starting at 2 s. */
export const DEFAULT_RECONNECT_CONFIG: ReconnectConfig = {
	maxAttempts: 6,
	getDelayMs: (attempt: number) => 2000 * 2 ** attempt,
}

/**
 * Manages reconnection logic for a single StreamableHTTP MCP transport.
 *
 * Each instance tracks its own attempt counter. When the transport's `onerror`
 * fires, call {@link handleError}. The handler will:
 *
 * 1. Skip if the connection is disabled or already reconnecting.
 * 2. Wait with exponential backoff.
 * 3. Tear down and re-establish the connection.
 * 4. Reset the counter on success.
 * 5. After exhausting retries, mark the server as disconnected.
 */
export class StreamableHttpReconnectHandler {
	private attempts = 0
	private readonly cancellation = new AbortController()
	private readonly serverName: string
	private readonly config: ReconnectConfig
	private readonly callbacks: ReconnectCallbacks

	constructor(serverName: string, callbacks: ReconnectCallbacks, config: ReconnectConfig = DEFAULT_RECONNECT_CONFIG) {
		this.serverName = serverName
		this.callbacks = callbacks
		this.config = config
	}

	get name(): string {
		return this.serverName
	}

	get isCancelled(): boolean {
		return this.cancellation.signal.aborted
	}

	dispose(): void {
		this.cancellation.abort()
	}

	private async wait(ms: number): Promise<boolean> {
		try {
			await this.callbacks.delay(ms, this.cancellation.signal)
			return !this.cancellation.signal.aborted
		} catch (error) {
			if (this.cancellation.signal.aborted) return false
			throw error
		}
	}

	/** Number of consecutive reconnect attempts so far */
	get attemptCount(): number {
		return this.attempts
	}

	/** Reset the attempt counter (e.g. after a successful long-lived connection) */
	resetAttempts(): void {
		this.attempts = 0
	}

	/**
	 * Handle a transport error. Call this from `transport.onerror`.
	 */
	async handleError(error: unknown): Promise<void> {
		Logger.error(`Transport error for "${this.serverName}":`, error)

		const connection = this.callbacks.findConnection()
		if (!connection || this.cancellation.signal.aborted || connection.server.oauthAuthStatus === "unauthenticated") {
			return
		}

		// Don't retry if intentionally disabled or already mid-reconnect
		if (connection.server.disabled || connection.server.status === "connecting") {
			return
		}

		if (this.attempts >= this.config.maxAttempts) {
			// Max retries exhausted
			Logger.error(
				`StreamableHTTP max reconnect attempts (${this.config.maxAttempts}) ` +
					`exhausted for "${this.serverName}". Server marked as disconnected.`,
			)
			connection.server.status = "disconnected"
			this.callbacks.appendErrorMessage(connection, error instanceof Error ? error.message : `${error}`)
			await this.callbacks.notifyWebviewOfServerChanges()
			return
		}

		// First attempt: backoff, verify staleness, then delete + connect.
		// Subsequent attempts (on connectToServer failure) just backoff + connect.
		const initialDelay = this.config.getDelayMs(this.attempts)
		this.attempts++
		Logger.log(
			`StreamableHTTP transport error for "${this.serverName}", attempting reconnect ` +
				`${this.attempts}/${this.config.maxAttempts} in ${initialDelay / 1000}s...`,
		)

		connection.server.status = "connecting"
		await this.callbacks.notifyWebviewOfServerChanges()

		if (!(await this.wait(initialDelay))) return

		// Verify connection still exists and hasn't been replaced during the delay
		const currentConnection = this.callbacks.findConnection()
		if (
			!currentConnection ||
			currentConnection !== connection ||
			currentConnection.server.disabled ||
			currentConnection.server.oauthAuthStatus === "unauthenticated"
		) {
			return
		}

		// Tear down the old connection, then retry connectToServer in a loop.
		// We loop here instead of relying on the new transport's onerror because
		// connectToServer() may throw before a new transport/error-handler is
		// established, which would silently break the retry chain.
		if (!this.callbacks.reconnect) await this.callbacks.deleteConnection()

		while (this.attempts <= this.config.maxAttempts && !this.cancellation.signal.aborted) {
			try {
				if (this.callbacks.reconnect) await this.callbacks.reconnect()
				else await this.callbacks.connectToServer()
				if (
					this.cancellation.signal.aborted ||
					this.callbacks.findConnection()?.server.oauthAuthStatus === "unauthenticated"
				)
					return
				Logger.log(`StreamableHTTP reconnect succeeded for "${this.serverName}"`)
				this.attempts = 0
				return
			} catch (reconnectError) {
				Logger.error(`StreamableHTTP reconnect failed for "${this.serverName}":`, reconnectError)
				if (this.attempts < this.config.maxAttempts) {
					const retryDelay = this.config.getDelayMs(this.attempts)
					this.attempts++
					Logger.log(
						`StreamableHTTP retrying reconnect ${this.attempts}/${this.config.maxAttempts} ` +
							`for "${this.serverName}" in ${retryDelay / 1000}s...`,
					)
					if (!(await this.wait(retryDelay))) return
				} else {
					break
				}
			}
		}

		// All retry attempts exhausted during the connect loop.
		Logger.error(
			`StreamableHTTP max reconnect attempts (${this.config.maxAttempts}) ` +
				`exhausted for "${this.serverName}". Server marked as disconnected.`,
		)
		// The old connection was deleted; check if connectToServer left a partial one.
		const exhaustedConnection = this.callbacks.findConnection()
		if (exhaustedConnection) {
			exhaustedConnection.server.status = "disconnected"
			this.callbacks.appendErrorMessage(exhaustedConnection, error instanceof Error ? error.message : `${error}`)
		}
		await this.callbacks.notifyWebviewOfServerChanges()
	}
}
