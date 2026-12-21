import { strict as assert } from "node:assert"
import sinon from "sinon"
import { ErrorProviderFactory } from "../ErrorProviderFactory"
import { ErrorService } from "../ErrorService"
import type { IErrorProvider } from "../providers/IErrorProvider"

describe("ErrorService lifecycle", () => {
	let dispose: sinon.SinonStub

	beforeEach(() => {
		dispose = sinon.stub().resolves()
		const provider = {
			captureException: sinon.stub().resolves(),
			logException: sinon.stub(),
			logMessage: sinon.stub(),
			isEnabled: () => false,
			getSettings: () => ({ enabled: false, hostEnabled: false, level: "all" as const }),
			dispose,
		} satisfies IErrorProvider
		sinon.stub(ErrorProviderFactory, "getDefaultConfig").returns({ type: "no-op", config: {} as never })
		sinon.stub(ErrorProviderFactory, "createProvider").resolves(provider)
	})

	afterEach(async () => {
		dispose.resolves()
		if (ErrorService.isInitialized()) await ErrorService.get().dispose()
		sinon.restore()
	})

	it("waits for provider cleanup before releasing the singleton", async () => {
		let release!: () => void
		dispose.returns(
			new Promise<void>((resolve) => {
				release = resolve
			}),
		)
		const service = await ErrorService.initialize()
		const closing = service.dispose()
		assert.equal(ErrorService.get(), service)
		await assert.rejects(ErrorService.initialize(), /already been initialized/)
		release()
		await closing
		assert.equal(ErrorService.isInitialized(), false)
		assert.throws(() => ErrorService.get(), /not setup/)
	})

	it("allows a new SDK lifecycle without an old service clearing its replacement", async () => {
		const first = await ErrorService.initialize()
		await first.dispose()
		const second = await ErrorService.initialize()
		assert.notEqual(first, second)
		await first.dispose()
		assert.equal(ErrorService.get(), second)
	})

	it("retains the service when cleanup fails so shutdown can be retried", async () => {
		const service = await ErrorService.initialize()
		dispose.rejects(new Error("cleanup failed"))
		await assert.rejects(service.dispose(), /cleanup failed/)
		assert.equal(ErrorService.get(), service)
		dispose.resolves()
		await service.dispose()
		assert.equal(ErrorService.isInitialized(), false)
	})
})
