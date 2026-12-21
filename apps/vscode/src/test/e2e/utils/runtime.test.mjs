import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"
import { getPlaywrightCliPath, getVSCodeExecutable, runInstallStage, VSCODE_VERSION } from "./runtime.cjs"

async function cachedEditor(t, platform) {
	const cachePath = await mkdtemp(path.join(os.tmpdir(), "cline-e2e-setup-"))
	t.after(() => rm(cachePath, { recursive: true, force: true }))
	const install = path.join(cachePath, `vscode-${platform}-${VSCODE_VERSION}`)
	await mkdir(install, { recursive: true })
	await writeFile(path.join(install, "is-complete"), "")
	return { cachePath, platform, install }
}

test("launches the installed Playwright CLI directly without npm or a platform-specific shell shim", () => {
	const version = stripVTControlCharacters(
		execFileSync(process.execPath, [getPlaywrightCliPath(), "--version"], { encoding: "utf8" }),
	)
	assert.match(version, /^Version \d+\.\d+\.\d+/)
})

test("Playwright collects all six real UI tests and global setup through its configured loader", () => {
	const output = stripVTControlCharacters(
		execFileSync(
			process.execPath,
			[getPlaywrightCliPath(), "test", "--config", "playwright.config.ts", "--list", "--reporter=list"],
			{
				cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
				encoding: "utf8",
				timeout: 60_000,
			},
		),
	)
	assert.equal((output.match(/^\s+\[e2e tests\] › /gm) ?? []).length, 6, output)
	assert.equal((output.match(/^\s+\[setup test environment\] › /gm) ?? []).length, 1, output)
	assert.match(output, /Total: 7 tests in 5 files/)
})

test("launches the macOS Code binary declared by the cached app, without a legacy Electron symlink", async (t) => {
	const { cachePath, platform, install } = await cachedEditor(t, "darwin-arm64")
	const contents = path.join(install, "Visual Studio Code.app", "Contents")
	const binary = path.join(contents, "MacOS", "Code")
	await mkdir(path.dirname(binary), { recursive: true })
	await writeFile(binary, "fixture executable", { mode: 0o755 })
	await writeFile(
		path.join(contents, "Info.plist"),
		"<plist><dict><key>CFBundleExecutable</key><string>Code</string></dict></plist>",
	)
	assert.equal(await getVSCodeExecutable({ cachePath, platform }), binary)
})

test("continues to accept an older macOS bundle named Electron", async (t) => {
	const { cachePath, platform, install } = await cachedEditor(t, "darwin")
	const binary = path.join(install, "Visual Studio Code.app", "Contents", "MacOS", "Electron")
	await mkdir(path.dirname(binary), { recursive: true })
	await writeFile(binary, "fixture executable", { mode: 0o755 })
	assert.equal(await getVSCodeExecutable({ cachePath, platform }), binary)
})

test("uses the pinned cached Linux release without resolving the moving stable channel", async (t) => {
	const { cachePath, platform, install } = await cachedEditor(t, "linux-x64")
	const binary = path.join(install, "code")
	await writeFile(binary, "fixture executable", { mode: 0o755 })
	assert.equal(await getVSCodeExecutable({ cachePath, platform }), binary)
})

test("rejects a cached installation with a missing executable before launching UI tests", async (t) => {
	const { cachePath, platform } = await cachedEditor(t, "win32-x64-archive")
	await assert.rejects(getVSCodeExecutable({ cachePath, platform }), /executable is missing or unusable/)
})

test("clears the setup deadline when a stage completes", async (t) => {
	const clear = t.mock.method(globalThis, "clearTimeout")
	assert.equal(await runInstallStage("Fixture download", async () => "installed", 10_000), "installed")
	assert.equal(clear.mock.callCount(), 1)
})

test("propagates an installer failure and clears its deadline", async (t) => {
	const clear = t.mock.method(globalThis, "clearTimeout")
	await assert.rejects(
		runInstallStage(
			"Fixture download",
			async () => {
				throw new Error("Download unavailable")
			},
			10_000,
		),
		/Download unavailable/,
	)
	assert.equal(clear.mock.callCount(), 1)
})

test("identifies the stalled stage when its bounded deadline expires", async () => {
	await assert.rejects(
		runInstallStage("VS Code fixture download", () => new Promise(() => {}), 10),
		/VS Code fixture download timed out after 0.01s/,
	)
})
