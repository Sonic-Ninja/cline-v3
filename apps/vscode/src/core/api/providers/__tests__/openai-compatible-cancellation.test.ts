import { strict as assert } from "node:assert"
import { openRouterDefaultModelInfo } from "@shared/api"
import axios from "axios"
import { afterEach, beforeEach, describe, it } from "mocha"
import sinon from "sinon"
import { OpenAiHandler } from "../openai"
import { OpenRouterHandler } from "../openrouter"

function rejectsOnAbort(signal: AbortSignal): Promise<never> {
	return new Promise((_resolve, reject) => {
		if (signal.aborted) {
			reject(signal.reason)
		} else {
			signal.addEventListener("abort", () => reject(signal.reason), { once: true })
		}
	})
}

for (const provider of ["OpenAI compatible", "OpenRouter"] as const) {
	describe(`${provider} transport cancellation`, () => {
		let clock: sinon.SinonFakeTimers
		let handler: OpenAiHandler | OpenRouterHandler
		let create: sinon.SinonStub
		beforeEach(() => {
			clock = sinon.useFakeTimers()
			handler =
				provider === "OpenAI compatible"
					? new OpenAiHandler({ openAiApiKey: "test-key", openAiModelId: "test-model" })
					: new OpenRouterHandler({ openRouterApiKey: "test-key" })
			create = sinon.stub()
			sinon.stub(handler as unknown as { ensureClient: () => unknown }, "ensureClient").returns({
				chat: { completions: { create } },
			})
			sinon.stub(handler, "getModel").returns({ id: "openai/gpt-4o-mini", info: openRouterDefaultModelInfo })
		})
		afterEach(() => sinon.restore())

		it("aborts the HTTP request before the first chunk", async () => {
			create.callsFake((_body, options) => rejectsOnAbort(options.signal))
			const stream = handler.createMessage("system", [{ role: "user", content: "hi" }])
			const rejected = assert.rejects(stream.next(), /aborted/)
			await clock.tickAsync(0)
			const signal = create.firstCall.args[1].signal as AbortSignal
			assert.equal(signal.aborted, false)
			handler.abort()
			await rejected
			assert.equal(signal.aborted, true)
			assert.equal(create.callCount, 1)
			assert.equal(clock.countTimers(), 0)
		})

		it("aborts a response body stalled after an initial text chunk", async () => {
			create.callsFake(async (_body, { signal }) =>
				(async function* () {
					yield { choices: [{ delta: { content: "Started" } }] }
					await rejectsOnAbort(signal)
				})(),
			)
			const stream = handler.createMessage("system", [])
			assert.deepEqual((await stream.next()).value, { type: "text", text: "Started" })
			const rejected = assert.rejects(stream.next(), /aborted/)
			await clock.tickAsync(0)
			handler.abort()
			await rejected
			assert.equal(create.firstCall.args[1].signal.aborted, true)
			assert.equal(create.callCount, 1)
		})

		it("cancels rate-limit backoff without retrying or leaving its timer alive", async () => {
			create.rejects(Object.assign(new Error("rate limited"), { status: 429 }))
			const rejected = assert.rejects(handler.createMessage("system", []).next(), /aborted/)
			await clock.tickAsync(0)
			assert.equal(clock.countTimers(), 1)
			handler.abort()
			await rejected
			assert.equal(clock.countTimers(), 0)
			await clock.tickAsync(30_000)
			assert.equal(create.callCount, 1)
		})

		it("keeps a resumed request independent of the cancelled request's signal", async () => {
			create.callsFake((_body, { signal }) => rejectsOnAbort(signal))
			const firstRejected = assert.rejects(handler.createMessage("system", []).next(), /aborted/)
			await clock.tickAsync(0)
			const firstSignal = create.firstCall.args[1].signal as AbortSignal
			const secondRejected = assert.rejects(handler.createMessage("system", []).next(), /aborted/)
			await clock.tickAsync(0)
			await firstRejected
			const secondSignal = create.secondCall.args[1].signal as AbortSignal
			assert.notEqual(firstSignal, secondSignal)
			assert.equal(firstSignal.aborted, true)
			assert.equal(secondSignal.aborted, false)
			handler.abort()
			await secondRejected
			assert.equal(secondSignal.aborted, true)
			assert.equal(clock.countTimers(), 0)
		})

		if (provider === "OpenRouter") {
			it("cancels usage lookup and its retry path with the same request signal", async () => {
				create.resolves(
					(async function* () {
						yield { id: "generation-test", choices: [{ delta: { content: "Started" } }] }
					})(),
				)
				const lookup = sinon
					.stub(axios, "get")
					.callsFake((_url, options) => rejectsOnAbort(options!.signal as AbortSignal))
				const stream = handler.createMessage("system", [])
				await stream.next()
				const finishing = stream.next()
				await clock.tickAsync(500)
				assert.equal(lookup.callCount, 1)
				assert.equal(lookup.firstCall.args[1]?.signal, create.firstCall.args[1].signal)
				handler.abort()
				assert.equal((await finishing).done, true)
				await clock.tickAsync(30_000)
				assert.equal(lookup.callCount, 1)
				assert.equal(clock.countTimers(), 0)
			})
		}
	})
}
