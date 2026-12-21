import { ApiStream, ApiStreamChunk, ApiStreamUsageChunk } from "@core/api/transform/stream"
import { Logger } from "@/shared/services/Logger"

/*
This coordinator splits stream handling into two paths:

1) usage chunks:
   - processed immediately via onUsageChunk
   - used to keep token/cost state current while the request is still active

2) non-usage chunks (text/reasoning/tool_calls):
   - queued and consumed by the normal Task flow
   - that flow may await tool execution or ask prompts, which can block for user input

Without this split, usage updates can be delayed behind awaited UI/tool work.
*/
export type NonUsageApiStreamChunk = Exclude<ApiStreamChunk, { type: "usage" }>

type StreamChunkCoordinatorOptions = {
	onUsageChunk: (chunk: ApiStreamUsageChunk) => void
	onStop?: () => void
}

// Reasoning models may be silent for minutes before their first visible token. This
// is an idle deadline, not a limit on total request duration. All chunk types count
// as progress. Keep this independent from Ollama's requestTimeoutMs setting.
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 10 * 60 * 1000
export const MIN_STREAM_IDLE_TIMEOUT_MS = 1000
export const MAX_STREAM_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000

export function getStreamIdleTimeoutMs(value = process.env.CLINE_STREAM_IDLE_TIMEOUT_MS): number {
	const configured = Number(value)
	return Number.isInteger(configured) && configured >= MIN_STREAM_IDLE_TIMEOUT_MS && configured <= MAX_STREAM_IDLE_TIMEOUT_MS
		? configured
		: DEFAULT_STREAM_IDLE_TIMEOUT_MS
}

export class StreamIdleTimeoutError extends Error {
	constructor(timeoutMs: number) {
		super(
			`The model stream made no progress for ${timeoutMs / 1000} seconds. The task was paused to preserve its history. Resume manually when the provider is available; completed tools will not be automatically replayed. For long-running reasoning models, increase CLINE_STREAM_IDLE_TIMEOUT_MS.`,
		)
		this.name = "StreamIdleTimeoutError"
	}
}

export class StreamCancelledError extends Error {
	constructor() {
		super("Model stream cancelled")
		this.name = "StreamCancelledError"
	}
}

// Async generators can queue return() behind a next() that never settles. Signal
// the provider separately and observe cleanup failures without awaiting cleanup.
function closeStreamIterator(iterator: AsyncIterator<ApiStreamChunk>): void {
	try {
		void Promise.resolve(iterator.return?.(undefined)).catch((error) => {
			Logger.debug(`[StreamChunkCoordinator] Failed to close stream iterator: ${error}`)
		})
	} catch (error) {
		Logger.debug(`[StreamChunkCoordinator] Failed to close stream iterator: ${error}`)
	}
}

function readStreamChunk(
	iterator: AsyncIterator<ApiStreamChunk>,
	signal: AbortSignal,
	idleTimeoutMs?: number,
): Promise<IteratorResult<ApiStreamChunk>> {
	return new Promise((resolve, reject) => {
		let settled = false
		let timer: ReturnType<typeof setTimeout> | undefined
		const settle = (complete: () => void) => {
			if (settled) {
				return
			}
			settled = true
			clearTimeout(timer)
			signal.removeEventListener("abort", onAbort)
			complete()
		}
		const onAbort = () => settle(() => reject(new StreamCancelledError()))
		signal.addEventListener("abort", onAbort, { once: true })
		if (signal.aborted) {
			onAbort()
			return
		}
		if (idleTimeoutMs !== undefined) {
			timer = setTimeout(() => settle(() => reject(new StreamIdleTimeoutError(idleTimeoutMs))), idleTimeoutMs)
		}
		// Both late success and rejection remain observed after a timeout/stop. There
		// is only one signal listener per read, removed as soon as that read settles.
		Promise.resolve()
			.then(() => {
				if (signal.aborted) {
					throw new StreamCancelledError()
				}
				return iterator.next()
			})
			.then(
				(result) => settle(() => resolve(result)),
				(error) => settle(() => reject(error)),
			)
	})
}

/**
 * Guard only provider reads: the Task generator also waits on retry approvals,
 * hooks and other user work, which must not consume the model's idle deadline.
 */
export async function* withStreamIdleTimeout(
	stream: ApiStream,
	options: { signal: AbortSignal; onAbort: () => void; idleTimeoutMs?: number },
): ApiStream {
	const iterator = stream[Symbol.asyncIterator]()
	const idleTimeoutMs = options.idleTimeoutMs ?? getStreamIdleTimeoutMs()
	let completed = false
	let closed = false
	const abortProvider = () => {
		if (closed || completed) {
			return
		}
		closed = true
		try {
			options.onAbort()
		} catch (error) {
			Logger.debug(`[StreamChunkCoordinator] Failed to abort provider: ${error}`)
		}
		closeStreamIterator(iterator)
	}
	options.signal.addEventListener("abort", abortProvider, { once: true })
	try {
		while (true) {
			const result = await readStreamChunk(iterator, options.signal, idleTimeoutMs)
			if (options.signal.aborted) {
				throw new StreamCancelledError()
			}
			if (result.done) {
				completed = true
				return
			}
			yield result.value
		}
	} finally {
		options.signal.removeEventListener("abort", abortProvider)
		if (!completed) {
			abortProvider()
		}
	}
}

export class StreamChunkCoordinator {
	private iterator: AsyncGenerator<ApiStreamChunk>
	private queue: NonUsageApiStreamChunk[] = []
	private readError: unknown
	private completed = false
	private stopRequested = false
	private waiterResolve: (() => void) | undefined
	private pumpPromise: Promise<void>
	private readonly stopController = new AbortController()

	constructor(
		stream: ApiStream,
		private readonly options: StreamChunkCoordinatorOptions,
	) {
		this.iterator = stream[Symbol.asyncIterator]()
		this.pumpPromise = this.startPump()
	}

	private notifyWaiter() {
		if (this.waiterResolve) {
			this.waiterResolve()
			this.waiterResolve = undefined
		}
	}

	private async waitForData() {
		if (this.queue.length > 0 || this.completed || this.readError) {
			return
		}
		await new Promise<void>((resolve) => {
			this.waiterResolve = resolve
		})
	}

	private startPump(): Promise<void> {
		return (async () => {
			try {
				while (!this.stopRequested) {
					const { value: chunk, done } = await readStreamChunk(this.iterator, this.stopController.signal)
					if (this.stopRequested || done || !chunk) {
						break
					}
					if (chunk.type === "usage") {
						this.options.onUsageChunk(chunk)
						continue
					}
					this.queue.push(chunk)
					this.notifyWaiter()
				}
			} catch (error) {
				if (!this.stopRequested) {
					this.readError = error
				}
			} finally {
				this.completed = true
				this.notifyWaiter()
			}
		})()
	}

	async nextChunk(): Promise<NonUsageApiStreamChunk | undefined> {
		while (true) {
			if (this.readError) {
				throw this.readError
			}
			const chunk = this.queue.shift()
			if (chunk) {
				return chunk
			}
			if (this.completed) {
				return undefined
			}
			await this.waitForData()
		}
	}

	async stop(): Promise<void> {
		if (!this.stopRequested) {
			this.stopRequested = true
			this.queue = []
			this.stopController.abort()
			this.notifyWaiter()
			try {
				this.options.onStop?.()
			} catch (error) {
				Logger.debug(`[StreamChunkCoordinator] Failed to stop provider: ${error}`)
			}
			closeStreamIterator(this.iterator)
		}
		await this.pumpPromise
	}

	async waitForCompletion(): Promise<void> {
		await this.pumpPromise
		if (this.readError) {
			throw this.readError
		}
	}
}
