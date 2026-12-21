// Shared by native Node ESM setup scripts and Playwright's CommonJS TS loader.
// Keep this boundary CommonJS: Playwright transforms imported .mjs as CJS.
const { access, stat } = require("node:fs/promises")
const { constants } = require("node:fs")
const path = require("node:path")
const { downloadAndUnzipVSCode } = require("@vscode/test-electron")

// Keep install, launch and CI cache keys on one reproducible editor version.
const VSCODE_VERSION = "1.151.1"
const DOWNLOAD_IDLE_TIMEOUT_MS = 120_000
const INSTALL_STAGE_TIMEOUT_MS = 5 * 60_000

function getPlaywrightCliPath() {
	return path.join(path.dirname(require.resolve("playwright/package.json")), "cli.js")
}

async function getVSCodeExecutable({ version = VSCODE_VERSION, cachePath, platform } = {}) {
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

async function runInstallStage(name, operation, timeoutMs = INSTALL_STAGE_TIMEOUT_MS) {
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

exports.VSCODE_VERSION = VSCODE_VERSION
exports.DOWNLOAD_IDLE_TIMEOUT_MS = DOWNLOAD_IDLE_TIMEOUT_MS
exports.INSTALL_STAGE_TIMEOUT_MS = INSTALL_STAGE_TIMEOUT_MS
exports.getPlaywrightCliPath = getPlaywrightCliPath
exports.getVSCodeExecutable = getVSCodeExecutable
exports.runInstallStage = runInstallStage
