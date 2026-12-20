import { strict as assert } from "node:assert"
import { afterEach, describe, it } from "mocha"
import sinon from "sinon"
import type { StorageContext } from "@/shared/storage/storage-context"
import { StateManager } from "../StateManager"

function deferred() {
	let resolve!: () => void
	const promise = new Promise<void>((done) => {
		resolve = done
	})
	return { promise, resolve }
}

function createManager(): StateManager {
	return Reflect.construct(StateManager, [{} as StorageContext]) as StateManager
}

describe("StateManager lifecycle", () => {
	afterEach(() => sinon.restore())

	it("awaits both persistent watchers before disposal completes", async () => {
		const manager = createManager()
		const historyClosed = deferred()
		const configsClosed = deferred()
		const closeHistory = sinon.stub().returns(historyClosed.promise)
		const closeConfigs = sinon.stub().returns(configsClosed.promise)
		Object.assign(manager, {
			isInitialized: true,
			taskHistoryWatcher: { close: closeHistory },
			agentConfigLoader: { dispose: closeConfigs },
		})
		let disposed = false
		const shutdown = manager.dispose().then(() => {
			disposed = true
		})

		assert.equal(closeHistory.callCount, 1)
		assert.equal(disposed, false)
		historyClosed.resolve()
		await historyClosed.promise
		assert.equal(closeConfigs.callCount, 1)
		assert.equal(disposed, false)
		configsClosed.resolve()
		await shutdown
		assert.equal(disposed, true)
		assert.throws(() => manager.getApiConfiguration(), /must be initialized/i)
		await manager.dispose()
		assert.equal(closeHistory.callCount, 1)
		assert.equal(closeConfigs.callCount, 1)
	})

	it("closes the old watcher before reinitializing storage", async () => {
		const manager = createManager()
		const closed = deferred()
		Object.assign(manager, { taskHistoryWatcher: { close: () => closed.promise } })
		const initialize = sinon.stub(StateManager, "initialize").resolves(manager)

		const reinitialize = manager.reInitialize()
		assert.equal(initialize.callCount, 0)
		closed.resolve()
		await reinitialize
		assert.equal(initialize.callCount, 1)
	})
})
