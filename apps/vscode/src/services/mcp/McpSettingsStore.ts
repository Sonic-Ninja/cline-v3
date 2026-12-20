import { randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import path from "node:path"
import lockfile from "proper-lockfile"
import { McpSettingsSchema } from "./schemas"

/** Raw JSON is retained: schema transforms/defaults must never persist expanded credentials. */
export interface McpSettingsDocument {
	mcpServers: Record<string, Record<string, unknown>>
	[key: string]: unknown
}

function validateDocument(value: unknown): asserts value is McpSettingsDocument {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("Invalid MCP settings schema. Fix the settings file before updating it.")
	}
	const validationCopy = JSON.parse(JSON.stringify(value))
	if (validationCopy.mcpServers && Object.hasOwn(validationCopy.mcpServers, "__proto__")) {
		throw new Error("MCP server name '__proto__' is reserved. Choose another server name.")
	}
	// URL placeholders are validated after expansion at connection time. Do not
	// read credentials from the environment, or reject a URL/port placeholder here.
	for (const server of Object.values(validationCopy.mcpServers ?? {})) {
		if (
			server &&
			typeof server === "object" &&
			"url" in server &&
			typeof server.url === "string" &&
			/\$\{env:[^}]+\}/.test(server.url)
		) {
			server.url = "https://placeholder.invalid"
		}
	}
	if (!McpSettingsSchema.safeParse(validationCopy).success) {
		throw new Error("Invalid MCP settings schema. Fix the settings file before updating it.")
	}
}

export function parseMcpSettingsDocument(content: string): McpSettingsDocument {
	let value: unknown
	try {
		value = JSON.parse(content)
	} catch {
		// Do not include JSON input or native parse errors (which can contain secrets).
		throw new Error("Invalid JSON in MCP settings. Fix the settings file before updating it.")
	}
	if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) {
		value = { mcpServers: {} }
	}
	validateDocument(value)
	return value
}

interface StoreOptions {
	/** Fault-injection boundary for filesystem tests; production uses node:fs/promises. */
	io?: typeof fs
}

/**
 * All application writers lock before reading. A same-directory, fsynced temporary file
 * is renamed atomically; a failed write/rename leaves the existing file untouched.
 * proper-lockfile renews a lease and recovers locks after killed/crashed processes.
 */
export async function updateMcpSettingsFile(
	settingsPath: string,
	update: (settings: McpSettingsDocument) => void,
	{ io = fs }: StoreOptions = {},
): Promise<McpSettingsDocument> {
	// Canonicalize the directory so symlinked configuration directories share a lock.
	let canonicalPath: string
	try {
		canonicalPath = await io.realpath(settingsPath)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
		canonicalPath = path.join(await io.realpath(path.dirname(settingsPath)), path.basename(settingsPath))
	}
	let compromised = false
	const release = await lockfile.lock(canonicalPath, {
		realpath: false,
		stale: 10_000,
		update: 2_000,
		retries: { retries: 100, factor: 1, minTimeout: 100, maxTimeout: 100 },
		onCompromised: () => {
			compromised = true
		},
	})
	let tempPath: string | undefined
	try {
		let original: string | undefined
		try {
			original = await io.readFile(canonicalPath, "utf8")
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
		}
		const settings = original === undefined ? { mcpServers: {} } : parseMcpSettingsDocument(original)
		settings.mcpServers = Object.assign(Object.create(null), settings.mcpServers)
		const before = JSON.stringify(settings)
		update(settings)
		validateDocument(settings)
		if (original !== undefined && JSON.stringify(settings) === before) return settings

		tempPath = `${canonicalPath}.${randomUUID()}.tmp`
		const temporaryFile = await io.open(tempPath, "wx", 0o600)
		try {
			await temporaryFile.writeFile(`${JSON.stringify(settings, null, 2)}\n`, "utf8")
			await temporaryFile.sync()
		} finally {
			await temporaryFile.close()
		}
		// Editors do not participate in our lock. Detect observed external edits and
		// fail instead of silently replacing them. The final OS rename is atomic.
		let latest: string | undefined
		try {
			latest = await io.readFile(canonicalPath, "utf8")
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
		}
		if (compromised || latest !== original) {
			throw new Error("MCP settings changed during the update. Retry the change against the latest file.")
		}
		await io.rename(tempPath, canonicalPath)
		tempPath = undefined
		return settings
	} finally {
		if (tempPath) await io.rm(tempPath, { force: true }).catch(() => {})
		if (!compromised) await release()
	}
}
