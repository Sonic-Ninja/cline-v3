import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
	fetch: vi.fn(),
	spawn: vi.fn(),
	spawnSync: vi.fn(),
	printInfo: vi.fn(),
	resolveKanbanInstallCommand: vi.fn(),
	spawnKanbanInstallProcess: vi.fn(),
}))

vi.mock("node:child_process", () => ({ spawn: mocks.spawn, spawnSync: mocks.spawnSync }))
vi.mock("@/config", () => ({ ClineEndpoint: { isBundledConfig: () => false } }))
vi.mock("@/shared/net", () => ({ fetch: mocks.fetch }))
vi.mock("./display", () => ({ printInfo: mocks.printInfo, printSuccess: vi.fn(), printWarning: vi.fn() }))
vi.mock("./kanban", () => ({
	resolveKanbanInstallCommand: mocks.resolveKanbanInstallCommand,
	spawnKanbanInstallProcess: mocks.spawnKanbanInstallProcess,
}))

import { autoUpdateOnStartup, checkForUpdates } from "./update"

describe("legacy fork update behavior", () => {
	beforeEach(() => vi.clearAllMocks())

	it("never checks or installs upstream packages automatically", () => {
		autoUpdateOnStartup("2.18.0-legacy.1")
		expect(mocks.fetch).not.toHaveBeenCalled()
		expect(mocks.spawn).not.toHaveBeenCalled()
	})

	it("directs manual updates to the fork without installing Cline or Kanban", async () => {
		await checkForUpdates("2.18.0-legacy.1", { includeKanban: true })
		expect(mocks.printInfo).toHaveBeenCalledWith(expect.stringContaining("https://github.com/Sonic-Ninja/cline-v3"))
		expect(mocks.fetch).not.toHaveBeenCalled()
		expect(mocks.spawn).not.toHaveBeenCalled()
		expect(mocks.spawnSync).not.toHaveBeenCalled()
		expect(mocks.resolveKanbanInstallCommand).not.toHaveBeenCalled()
		expect(mocks.spawnKanbanInstallProcess).not.toHaveBeenCalled()
	})
})
