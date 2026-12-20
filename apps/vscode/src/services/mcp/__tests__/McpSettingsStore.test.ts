import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import * as fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { afterEach, beforeEach, describe, it } from "mocha"
import { updateMcpSettingsFile } from "../McpSettingsStore"

const runFile = promisify(execFile)

describe("MCP settings transactions", () => {
	let directory: string
	let file: string
	const original = JSON.stringify({
		mcpServers: { existing: { type: "stdio", command: "example", env: { TOKEN: "${env:TOKEN}" }, custom: { keep: true } } },
		customRoot: { secret: "literal-secret" },
	})
	beforeEach(async () => {
		directory = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-settings-"))
		file = path.join(directory, "cline_mcp_settings.json")
		await fs.writeFile(file, original)
	})
	afterEach(async () => fs.rm(directory, { recursive: true, force: true }))

	it("preserves unknown fields and raw secret placeholders while validating updates", async () => {
		const result = await updateMcpSettingsFile(file, (document) => {
			document.mcpServers.existing.disabled = true
		})
		assert.deepEqual(result.customRoot, { secret: "literal-secret" })
		assert.deepEqual(result.mcpServers.existing.env, { TOKEN: "${env:TOKEN}" })
		assert.deepEqual(result.mcpServers.existing.custom, { keep: true })
		assert.equal(JSON.parse(await fs.readFile(file, "utf8")).mcpServers.existing.disabled, true)
	})

	it("does not rewrite no-op changes (no watcher loop)", async () => {
		await updateMcpSettingsFile(file, () => {})
		assert.equal(await fs.readFile(file, "utf8"), original)
	})

	for (const invalid of ["", '{"secret":"never-log-me",', '{"mcpServers":null}', '{"mcpServers":[]}']) {
		it(`refuses an invalid existing document (${invalid.length} bytes) without disclosing its contents`, async () => {
			await fs.writeFile(file, invalid)
			await assert.rejects(
				updateMcpSettingsFile(file, (document) => {
					document.mcpServers = {}
				}),
				(error: Error) => {
					assert.ok(!error.message.includes("never-log-me"))
					return /Invalid/.test(error.message)
				},
			)
			assert.equal(await fs.readFile(file, "utf8"), invalid)
		})
	}

	it("refuses invalid updates before touching the existing file", async () => {
		await assert.rejects(
			updateMcpSettingsFile(file, (document) => {
				document.mcpServers.existing.timeout = -1
			}),
		)
		assert.equal(await fs.readFile(file, "utf8"), original)
	})

	for (const failure of ["open", "write", "rename"] as const) {
		it(`keeps the original and releases the lease when ${failure} fails`, async () => {
			const io = { ...fs }
			if (failure === "open")
				io.open = async () => {
					throw new Error("injected open failure")
				}
			if (failure === "write") {
				io.open = async (...args: Parameters<typeof fs.open>) => {
					const handle = await fs.open(...args)
					handle.writeFile = async () => {
						await handle.write("partial")
						throw new Error("injected write failure")
					}
					return handle
				}
			}
			if (failure === "rename")
				io.rename = async () => {
					throw new Error("injected rename failure")
				}
			await assert.rejects(
				updateMcpSettingsFile(
					file,
					(document) => {
						document.mcpServers.existing.disabled = true
					},
					{ io },
				),
				/injected/,
			)
			assert.equal(await fs.readFile(file, "utf8"), original)
			assert.deepEqual(await fs.readdir(directory), [path.basename(file)])
			await updateMcpSettingsFile(file, (document) => {
				document.mcpServers.existing.timeout = 80
			})
		})
	}

	it("detects an editor write during a transaction without overwriting it", async () => {
		const edited = JSON.stringify({ mcpServers: { editor: { command: "editor" } } })
		const io = {
			...fs,
			open: async (...args: Parameters<typeof fs.open>) => {
				const handle = await fs.open(...args)
				await fs.writeFile(file, edited)
				return handle
			},
		}
		await assert.rejects(
			updateMcpSettingsFile(
				file,
				(document) => {
					document.mcpServers.existing.disabled = true
				},
				{ io },
			),
			/changed during/,
		)
		assert.equal(await fs.readFile(file, "utf8"), edited)
	})

	it("recovers a stale lease left by a terminated writer", async () => {
		await fs.mkdir(`${file}.lock`)
		const stale = new Date(Date.now() - 30_000)
		await fs.utimes(`${file}.lock`, stale, stale)
		await updateMcpSettingsFile(file, (document) => {
			document.mcpServers.existing.disabled = true
		})
		assert.equal(JSON.parse(await fs.readFile(file, "utf8")).mcpServers.existing.disabled, true)
	})

	it("updates a symlink target and shares its lease with direct-path writers", async () => {
		const link = path.join(directory, "linked-settings.json")
		await fs.symlink(file, link)
		await Promise.all([
			updateMcpSettingsFile(link, (document) => {
				document.mcpServers.existing.timeout = 90
			}),
			updateMcpSettingsFile(file, (document) => {
				document.mcpServers.existing.autoApprove = ["read"]
			}),
		])
		assert.ok((await fs.lstat(link)).isSymbolicLink())
		const document = JSON.parse(await fs.readFile(file, "utf8"))
		assert.equal(document.mcpServers.existing.timeout, 90)
		assert.deepEqual(document.mcpServers.existing.autoApprove, ["read"])
	})

	it("rejects the reserved server name that the runtime schema cannot represent", async () => {
		await assert.rejects(
			updateMcpSettingsFile(file, (document) => {
				document.mcpServers["__proto__"] = { command: "example" }
			}),
			/reserved/,
		)
		assert.equal(await fs.readFile(file, "utf8"), original)
	})

	it("preserves unresolved URL and port placeholders without reading environment credentials", async () => {
		await updateMcpSettingsFile(file, (document) => {
			document.mcpServers.remote = { type: "streamableHttp", url: "${env:MCP_URL}/v1" }
			document.mcpServers.port = { type: "streamableHttp", url: "http://localhost:${env:MCP_PORT}/mcp" }
		})
		const document = JSON.parse(await fs.readFile(file, "utf8"))
		assert.equal(document.mcpServers.remote.url, "${env:MCP_URL}/v1")
		assert.equal(document.mcpServers.port.url, "http://localhost:${env:MCP_PORT}/mcp")
	})

	it("merges simultaneous add, delete, approval and timeout operations", async () => {
		await updateMcpSettingsFile(file, (document) => {
			document.mcpServers.remove = { command: "remove" }
		})
		await Promise.all([
			updateMcpSettingsFile(file, (document) => {
				delete document.mcpServers.remove
			}),
			updateMcpSettingsFile(file, (document) => {
				document.mcpServers.add = { command: "add" }
			}),
			updateMcpSettingsFile(file, (document) => {
				document.mcpServers.existing.autoApprove = ["read"]
			}),
			updateMcpSettingsFile(file, (document) => {
				document.mcpServers.existing.timeout = 90
			}),
		])
		const document = JSON.parse(await fs.readFile(file, "utf8"))
		assert.deepEqual(Object.keys(document.mcpServers).sort(), ["add", "existing"])
		assert.equal(document.mcpServers.existing.timeout, 90)
		assert.deepEqual(document.mcpServers.existing.autoApprove, ["read"])
	})

	it("serializes concurrent creation and updates across separate processes without losing fields", async function () {
		this.timeout(30_000)
		await fs.rm(file)
		const modulePath = path.resolve(__dirname, "../McpSettingsStore.ts")
		const writer = `const { updateMcpSettingsFile } = require(process.argv[1]);
			(async () => { for (let i=0;i<5;i++) await updateMcpSettingsFile(process.argv[2], d => {
				const name = process.argv[3] + i; d.mcpServers[name] = {command: name};
			}); })().catch(() => process.exit(1));`
		await Promise.all(
			["extension", "cli", "sdk"].map((name) =>
				runFile(
					process.execPath,
					[
						"--no-experimental-strip-types",
						"-r",
						require.resolve("ts-node/register"),
						"-e",
						writer,
						modulePath,
						file,
						name,
					],
					{ cwd: process.cwd(), env: { ...process.env, TS_NODE_TRANSPILE_ONLY: "true" } },
				),
			),
		)
		const document = JSON.parse(await fs.readFile(file, "utf8"))
		assert.equal(Object.keys(document.mcpServers).length, 15)
		for (const name of ["extension", "cli", "sdk"])
			for (let i = 0; i < 5; i++) assert.equal(document.mcpServers[name + i].command, name + i)
	})
})
