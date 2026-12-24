import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"

const [installedCli] = process.argv.slice(2)
const config = path.resolve("mcp-fixture-config")
const settingsDir = path.join(config, "data", "settings")
const settingsPath = path.join(settingsDir, "cline_mcp_settings.json")
await mkdir(settingsDir, { recursive: true })
const original = {
	mcpServers: {
		retained: { command: "fixture-command-never-executed", env: { SYNTHETIC_TOKEN: "test-placeholder-only" }, disabled: true, customField: { keep: true } },
	},
	customRootField: "preserved",
}
await writeFile(settingsPath, JSON.stringify(original))

async function add(name) {
	return await new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [installedCli, "mcp", "add", name, "http://127.0.0.1:9/mcp", "--type", "http", "--config", config], {
			env: { ...process.env, EVERCLINE_DIR: config }, stdio: ["ignore", "pipe", "pipe"],
		})
		let output = ""
		const timer = setTimeout(() => child.kill("SIGKILL"), 45_000)
		child.stdout.on("data", (chunk) => { output += chunk })
		child.stderr.on("data", (chunk) => { output += chunk })
		child.on("error", (error) => { clearTimeout(timer); reject(error) })
		child.on("close", (code, signal) => { clearTimeout(timer); resolve({ code, signal, output }) })
	})
}

const results = await Promise.all([add("first"), add("second")])
for (const result of results) {
	assert.equal(result.code, 0, result.output)
	assert.equal(result.signal, null)
	assert.ok(!result.output.includes("test-placeholder-only"), "Settings diagnostics must not contain credential values")
}
const saved = JSON.parse(await readFile(settingsPath, "utf8"))
assert.deepEqual(Object.keys(saved.mcpServers).sort(), ["first", "retained", "second"])
assert.deepEqual(saved.mcpServers.retained, original.mcpServers.retained)
assert.equal(saved.customRootField, original.customRootField)
console.log("PASS: installed CLI concurrent MCP updates preserve unrelated settings")

const beforeReservedName = await readFile(settingsPath, "utf8")
const reserved = await add("__proto__")
assert.notEqual(reserved.code, 0)
assert.equal(reserved.signal, null)
assert.match(reserved.output, /reserved/i)
assert.equal(await readFile(settingsPath, "utf8"), beforeReservedName)
console.log("PASS: installed CLI rejects a reserved MCP name without changing valid settings")

const malformed = '{"mcpServers":{"synthetic":"test-placeholder-only"} trailing bytes'
await writeFile(settingsPath, malformed)
const invalid = await add("must-not-overwrite")
assert.notEqual(invalid.code, 0)
assert.equal(invalid.signal, null)
assert.match(invalid.output, /invalid json/i)
assert.ok(!invalid.output.includes("test-placeholder-only"))
assert.equal(await readFile(settingsPath, "utf8"), malformed)
console.log("PASS: installed CLI rejects malformed MCP settings without overwriting or exposing their content")
