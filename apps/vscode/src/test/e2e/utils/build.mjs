/**
 * Script to install dependencies for running E2E tests in GitHub Actions.
 */
import { execa } from "execa"
import { getPlaywrightCliPath, getVSCodeExecutable, runInstallStage, VSCODE_VERSION } from "./runtime.mjs"

async function installChromium() {
	try {
		// Use the lockfile-installed CLI, including on Windows; never fetch a
		// different Playwright release through an implicit npm exec install.
		await execa(process.execPath, [getPlaywrightCliPath(), "install", "chromium"], {
			stdio: "inherit",
			timeout: 180_000,
		})
	} catch (error) {
		throw new Error(`Failed to install Playwright Chromium: ${error}`)
	}
}

async function main() {
	// Keep failures attributable to their stage and avoid competing cold-cache
	// downloads. VS Code also enforces a 120s network-idle timeout with progress.
	const executablePath = await runInstallStage(`VS Code ${VSCODE_VERSION} download`, () => getVSCodeExecutable())
	console.log(`VS Code executable: ${executablePath}`)
	await runInstallStage("Playwright Chromium installation", installChromium, 180_000)
	console.log("Installation complete.")
}

main().catch((error) => {
	console.error("Failed to install dependencies for E2E test", error)
	process.exit(1)
})
