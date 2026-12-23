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

import { autoUpdateOnStartup, checkForUpdates, EVERCLINE_UPDATE_POLICY } from "./update"

/**
 * The EverCline update policy must be independent of version spelling.
 * A legacy-suffixed version, an ordinary stable release, a prerelease, and a
 * nightly-style version must all behave identically: no registry traffic, no
 * installer processes, no Kanban installation, no upstream fallback.
 */
const VERSION_MATRIX = [
	"2.18.0-legacy.1", // inherited legacy suffix
	"1.0.0", // first independent EverCline release
	"3.89.3", // ordinary patch release
	"1.1.0-rc.1", // prerelease
	"2.0.0-nightly.1736365200", // nightly-style version
	"0.0.0", // degenerate version
]

describe("EverCline maintained-distribution update policy", () => {
	beforeEach(() => vi.clearAllMocks())

	it("declares automatic and manual installation disabled", () => {
		expect(EVERCLINE_UPDATE_POLICY.autoUpdateEnabled).toBe(false)
		expect(EVERCLINE_UPDATE_POLICY.manualInstallEnabled).toBe(false)
		expect(EVERCLINE_UPDATE_POLICY.repositoryUrl).toContain("github.com/Sonic-Web-Dev/evercline")
	})

	for (const version of VERSION_MATRIX) {
		it(`startup never checks or installs upstream packages (version ${version})`, () => {
			autoUpdateOnStartup(version)
			expect(mocks.fetch).not.toHaveBeenCalled()
			expect(mocks.spawn).not.toHaveBeenCalled()
			expect(mocks.spawnSync).not.toHaveBeenCalled()
			expect(mocks.resolveKanbanInstallCommand).not.toHaveBeenCalled()
			expect(mocks.spawnKanbanInstallProcess).not.toHaveBeenCalled()
		})

		it(`manual update gives EverCline instructions without installing anything (version ${version})`, async () => {
			await checkForUpdates(version, { includeKanban: true, verbose: true })
			expect(mocks.printInfo).toHaveBeenCalledWith(expect.stringContaining("https://github.com/Sonic-Web-Dev/evercline"))
			expect(mocks.fetch).not.toHaveBeenCalled()
			expect(mocks.spawn).not.toHaveBeenCalled()
			expect(mocks.spawnSync).not.toHaveBeenCalled()
			expect(mocks.resolveKanbanInstallCommand).not.toHaveBeenCalled()
			expect(mocks.spawnKanbanInstallProcess).not.toHaveBeenCalled()
		})
	}

	it("manual update does not exit the process or throw on a failed lookup path", async () => {
		// There is no network lookup; the command must resolve normally.
		await expect(checkForUpdates("1.0.0")).resolves.toBeUndefined()
	})
})
