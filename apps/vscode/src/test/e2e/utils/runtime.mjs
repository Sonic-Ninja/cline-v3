import { access, stat } from "node:fs/promises"
import { constants } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { downloadAndUnzipVSCode } from "@vscode/test-electron"

// Keep install, launch and CI cache keys on one reproducible editor version.
export const VSCODE_VERSION = "1.151.1"
export const DOWNLOAD_IDLE_TIMEOUT_MS = 120_000
export const INSTALL_STAGE_TIMEOUT_MS = 5 * 60_000

export function getPlaywrightCliPath() {
	const require = createRequire(import.meta.url)
	return path.join(path.dirname(require.resolve("playwright/package.json")), "cli.js")
}

export async function getVSCodeExecutable({ version = VSCODE_VERSION, cachePath, platform } = {}) {
	const executablePath = await downloadAndUnzipVSCode({
		version,
		cachePath,
		platform,
		timeout: DOWNLOAD_IDLE_TIMEOUT_MS,
	})
	try {
		await access(executablePath, constants.X_OK)
		if (!(await stat(executablePath)).isFile()) throw new Error("Resolved path is not a file")
	} catch (error) {
		throw new Error(`VS Code ${version} executable is missing or unusable: ${executablePath}`, { cause: error })
	}
	return executablePath
}

export async function runInstallStage(name, operation, timeoutMs = INSTALL_STAGE_TIMEOUT_MS) {
	console.log(`${name}: starting (limit ${timeoutMs / 1000}s)`)
	let timer
	try {
		const result = await Promise.race([
			operation(),
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error(`${name} timed out after ${timeoutMs / 1000}s`)), timeoutMs)
			}),
		])
		console.log(`${name}: complete`)
		return result
	} finally {
		clearTimeout(timer)
	}
}
