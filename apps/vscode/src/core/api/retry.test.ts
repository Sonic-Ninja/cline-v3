import { strict as assert } from "node:assert"
import { getEventListeners } from "node:events"
import { describe, it } from "mocha"
import "should"
import sinon from "sinon"
import { withRetry } from "./retry"

describe("Retry Decorator", () => {
	afterEach(() => {
		sinon.restore()
	})

	describe("withRetry", () => {
		it("should not retry on success", async () => {
			let callCount = 0
			class TestClass {
				@withRetry()
				async *successMethod() {
					callCount++
					yield "success"
				}
			}

			const test = new TestClass()
			const result = []
			for await (const value of test.successMethod()) {
				result.push(value)
			}

			callCount.should.equal(1)
			result.should.deepEqual(["success"])
		})

		it("should retry on rate limit (429) error", async () => {
			let callCount = 0
			class TestClass {
				@withRetry({ maxRetries: 2, baseDelay: 10, maxDelay: 100 })
				async *failMethod() {
					callCount++
					if (callCount === 1) {
						const error: any = new Error("Rate limit exceeded")
						error.status = 429
						throw error
					}
					yield "success after retry"
				}
			}

			const test = new TestClass()
			const result = []
			for await (const value of test.failMethod()) {
				result.push(value)
			}

			callCount.should.equal(2)
			result.should.deepEqual(["success after retry"])
		})

		it("should not retry on non-rate-limit errors", async () => {
			let callCount = 0
			class TestClass {
				@withRetry()
				async *failMethod() {
					callCount++
					throw new Error("Regular error")
				}
			}

			const test = new TestClass()
			try {
				for await (const _ of test.failMethod()) {
					// Should not reach here
				}
				throw new Error("Should have thrown")
			} catch (error: any) {
				error.message.should.equal("Regular error")
				callCount.should.equal(1)
			}
		})

		it("should respect retry-after header with delta seconds", async () => {
			let callCount = 0
			const setTimeoutSpy = sinon.spy(global, "setTimeout")
			const baseDelay = 1000

			class TestClass {
				@withRetry({ maxRetries: 2, baseDelay }) // Use large baseDelay to ensure header takes precedence
				async *failMethod() {
					callCount++
					if (callCount === 1) {
						const error: any = new Error("Rate limit exceeded")
						error.status = 429
						error.headers = { "retry-after": "0.01" } // 10ms delay
						throw error
					}
					yield "success after retry"
				}
			}

			const test = new TestClass()
			const result = []
			for await (const value of test.failMethod()) {
				result.push(value)
			}

			callCount.should.equal(2)
			setTimeoutSpy.calledOnce.should.be.true
			const [_, delay] = setTimeoutSpy.getCall(0).args
			delay?.should.equal(0)

			result.should.deepEqual(["success after retry"])
		})

		it("should respect retry-after header with Unix timestamp", async () => {
			const setTimeoutSpy = sinon.spy(global, "setTimeout")
			let callCount = 0
			const fixedDate = new Date("2010-01-01T00:00:00.000Z")
			const retryTimestamp = Math.floor(fixedDate.getTime() / 1000) + 0.01 // 10ms in the future
			const baseDelay = 1000

			class TestClass {
				@withRetry({ maxRetries: 2, baseDelay }) // Use large baseDelay to ensure header takes precedence
				async *failMethod() {
					callCount++
					if (callCount === 1) {
						const error: any = new Error("Rate limit exceeded")
						error.status = 429
						error.headers = { "retry-after": retryTimestamp.toString() }
						throw error
					}
					yield "success after retry"
				}
			}

			const test = new TestClass()
			const result = []
			for await (const value of test.failMethod()) {
				result.push(value)
			}

			callCount.should.equal(2)

			setTimeoutSpy.calledOnce.should.be.true
			const [_, delay] = setTimeoutSpy.getCall(0).args
			delay?.should.equal(fixedDate.getTime())

			result.should.deepEqual(["success after retry"])
		})

		it("should use exponential backoff when no retry-after header", async () => {
			const setTimeoutSpy = sinon.spy(global, "setTimeout")
			let callCount = 0
			const baseDelay = 10

			class TestClass {
				@withRetry({ maxRetries: 2, baseDelay, maxDelay: 100 })
				async *failMethod() {
					callCount++
					if (callCount === 1) {
						const error: any = new Error("Rate limit exceeded")
						error.status = 429
						throw error
					}
					yield "success after retry"
				}
			}

			const test = new TestClass()
			const result = []
			for await (const value of test.failMethod()) {
				result.push(value)
			}

			callCount.should.equal(2)
			setTimeoutSpy.calledOnce.should.be.true
			const [_, delay] = setTimeoutSpy.getCall(0).args
			delay?.should.equal(baseDelay)

			result.should.deepEqual(["success after retry"])
		})

		it("should respect maxDelay", async () => {
			const setTimeoutSpy = sinon.spy(global, "setTimeout")
			let callCount = 0
			const baseDelay = 50
			const maxDelay = 10

			class TestClass {
				@withRetry({ maxRetries: 3, baseDelay, maxDelay })
				async *failMethod() {
					callCount++
					if (callCount < 3) {
						const error: any = new Error("Rate limit exceeded")
						error.status = 429
						throw error
					}
					yield "success after retries"
				}
			}

			const test = new TestClass()
			const result = []
			for await (const value of test.failMethod()) {
				result.push(value)
			}

			callCount.should.equal(3)
			setTimeoutSpy.calledOnce.should.be.true
			const [_, delay] = setTimeoutSpy.getCall(0).args
			delay?.should.equal(maxDelay)

			result.should.deepEqual(["success after retries"])
		})

		it("should throw after maxRetries attempts", async () => {
			let callCount = 0
			class TestClass {
				@withRetry({ maxRetries: 2, baseDelay: 10 })
				async *failMethod() {
					callCount++
					const error: any = new Error("Rate limit exceeded")
					error.status = 429
					throw error
				}
			}

			const test = new TestClass()
			try {
				for await (const _ of test.failMethod()) {
					// Should not reach here
				}
				throw new Error("Should have thrown")
			} catch (error: any) {
				error.message.should.equal("Rate limit exceeded")
				callCount.should.equal(2) // Initial attempt + 1 retry
			}
		})
	})
})

describe("cancellable provider retries", () => {
	afterEach(() => sinon.restore())

	it("cancels backoff and keeps the original request signal if the handler changes", async () => {
		const clock = sinon.useFakeTimers()
		const original = new AbortController()
		class Provider {
			controller = original
			attempts = 0
			@withRetry({ getAbortSignal: (provider: Provider) => provider.controller.signal })
			async *request() {
				this.attempts++
				throw Object.assign(new Error("rate limited"), { status: 429 })
			}
		}
		const provider = new Provider()
		const rejected = assert.rejects(provider.request().next(), /aborted/)
		await clock.tickAsync(0)
		assert.equal(clock.countTimers(), 1)
		assert.equal(getEventListeners(original.signal, "abort").length, 1)
		provider.controller = new AbortController()
		original.abort()
		await rejected
		await clock.tickAsync(30_000)
		assert.equal(provider.attempts, 1)
		assert.equal(provider.controller.signal.aborted, false)
		assert.equal(clock.countTimers(), 0)
		assert.equal(getEventListeners(original.signal, "abort").length, 0)
	})

	it("does not start an already cancelled request", async () => {
		const controller = new AbortController()
		let attempts = 0
		class Provider {
			@withRetry({ getAbortSignal: () => controller.signal })
			async *request() {
				attempts++
				yield "unexpected"
			}
		}
		controller.abort()
		await assert.rejects(new Provider().request().next(), /aborted/)
		assert.equal(attempts, 0)
	})

	it("removes the abort listener after a successful retry", async () => {
		const clock = sinon.useFakeTimers()
		const controller = new AbortController()
		class Provider {
			attempts = 0
			@withRetry({ getAbortSignal: () => controller.signal })
			async *request() {
				if (++this.attempts === 1) {
					throw Object.assign(new Error("rate limited"), { status: 429 })
				}
				yield "success"
			}
		}
		const provider = new Provider()
		const result = provider.request().next()
		await clock.tickAsync(1000)
		assert.deepEqual(await result, { done: false, value: "success" })
		assert.equal(provider.attempts, 2)
		assert.equal(clock.countTimers(), 0)
		assert.equal(getEventListeners(controller.signal, "abort").length, 0)
	})
})
