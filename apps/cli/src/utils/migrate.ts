import fs from "node:fs"
import path from "node:path"
import { getDefaultEverClineDir, getLegacyClineDir } from "@/shared/storage/evercline-paths"

/**
 * Opt-in, copy-based import of existing Cline data into the EverCline store
 * (Phase 4 / EC-04.2).
 *
 * Properties:
 *  - COPY, never move: the source tree is never modified or deleted.
 *  - Preview first: dry-run writes nothing to source or destination.
 *  - Conflict-safe: a file that already exists at the destination is never
 *    overwritten; it is reported as a conflict and skipped. Re-running the
 *    import is therefore idempotent and cannot destroy newer EverCline data.
 *  - Crash-safe: each file is copied to a temporary name and renamed into
 *    place, so an interrupted run leaves no partially written destination
 *    files; re-running completes the remainder.
 *  - Secret-safe: the protected credential store (data/secrets.json) is
 *    copied byte-for-byte with owner-only permissions (0o600) and its
 *    contents are never read into the manifest, logs, or output. Secrets
 *    from other hosts' SecretStorage are NOT accessible and require
 *    re-entry.
 *  - Traversal-safe: symbolic links in the source are skipped (reported),
 *    never followed, so a crafted source cannot write outside the
 *    destination.
 *
 * What is imported: the file-backed store under <source>/data (global state,
 * secrets, workspaces, tasks, settings, caches, logs excluded) plus top-level
 * configuration files (endpoints.json) and the skills directory. Task history
 * files written by the same file-backed store format are included; this does
 * NOT create cross-client history support beyond what the store already
 * provides, and it does not enable unsupported SDK session loading.
 */

const SECRETS_RELATIVE = path.join("data", "secrets.json")
const EXCLUDED_TOP_LEVEL = new Set(["logs"]) // logs are host-local diagnostics; not imported
const MANIFEST_NAME = "evercline-import-manifest.json"

export interface MigrationEntry {
	relativePath: string
	action: "copy" | "conflict-skip" | "symlink-skip"
	bytes?: number
}

export interface MigrationPlan {
	sourceDir: string
	destinationDir: string
	entries: MigrationEntry[]
	sourceExists: boolean
}

export interface MigrationResult extends MigrationPlan {
	copied: number
	conflicts: number
	skippedSymlinks: number
	manifestPath?: string
}

function walk(dir: string, baseDir: string, entries: { rel: string; abs: string; size: number }[], symlinks: string[]): void {
	let dirents: fs.Dirent[]
	try {
		dirents = fs.readdirSync(dir, { withFileTypes: true })
	} catch {
		return
	}
	for (const dirent of dirents) {
		const abs = path.join(dir, dirent.name)
		const rel = path.relative(baseDir, abs)
		if (dirent.isSymbolicLink()) {
			// Never follow symlinks from the source (path-traversal safety).
			symlinks.push(rel)
			continue
		}
		if (dirent.isDirectory()) {
			const topLevel = rel.split(path.sep)[1] // under data/<topLevel>
			if (rel.startsWith(`data${path.sep}`) && topLevel && EXCLUDED_TOP_LEVEL.has(topLevel)) {
				continue
			}
			walk(abs, baseDir, entries, symlinks)
		} else if (dirent.isFile()) {
			let size = 0
			try {
				size = fs.statSync(abs).size
			} catch {
				// unreadable file: skip silently from size accounting
			}
			entries.push({ rel, abs, size })
		}
	}
}

/** Relative paths eligible for import from the source root. */
function collectSourceFiles(sourceDir: string): { files: { rel: string; abs: string; size: number }[]; symlinks: string[] } {
	const files: { rel: string; abs: string; size: number }[] = []
	const symlinks: string[] = []
	// data/ store (state, secrets, workspaces, tasks, settings, caches)
	walk(path.join(sourceDir, "data"), sourceDir, files, symlinks)
	// skills/
	walk(path.join(sourceDir, "skills"), sourceDir, files, symlinks)
	// top-level endpoints override
	const endpoints = path.join(sourceDir, "endpoints.json")
	if (fs.existsSync(endpoints)) {
		try {
			const stat = fs.lstatSync(endpoints)
			if (stat.isSymbolicLink()) symlinks.push("endpoints.json")
			else if (stat.isFile()) files.push({ rel: "endpoints.json", abs: endpoints, size: stat.size })
		} catch {
			// unreadable: ignore
		}
	}
	return { files, symlinks }
}

/**
 * Build the migration plan without writing anything (preview / dry-run).
 */
export function planMigration(sourceDir?: string, destinationDir?: string): MigrationPlan {
	const src = sourceDir || getLegacyClineDir()
	const dest = destinationDir || getDefaultEverClineDir()
	const plan: MigrationPlan = { sourceDir: src, destinationDir: dest, entries: [], sourceExists: fs.existsSync(src) }
	if (!plan.sourceExists) {
		return plan
	}
	const { files, symlinks } = collectSourceFiles(src)
	for (const rel of symlinks) {
		plan.entries.push({ relativePath: rel, action: "symlink-skip" })
	}
	for (const file of files) {
		const destPath = path.join(dest, file.rel)
		// Destination-containment check (defense in depth against crafted names).
		if (!destPath.startsWith(dest + path.sep) && destPath !== dest) {
			plan.entries.push({ relativePath: file.rel, action: "symlink-skip" })
			continue
		}
		if (fs.existsSync(destPath)) {
			plan.entries.push({ relativePath: file.rel, action: "conflict-skip", bytes: file.size })
		} else {
			plan.entries.push({ relativePath: file.rel, action: "copy", bytes: file.size })
		}
	}
	return plan
}

/**
 * Execute the migration plan. Copies files that do not exist at the
 * destination; never overwrites; never modifies the source.
 */
export function executeMigration(sourceDir?: string, destinationDir?: string): MigrationResult {
	const plan = planMigration(sourceDir, destinationDir)
	const result: MigrationResult = { ...plan, copied: 0, conflicts: 0, skippedSymlinks: 0 }
	if (!plan.sourceExists) {
		return result
	}
	for (const entry of plan.entries) {
		if (entry.action === "symlink-skip") {
			result.skippedSymlinks++
			continue
		}
		if (entry.action === "conflict-skip") {
			result.conflicts++
			continue
		}
		const srcPath = path.join(plan.sourceDir, entry.relativePath)
		const destPath = path.join(plan.destinationDir, entry.relativePath)
		fs.mkdirSync(path.dirname(destPath), { recursive: true })
		// Crash-safe copy: temp file + atomic rename.
		const tmpPath = `${destPath}.import-tmp-${process.pid}`
		try {
			fs.copyFileSync(srcPath, tmpPath)
			if (entry.relativePath === SECRETS_RELATIVE) {
				// Preserve/strengthen credential-store protection (owner-only).
				fs.chmodSync(tmpPath, 0o600)
			}
			fs.renameSync(tmpPath, destPath)
			result.copied++
		} catch (error) {
			try {
				fs.unlinkSync(tmpPath)
			} catch {
				// temp already gone
			}
			throw error
		}
	}
	// Record a manifest in the destination (no secret contents; paths and
	// actions only) so the import is auditable and reversible: rollback is
	// deleting exactly the "copy" entries, which cannot touch later edits to
	// conflicted (skipped) files.
	const manifest = {
		importedAt: new Date().toISOString(),
		sourceDir: plan.sourceDir,
		destinationDir: plan.destinationDir,
		copied: result.copied,
		conflicts: result.conflicts,
		skippedSymlinks: result.skippedSymlinks,
		entries: plan.entries,
	}
	fs.mkdirSync(plan.destinationDir, { recursive: true })
	const manifestPath = path.join(plan.destinationDir, MANIFEST_NAME)
	fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
	result.manifestPath = manifestPath
	return result
}
