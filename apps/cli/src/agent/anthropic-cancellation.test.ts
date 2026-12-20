import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("@/services/EnvUtils", () => ({ buildExternalBasicHeaders: () => ({}) }))
vi.mock("@/shared/net", () => ({ fetch: vi.fn() }))
vi.mock("@/shared/services/Logger", () => ({ Logger: { error: vi.fn() } }))

import { AnthropicHandler } from "@/core/api/providers/anthropic"

type RequestOptions = { signal?: AbortSignal; headers?: Record<string, string> }
const abortError = () => Object.assign(new Error("Request aborted"), { name: "AbortError" })

function pendingUntilAbort(signal?: AbortSignal): Promise<never> {
	return new Promise((_, reject) => {
		if (signal?.aborted) reject(abortError())
		else signal?.addEventListener("abort", () => reject(abortError()), { once: true })
	})
}

function createHandler(apiModelId: string, cached: boolean) {
	const handler = new AnthropicHandler({ apiKey: "fixture-only", apiModelId })
	const model = handler.getModel()
	vi.spyOn(handler, "getModel").mockReturnValue({ ...model, info: { ...model.info, supportsPromptCache: cached } })
	const create = vi.fn<(_body: unknown, options?: RequestOptions) => Promise<AsyncIterable<unknown>>>(
		(_body, options) => pendingUntilAbort(options?.signal),
	)
	const betaMessages = { create }
	vi.spyOn(handler as unknown as { ensureClient: () => unknown }, "ensureClient").mockReturnValue({
		messages: { create },
		beta: { messages: betaMessages },
	})
	return { handler, create, betaMessages }
}

describe("shared Anthropic provider cancellation", () => {
	afterEach(() => {
		vi.restoreAllMocks()
		vi.useRealTimers()
	})

	it.each([
		["claude-opus-4-6", true],
		["claude-opus-4-6", false],
		["claude-opus-4-6:1m", true],
		["claude-opus-4-6:fast", true],
		["claude-opus-4-6:1m:fast", false],
	] as const)("aborts pending first headers for %s (cache %s) without starting another request", async (model, cached) => {
		const { handler, create, betaMessages } = createHandler(model, cached)
		const stream = handler.createMessage("System", [{ role: "user", content: "Hello" }])
		const pending = stream.next()
		await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
		const options = create.mock.calls[0][1]
		expect(options?.signal).toBeInstanceOf(AbortSignal)
		const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" })
		handler.abort()
		await rejected
		expect(options?.signal?.aborted).toBe(true)
		expect(create).toHaveBeenCalledOnce()
		if (model.endsWith(":fast")) expect(create.mock.contexts[0]).toBe(betaMessages)
		if (model.endsWith(":1m")) expect(options?.headers?.["anthropic-beta"]).toContain("context-1m")
	})

	it("aborts a pending stream read after text and releases the underlying iterator", async () => {
		const { handler, create } = createHandler("claude-opus-4-6", true)
		let closed = 0
		create.mockImplementation(async (_body, options) => (async function* () {
			try {
				yield { type: "content_block_delta", delta: { type: "text_delta", text: "Partial" } }
				await pendingUntilAbort(options?.signal)
			} finally {
				closed += 1
			}
		})())
		const stream = handler.createMessage("System", [{ role: "user", content: "Hello" }])
		await expect(stream.next()).resolves.toMatchObject({ value: { type: "text", text: "Partial" } })
		const pending = stream.next()
		const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" })
		handler.abort()
		await rejected
		expect(closed).toBe(1)
		expect(create).toHaveBeenCalledOnce()
	})

	it("starts a fresh request after cancellation without reusing the aborted signal", async () => {
		const { handler, create } = createHandler("claude-opus-4-6:fast", true)
		const first = handler.createMessage("System", [{ role: "user", content: "Hello" }])
		const pending = first.next()
		const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" })
		handler.abort()
		await rejected
		const oldSignal = create.mock.calls[0][1]?.signal
		create.mockImplementationOnce(async (_body, options) => {
			expect(options?.signal).not.toBe(oldSignal)
			expect(options?.signal?.aborted).toBe(false)
			return (async function* () {
				yield { type: "content_block_delta", delta: { type: "text_delta", text: "Fresh" } }
			})()
		})
		const chunks = []
		for await (const chunk of handler.createMessage("System", [{ role: "user", content: "Again" }])) chunks.push(chunk)
		expect(chunks).toEqual([{ type: "text", text: "Fresh" }])
		expect(create).toHaveBeenCalledTimes(2)
		expect(create.mock.calls[1][1]?.signal?.aborted).toBe(true)
	})

	it("closes an older iterator without clearing the newer request's abort controller", async () => {
		const { handler, create } = createHandler("claude-opus-4-6", false)
		let closed = 0
		create.mockResolvedValueOnce((async function* () {
			try {
				yield { type: "content_block_delta", delta: { type: "text_delta", text: "Old" } }
			} finally {
				closed += 1
			}
		})())
		const first = handler.createMessage("System", [{ role: "user", content: "Hello" }])
		await first.next()
		const second = handler.createMessage("System", [{ role: "user", content: "Again" }])
		const pending = second.next()
		await first.return(undefined)
		expect(closed).toBe(1)
		expect(create.mock.calls[0][1]?.signal?.aborted).toBe(true)
		expect(create.mock.calls[1][1]?.signal?.aborted).toBe(false)
		const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" })
		handler.abort()
		await rejected
	})

	it("cancels rate-limit backoff without retrying the cancelled request or retaining a timer", async () => {
		vi.useFakeTimers()
		const { handler, create } = createHandler("claude-opus-4-6", true)
		create.mockRejectedValueOnce(Object.assign(new Error("Rate limited"), { status: 429 }))
		const stream = handler.createMessage("System", [{ role: "user", content: "Hello" }])
		const pending = stream.next()
		await vi.advanceTimersByTimeAsync(0)
		expect(create).toHaveBeenCalledOnce()
		expect(vi.getTimerCount()).toBe(1)
		const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" })
		handler.abort()
		await rejected
		expect(vi.getTimerCount()).toBe(0)
		await vi.advanceTimersByTimeAsync(10_000)
		expect(create).toHaveBeenCalledOnce()
	})
})
