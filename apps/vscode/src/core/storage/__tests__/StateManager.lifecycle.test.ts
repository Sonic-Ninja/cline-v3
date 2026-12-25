import { strict as assert } from "node:assert"
import { afterEach, describe, it } from "mocha"
import sinon from "sinon"
import type { StorageContext } from "@/shared/storage/storage-context"
import * as disk from "../disk"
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

// A manager that is ready to accept writes, with the task history file write stubbed out
function createInitializedManager() {
	const setBatch = sinon.spy()
	// A flush writes to all three stores, even when a store has nothing pending
	const manager = Reflect.construct(StateManager, [
		{
			globalStateBackingStore: { setBatch },
			secrets: { setBatch: sinon.spy() },
			workspaceState: { setBatch: sinon.spy() },
		} as unknown as StorageContext,
	]) as StateManager
	Object.assign(manager, { isInitialized: true, globalStateCache: { taskHistory: [] } })
	const writeTaskHistory = sinon.stub(disk, "writeTaskHistoryToState").resolves()
	return { manager, writeTaskHistory, setBatch }
}

const HISTORY = [{ id: "task-1", ts: 1, task: "do something" }] as any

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

	// Shutdown (tearDown) relies on this: task history writes are debounced, so the entry for the
	// active conversation is only in memory until it is flushed.
	it("writes a pending task history update immediately when flushed", async () => {
		const { manager, writeTaskHistory } = createInitializedManager()

		manager.setGlobalState("taskHistory", HISTORY)
		sinon.assert.notCalled(writeTaskHistory)

		await manager.flushPendingState()
		sinon.assert.calledOnceWithExactly(writeTaskHistory, HISTORY)

		// Nothing is left pending, so a second flush or a later disposal writes nothing more
		await manager.flushPendingState()
		await manager.dispose()
		sinon.assert.calledOnce(writeTaskHistory)
	})

	it("drops a pending task history update when disposed without flushing", async () => {
		const { manager, writeTaskHistory } = createInitializedManager()

		manager.setGlobalState("taskHistory", HISTORY)
		await manager.dispose()

		sinon.assert.notCalled(writeTaskHistory)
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
