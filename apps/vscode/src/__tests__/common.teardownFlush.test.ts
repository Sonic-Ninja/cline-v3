import { strict as assert } from "node:assert"
import { afterEach, describe, it } from "mocha"
import sinon from "sinon"
import { flushPendingStateSafely, TEARDOWN_FLUSH_TIMEOUT_MS } from "../common"
import { StateManager } from "../core/storage/StateManager"

/**
 * tearDown() flushes pending state before it disposes webviews and terminates hook processes.
 * These tests cover the helper it uses: the flush must never throw and must never wait forever,
 * otherwise the rest of teardown would not run.
 */

function stubStateManager(flushPendingState: () => Promise<void>) {
	return sinon.stub(StateManager, "get").returns({ flushPendingState } as unknown as StateManager)
}

describe("flushPendingStateSafely", () => {
	afterEach(() => sinon.restore())

	it("waits for a flush that completes in time", async () => {
		let flushed = false
		stubStateManager(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10))
			flushed = true
		})

		await flushPendingStateSafely(1000)

		assert.equal(flushed, true)
	})

	it("stops waiting when the flush never settles", async () => {
		const flushPendingState = sinon.stub().returns(new Promise<void>(() => {}))
		stubStateManager(flushPendingState)

		const start = Date.now()
		await flushPendingStateSafely(30)
		const elapsed = Date.now() - start

		sinon.assert.calledOnce(flushPendingState)
		assert.ok(elapsed >= 25, `returned before the timeout (${elapsed}ms)`)
		assert.ok(elapsed < 1000, `waited far longer than the timeout (${elapsed}ms)`)
	})

	it("does not throw when the flush fails", async () => {
		stubStateManager(async () => {
			throw new Error("disk unavailable")
		})

		await flushPendingStateSafely(1000)
	})

	it("does not throw when storage was never initialized", async () => {
		sinon.stub(StateManager, "get").throws(new Error("StateManager must be initialized"))

		await flushPendingStateSafely(1000)
	})

	it("does not leave its timer running after the flush completes", async () => {
		stubStateManager(async () => {})
		const clearTimeoutSpy = sinon.spy(global, "clearTimeout")

		await flushPendingStateSafely(60_000)

		sinon.assert.called(clearTimeoutSpy)
	})

	it("uses a bounded default timeout", () => {
		assert.ok(TEARDOWN_FLUSH_TIMEOUT_MS > 0)
		assert.ok(TEARDOWN_FLUSH_TIMEOUT_MS <= 5000)
	})
})
