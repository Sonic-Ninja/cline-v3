import assert from "node:assert/strict"
import { describe, it } from "mocha"
import sinon from "sinon"
import type { ClineStorageMessage } from "@/shared/messages/content"
import { AwsBedrockHandler } from "../bedrock"

const messages: ClineStorageMessage[] = [{ role: "user", content: [{ type: "text", text: "hello" }] }]
const modelIds = ["anthropic.fixture", "amazon.nova.fixture", "deepseek.fixture", "openai.fixture", "qwen.fixture"]

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((complete) => {
		resolve = complete
	})
	return { promise, resolve }
}

function untilAborted(signal: AbortSignal): Promise<never> {
	return new Promise((_resolve, reject) => {
		if (signal.aborted) reject(signal.reason)
		else signal.addEventListener("abort", () => reject(signal.reason), { once: true })
	})
}

function createHandler(modelId: string) {
	const handler = new AwsBedrockHandler({})
	sinon.stub(handler as any, "getModelId").resolves(modelId)
	return handler
}

describe("Bedrock request cancellation", () => {
	for (const modelId of modelIds) {
		it(`aborts the pending SDK request for ${modelId}`, async () => {
			const handler = createHandler(modelId)
			const sent = deferred<AbortSignal>()
			const send = sinon.stub().callsFake((_command, options: { abortSignal: AbortSignal }) => {
				sent.resolve(options.abortSignal)
				return untilAborted(options.abortSignal)
			})
			sinon.stub(handler as any, "getBedrockClient").resolves({ send })
			const next = handler.createMessage("system", messages).next()
			const signal = await sent.promise
			assert.equal(signal.aborted, false)
			handler.abort()
			await assert.rejects(next, { name: "AbortError" })
			assert.equal(signal.aborted, true)
			sinon.assert.calledOnce(send)
		})
	}

	it("does not send after cancellation while credentials/client setup is pending", async () => {
		const handler = createHandler("anthropic.fixture")
		const started = deferred<void>()
		const client = deferred<unknown>()
		const send = sinon.stub()
		sinon.stub(handler as any, "getBedrockClient").callsFake(() => {
			started.resolve()
			return client.promise
		})
		const next = handler.createMessage("system", messages).next()
		await started.promise
		handler.abort()
		client.resolve({ send })
		await assert.rejects(next, { name: "AbortError" })
		sinon.assert.notCalled(send)
	})

	for (const modelId of ["anthropic.fixture", "deepseek.fixture"]) {
		it(`aborts a stalled response body for ${modelId}`, async () => {
			const handler = createHandler(modelId)
			let signal!: AbortSignal
			const bodyStarted = deferred<void>()
			const send = sinon.stub().callsFake(async (_command, options: { abortSignal: AbortSignal }) => {
				signal = options.abortSignal
				const body = (async function* () {
					bodyStarted.resolve()
					await untilAborted(signal)
					yield {}
				})()
				return modelId.includes("deepseek") ? { body } : { stream: body }
			})
			sinon.stub(handler as any, "getBedrockClient").resolves({ send })
			const next = handler.createMessage("system", messages).next()
			await bodyStarted.promise
			handler.abort()
			await assert.rejects(next, { name: "AbortError" })
			sinon.assert.calledOnce(send)
		})
	}

	it("aborts transport when the consumer stops after a chunk", async () => {
		const handler = createHandler("anthropic.fixture")
		let signal!: AbortSignal
		let closed = false
		const send = sinon.stub().callsFake(async (_command, options: { abortSignal: AbortSignal }) => {
			signal = options.abortSignal
			return {
				stream: (async function* () {
					try {
						yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: "first" } } }
					} finally {
						closed = true
					}
				})(),
			}
		})
		sinon.stub(handler as any, "getBedrockClient").resolves({ send })
		const stream = handler.createMessage("system", messages)
		assert.equal((await stream.next()).done, false)
		await stream.return(undefined)
		assert.equal(signal.aborted, true)
		assert.equal(closed, true)
	})

	it("keeps the replacement request independent of old request cleanup", async () => {
		const handler = createHandler("anthropic.fixture")
		const firstSent = deferred<AbortSignal>()
		const secondSent = deferred<AbortSignal>()
		let calls = 0
		const send = sinon.stub().callsFake((_command, options: { abortSignal: AbortSignal }) => {
			;(++calls === 1 ? firstSent : secondSent).resolve(options.abortSignal)
			return untilAborted(options.abortSignal)
		})
		sinon.stub(handler as any, "getBedrockClient").resolves({ send })
		const first = handler.createMessage("first", messages).next()
		const firstRejection = assert.rejects(first, { name: "AbortError" })
		const oldSignal = await firstSent.promise
		const second = handler.createMessage("second", messages).next()
		const newSignal = await secondSent.promise
		await firstRejection
		assert.equal(oldSignal.aborted, true)
		assert.equal(newSignal.aborted, false)
		handler.abort()
		await assert.rejects(second, { name: "AbortError" })
		assert.equal(newSignal.aborted, true)
	})

	it("cancels retry backoff without sending another request", async () => {
		const clock = sinon.useFakeTimers()
		const onRetryAttempt = sinon.stub().resolves()
		const handler = new AwsBedrockHandler({ onRetryAttempt })
		sinon.stub(handler as any, "getModelId").resolves("anthropic.fixture")
		const send = sinon.stub().rejects(Object.assign(new Error("rate limited"), { status: 429 }))
		sinon.stub(handler as any, "getBedrockClient").resolves({ send })
		try {
			const next = handler.createMessage("system", messages).next()
			const rejection = assert.rejects(next, { name: "AbortError" })
			await clock.tickAsync(0)
			sinon.assert.calledOnce(onRetryAttempt)
			handler.abort()
			await clock.tickAsync(10_000)
			await rejection
			sinon.assert.calledOnce(send)
			assert.equal(clock.countTimers(), 0)
		} finally {
			clock.restore()
		}
	})
})
