import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { executeMigration, planMigration } from "./migrate"

/**
 * EverCline opt-in migration invariants (EC-04.2 / AT-08 / AT-09 / AT-11).
 */
describe("EverCline copy-based migration", () => {
	let root: string
	let source: string
	let dest: string

	const write = (base: string, rel: string, content: string) => {
		const p = path.join(base, rel)
		fs.mkdirSync(path.dirname(p), { recursive: true })
		fs.writeFileSync(p, content)
		return p
	}

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "evercline-migrate-"))
		source = path.join(root, "cline source dir") // space on purpose (AT-10)
		dest = path.join(root, "évercline-dest") // unicode on purpose (AT-10)
		write(source, "data/globalState.json", '{"isNewUser":false}')
		write(source, "data/secrets.json", '{"apiKey":"sk-REDACTED-FIXTURE"}')
		fs.chmodSync(path.join(source, "data/secrets.json"), 0o600)
		write(source, "data/tasks/123/ui_messages.json", "[]")
		write(source, "data/logs/cli.log", "log line") // excluded
		write(source, "skills/my-skill/SKILL.md", "# skill")
		write(source, "endpoints.json", '{"appBaseUrl":"https://e.example","apiBaseUrl":"https://e.example","mcpBaseUrl":"https://e.example"}')
	})

	afterEach(() => {
		fs.rmSync(root, { recursive: true, force: true })
	})

	const snapshotTree = (dir: string): Record<string, string> => {
		const out: Record<string, string> = {}
		const visit = (d: string) => {
			for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
				const abs = path.join(d, entry.name)
				if (entry.isDirectory()) visit(abs)
				else out[path.relative(dir, abs)] = fs.readFileSync(abs, "utf8")
			}
		}
		visit(dir)
		return out
	}

	it("preview (dry-run) writes nothing to source or destination", () => {
		const before = snapshotTree(source)
		const plan = planMigration(source, dest)
		expect(plan.sourceExists).toBe(true)
		expect(plan.entries.some((e) => e.action === "copy")).toBe(true)
		expect(fs.existsSync(dest)).toBe(false)
		expect(snapshotTree(source)).toEqual(before)
	})

	it("preview output never contains secret values", () => {
		const plan = planMigration(source, dest)
		expect(JSON.stringify(plan)).not.toContain("sk-REDACTED-FIXTURE")
	})

	it("import copies files, preserves source bytes, excludes logs, protects secrets", () => {
		const before = snapshotTree(source)
		const result = executeMigration(source, dest)
		expect(result.copied).toBeGreaterThan(0)
		expect(result.conflicts).toBe(0)
		// Source untouched
		expect(snapshotTree(source)).toEqual(before)
		// Destination has the store
		expect(fs.readFileSync(path.join(dest, "data/globalState.json"), "utf8")).toBe('{"isNewUser":false}')
		expect(fs.existsSync(path.join(dest, "data/tasks/123/ui_messages.json"))).toBe(true)
		expect(fs.existsSync(path.join(dest, "skills/my-skill/SKILL.md"))).toBe(true)
		expect(fs.existsSync(path.join(dest, "endpoints.json"))).toBe(true)
		// Logs excluded
		expect(fs.existsSync(path.join(dest, "data/logs/cli.log"))).toBe(false)
		// Secrets copied with owner-only permissions (POSIX)
		if (process.platform !== "win32") {
			const mode = fs.statSync(path.join(dest, "data/secrets.json")).mode & 0o777
			expect(mode).toBe(0o600)
		}
		// Manifest exists and never contains secret values
		expect(result.manifestPath).toBeTruthy()
		const manifest = fs.readFileSync(result.manifestPath!, "utf8")
		expect(manifest).not.toContain("sk-REDACTED-FIXTURE")
	})

	it("re-running is idempotent and never overwrites newer EverCline data", () => {
		executeMigration(source, dest)
		// User edits the imported state in EverCline afterward.
		fs.writeFileSync(path.join(dest, "data/globalState.json"), '{"isNewUser":true,"edited":"later"}')
		const second = executeMigration(source, dest)
		expect(second.copied).toBe(0)
		expect(second.conflicts).toBeGreaterThan(0)
		// The later edit survives.
		expect(fs.readFileSync(path.join(dest, "data/globalState.json"), "utf8")).toContain("edited")
	})

	it("skips symlinks in the source instead of following them", () => {
		if (process.platform === "win32") return // symlink creation needs privileges on Windows
		const outside = write(root, "outside-secret.txt", "outside")
		fs.symlinkSync(outside, path.join(source, "data", "sneaky-link.json"))
		const result = executeMigration(source, dest)
		expect(result.skippedSymlinks).toBeGreaterThan(0)
		expect(fs.existsSync(path.join(dest, "data", "sneaky-link.json"))).toBe(false)
	})

	it("reports a missing source without creating anything", () => {
		const missing = path.join(root, "does-not-exist")
		const result = executeMigration(missing, dest)
		expect(result.sourceExists).toBe(false)
		expect(result.copied).toBe(0)
		expect(fs.existsSync(dest)).toBe(false)
	})
})
