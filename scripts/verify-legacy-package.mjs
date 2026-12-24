import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const cli = path.join(repo, "apps/cli")
const fixtureDir = path.join(repo, "scripts/legacy-fixtures")
// Run npm's JavaScript entrypoint on Windows, where spawn cannot execute .cmd
// wrappers directly. npm run also supplies the entrypoint on other platforms.
const npmCli = path.basename(process.env.npm_execpath ?? "") === "npm-cli.js"
	? process.env.npm_execpath
	: process.platform === "win32" ? path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js") : undefined
const consumer = await mkdtemp(path.join(os.tmpdir(), "cline-legacy-consumer-"))
let passed = false

async function run(command, args, options = {}) {
	return await new Promise((resolve, reject) => {
		const { forwardStdout = false, timeoutMs = 240_000, ...spawnOptions } = options
		const child = spawn(command, args, {
			cwd: consumer,
			env: {
				...process.env,
				PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
				EVERCLINE_DIR: path.join(consumer, "cline-config"),
			},
			stdio: ["ignore", "pipe", "pipe"],
			...spawnOptions,
		})
		let stdout = ""
		let stderr = ""
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs)
		child.stdout.on("data", (chunk) => {
			stdout += chunk
			if (forwardStdout) process.stdout.write(chunk)
		})
		child.stderr.on("data", (chunk) => { stderr += chunk })
		child.on("error", (error) => { clearTimeout(timer); reject(error) })
		child.on("close", (code, signal) => {
			clearTimeout(timer)
			if (code !== 0) {
				reject(new Error(`${command} ${args.join(" ")} failed (${signal ?? code})\n${stdout}\n${stderr}`))
			} else {
				resolve(stdout)
			}
		})
	})
}

async function runNpm(args, options) {
	return npmCli ? run(process.execPath, [npmCli, ...args], options) : run("npm", args, options)
}

try {
	for (const artifact of ["dist/cli.mjs", "dist/lib.mjs", "dist/lib.d.ts"]) {
		await access(path.join(cli, artifact))
	}
	for (const product of ["cli", "sdk"]) {
		const metadata = JSON.parse(await readFile(path.join(cli, "dist/build-metadata", `${product}.json`), "utf8"))
		const inputs = Object.keys(metadata.inputs).map((input) => input.replaceAll("\\", "/"))
		assert.ok(inputs.some((input) => input.endsWith("/vscode/src/core/task/index.ts")), `${product} must bundle the canonical v3 Task`)
		assert.ok(!inputs.some((input) => input.includes("sdk/packages/") || input.includes("node_modules/@cline/core/")), `${product} must exclude the replacement SDK runtime`)
	}
	console.log("PASS: CLI and SDK bundles include the shared v3 Task runtime")
	const pkg = JSON.parse(await readFile(path.join(cli, "package.json"), "utf8"))
	const ts = JSON.parse(await readFile(path.join(cli, "node_modules/typescript/package.json"), "utf8"))
	const nodeTypes = JSON.parse(await readFile(path.join(cli, "node_modules/@types/node/package.json"), "utf8"))
	await writeFile(path.join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }, null, 2))
	const packResult = JSON.parse(await runNpm(["pack", "--json", "--ignore-scripts", "--pack-destination", consumer], { cwd: cli }))
	assert.equal(packResult.length, 1, "npm pack must produce exactly one package")
	const tarball = path.join(consumer, packResult[0].filename)
	await runNpm(["install", "--no-audit", "--no-fund", tarball, `typescript@${ts.version}`, `@types/node@${nodeTypes.version}`], { timeoutMs: 600_000 })
	for (const fixture of ["consumer.ts", "runtime.mjs", "streaming.mjs", "mcp-settings.mjs"]) {
		await copyFile(path.join(fixtureDir, fixture), path.join(consumer, fixture))
	}
	await writeFile(path.join(consumer, "tsconfig.json"), JSON.stringify({
		compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, skipLibCheck: false },
		files: ["consumer.ts"],
	}, null, 2))
	await run(process.execPath, [path.join(consumer, "node_modules/typescript/bin/tsc"), "--project", "tsconfig.json"])
	console.log("PASS: packed SDK declarations typecheck in an independent consumer")
	assert.equal(pkg.name, "@sonic-web-dev/evercline", "CLI package must carry the EverCline identity")
	assert.ok(pkg.bin?.evercline, "CLI package must expose the evercline binary")
	assert.ok(!pkg.bin?.cline, "CLI package must not implicitly replace a user's cline executable")
	const installedCli = path.join(consumer, "node_modules", pkg.name, pkg.bin.evercline)
	const version = await run(process.execPath, [installedCli, "--version"])
	assert.equal(version.trim(), pkg.version, "Installed CLI must report the EverCline version")
	const help = await run(process.execPath, [installedCli, "--help"])
	assert.match(help, /task|prompt/i)
	console.log("PASS: installed CLI version and help")
	await mkdir(path.join(consumer, "workspace"))
	await run(process.execPath, ["runtime.mjs", installedCli, pkg.version], { forwardStdout: true })
	await run(process.execPath, ["streaming.mjs", installedCli], { forwardStdout: true })
	await run(process.execPath, ["mcp-settings.mjs", installedCli], { forwardStdout: true })
	const artifact = path.join(cli, "dist", packResult[0].filename)
	await copyFile(tarball, artifact)
	console.log(`Verified package: ${artifact}`)
	console.log("PASS: legacy CLI and SDK package verification")
	passed = true
} catch (error) {
	console.error(`Verification failed. Consumer retained at ${consumer}`)
	throw error
} finally {
	if (passed && !process.env.KEEP_LEGACY_CONSUMER) await rm(consumer, { recursive: true, force: true })
	else console.log(`Packaged consumer: ${consumer}`)
}
