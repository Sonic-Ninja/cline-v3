import { strict as assert } from "node:assert"
import type { ApiStream, ApiStreamChunk } from "@core/api/transform/stream"
import { afterEach, beforeEach, describe, it } from "mocha"
import sinon from "sinon"
import {
	DEFAULT_STREAM_IDLE_TIMEOUT_MS,
	getStreamIdleTimeoutMs,
	StreamCancelledError,
	StreamChunkCoordinator,
	StreamIdleTimeoutError,
	withStreamIdleTimeout,
} from "../StreamChunkCoordinator"

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (error: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

function controlledStream() {
	const read = deferred<IteratorResult<ApiStreamChunk>>()
	const cleanup = deferred<IteratorResult<ApiStreamChunk>>()
	const stream = {
		next: sinon.stub().returns(read.promise),
		return: sinon.stub().returns(cleanup.promise),
		[Symbol.asyncIterator]() {
			return this
		},
	} as unknown as ApiStream
	return { stream, read, cleanup }
}

describe("StreamChunkCoordinator lifecycle", () => {
	let clock: sinon.SinonFakeTimers
	beforeEach(() => {
		clock = sinon.useFakeTimers()
	})
	afterEach(() => sinon.restore())

	it("settles stop, a waiting consumer, and completion even when next and return never settle", async () => {
		const { stream } = controlledStream()
		const coordinator = new StreamChunkCoordinator(stream, { onUsageChunk: sinon.spy() })
		let stopped = false
		let consumed = false
		let completed = false
		void coordinator.nextChunk().then((chunk) => {
			assert.equal(chunk, undefined)
			consumed = true
		})
		void coordinator.waitForCompletion().then(() => {
			completed = true
		})
		void coordinator.stop().then(() => {
			stopped = true
		})
		await clock.tickAsync(1)
		assert.deepEqual({ stopped, consumed, completed }, { stopped: true, consumed: true, completed: true })
		assert.equal(clock.countTimers(), 0)
	})

	it("discards usage that arrives after cancellation", async () => {
		const { stream, read, cleanup } = controlledStream()
		const onUsageChunk = sinon.spy()
		const coordinator = new StreamChunkCoordinator(stream, { onUsageChunk })
		const stopping = coordinator.stop()
		read.resolve({ done: false, value: { type: "usage", inputTokens: 1, outputTokens: 2 } })
		cleanup.resolve({ done: true, value: undefined })
		await stopping
		assert.equal(onUsageChunk.callCount, 0)
	})

	it("discards already queued text and invokes stop cleanup only once", async () => {
		const { stream, read } = controlledStream()
		const onStop = sinon.spy()
		const coordinator = new StreamChunkCoordinator(stream, { onUsageChunk: sinon.spy(), onStop })
		;(stream.next as sinon.SinonStub).onSecondCall().returns(new Promise(() => {}))
		read.resolve({ done: false, value: { type: "text", text: "queued" } })
		await clock.tickAsync(0)
		await coordinator.stop()
		await coordinator.stop()
		assert.equal(await coordinator.nextChunk(), undefined)
		assert.equal(onStop.callCount, 1)
		assert.equal((stream.return as sinon.SinonStub).callCount, 1)
	})

	it("preserves a provider failure while disposing a pending consumer", async () => {
		const { stream, read } = controlledStream()
		const coordinator = new StreamChunkCoordinator(stream, { onUsageChunk: sinon.spy() })
		const failure = new Error("provider failed")
		const rejection = assert.rejects(coordinator.nextChunk(), (error) => error === failure)
		read.reject(failure)
		await rejection
		await assert.rejects(coordinator.waitForCompletion(), (error) => error === failure)
		await coordinator.stop()
		assert.equal(clock.countTimers(), 0)
	})
})

describe("provider stream idle deadline", () => {
	let clock: sinon.SinonFakeTimers
	beforeEach(() => {
		clock = sinon.useFakeTimers()
	})
	afterEach(() => sinon.restore())

	function guardedStream() {
		const controlled = controlledStream()
		const controller = new AbortController()
		const onAbort = sinon.spy()
		const guarded = withStreamIdleTimeout(controlled.stream, { signal: controller.signal, onAbort, idleTimeoutMs: 100 })
		return { ...controlled, controller, onAbort, guarded }
	}

	it("times out before the first chunk without waiting for iterator cleanup", async () => {
		const { guarded, stream, onAbort } = guardedStream()
		let settled = false
		const rejected = assert.rejects(guarded.next(), (error) => {
			assert.ok(error instanceof StreamIdleTimeoutError)
			assert.match(error.message, /Resume manually/)
			settled = true
			return true
		})
		await clock.tickAsync(99)
		assert.equal(settled, false)
		await clock.tickAsync(1)
		await rejected
		assert.equal(onAbort.callCount, 1)
		assert.equal((stream.return as sinon.SinonStub).callCount, 1)
		assert.equal(clock.countTimers(), 0)
	})

	it("resets the deadline on text, reasoning, and usage progress and bounds a later stall", async () => {
		const { guarded, stream, onAbort } = guardedStream()
		const next = stream.next as sinon.SinonStub
		const chunks: ApiStreamChunk[] = [
			{ type: "text", text: "Started" },
			{ type: "reasoning", reasoning: "Thinking" },
			{ type: "usage", inputTokens: 1, outputTokens: 2 },
			{ type: "tool_calls", tool_call: { function: { name: "read_file" } } },
		]
		for (const [index, chunk] of chunks.entries()) {
			const read = deferred<IteratorResult<ApiStreamChunk>>()
			next.onCall(index).returns(read.promise)
			const result = guarded.next()
			await clock.tickAsync(90)
			read.resolve({ done: false, value: chunk })
			assert.deepEqual(await result, { done: false, value: chunk })
			assert.equal(onAbort.callCount, 0)
			assert.equal(clock.countTimers(), 0)
		}
		const rejected = assert.rejects(guarded.next(), StreamIdleTimeoutError)
		await clock.tickAsync(99)
		assert.equal(onAbort.callCount, 0)
		await clock.tickAsync(1)
		await rejected
		assert.equal(onAbort.callCount, 1)
		assert.equal(clock.countTimers(), 0)
	})

	it("does not time consumer waits or leave a watchdog after normal completion", async () => {
		const controller = new AbortController()
		const onAbort = sinon.spy()
		const guarded = withStreamIdleTimeout(
			(async function* () {
				yield { type: "text", text: "Done" } as const
			})(),
			{ signal: controller.signal, onAbort, idleTimeoutMs: 100 },
		)
		assert.equal((await guarded.next()).value?.type, "text")
		await clock.tickAsync(60_000)
		assert.equal(clock.countTimers(), 0)
		assert.equal((await guarded.next()).done, true)
		controller.abort()
		await clock.tickAsync(60_000)
		assert.equal(onAbort.callCount, 0)
		assert.equal(clock.countTimers(), 0)
	})

	it("preserves provider errors and removes its timer and abort listener", async () => {
		const { guarded, read, controller, onAbort } = guardedStream()
		const failure = new Error("transport disconnected")
		const rejection = assert.rejects(guarded.next(), (error) => error === failure)
		read.reject(failure)
		await rejection
		controller.abort()
		assert.equal(onAbort.callCount, 1)
		assert.equal(clock.countTimers(), 0)
	})

	it("cancels a pending read immediately and observes late read and cleanup rejections", async () => {
		const { guarded, read, cleanup, controller, onAbort } = guardedStream()
		const unhandled = sinon.spy()
		process.on("unhandledRejection", unhandled)
		try {
			const rejected = assert.rejects(guarded.next(), StreamCancelledError)
			await clock.tickAsync(10)
			controller.abort()
			await rejected
			read.reject(new Error("late read rejection"))
			cleanup.reject(new Error("late cleanup rejection"))
			await clock.tickAsync(1000)
			assert.equal(onAbort.callCount, 1)
			assert.equal(unhandled.callCount, 0)
			assert.equal(clock.countTimers(), 0)
		} finally {
			process.removeListener("unhandledRejection", unhandled)
		}
	})

	it("does not start a cancelled provider and closes it at most once", async () => {
		const { guarded, stream, controller, onAbort } = guardedStream()
		controller.abort()
		await assert.rejects(guarded.next(), StreamCancelledError)
		assert.equal((stream.next as sinon.SinonStub).callCount, 0)
		assert.equal((stream.return as sinon.SinonStub).callCount, 1)
		assert.equal(onAbort.callCount, 1)
		assert.equal(clock.countTimers(), 0)
	})

	it("cannot deliver late usage or text after a stalled request has been abandoned", async () => {
		for (const chunk of [
			{ type: "usage", inputTokens: 10, outputTokens: 20 },
			{ type: "text", text: "late text" },
		] satisfies ApiStreamChunk[]) {
			const { guarded, read, controller, onAbort } = guardedStream()
			const onUsageChunk = sinon.spy()
			const coordinator = new StreamChunkCoordinator(guarded, { onUsageChunk, onStop: () => controller.abort() })
			const rejection = assert.rejects(coordinator.nextChunk(), StreamIdleTimeoutError)
			await clock.tickAsync(100)
			await rejection
			await coordinator.stop()
			read.resolve({ done: false, value: chunk })
			await clock.tickAsync(0)
			assert.equal(onUsageChunk.callCount, 0)
			assert.equal(onAbort.callCount, 1)
			assert.equal(clock.countTimers(), 0)
		}
	})

	it("uses a conservative default and validates environment override boundaries", () => {
		assert.equal(DEFAULT_STREAM_IDLE_TIMEOUT_MS, 600_000)
		for (const value of ["", "0", "-1", "999", "86400001", "Infinity", "NaN", "1500.5", "bad"]) {
			assert.equal(getStreamIdleTimeoutMs(value), DEFAULT_STREAM_IDLE_TIMEOUT_MS, value)
		}
		assert.equal(getStreamIdleTimeoutMs("1000"), 1000)
		assert.equal(getStreamIdleTimeoutMs("86400000"), 86_400_000)
	})
})
