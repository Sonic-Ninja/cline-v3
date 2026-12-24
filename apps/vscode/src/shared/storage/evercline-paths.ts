import os from "os"
import path from "path"

/**
 * EverCline-owned data namespace (Phase 4 / EC-04.1).
 *
 * EverCline stores its user data under its own home directory so that
 * installing EverCline alongside official Cline never mutates Cline's data
 * (`~/.cline`) and vice versa.
 *
 * Resolution precedence for the EverCline home directory:
 *   1. An explicit directory supplied by the host (CLI `--config`,
 *      programmatic `clineDir` option) — highest priority.
 *   2. The `EVERCLINE_DIR` environment variable.
 *   3. The platform default `~/.evercline`.
 *
 * The legacy `CLINE_DIR` environment variable is intentionally NOT honored:
 * a user who sets `CLINE_DIR` for the official Cline products would otherwise
 * silently point both products at the same store. Importing existing Cline
 * data is an explicit, copy-based operation (see the `migrate` CLI command),
 * never an implicit shared directory.
 *
 * All path assembly uses Node's platform path APIs; no hardcoded separators.
 */
export const EVERCLINE_DIR_ENV = "EVERCLINE_DIR"

/** Default EverCline home directory (~/.evercline). */
export function getDefaultEverClineDir(): string {
	return path.join(os.homedir(), ".evercline")
}

/** Default home directory of the official Cline products (import source only). */
export function getLegacyClineDir(): string {
	return path.join(os.homedir(), ".cline")
}

/**
 * Resolve the EverCline home directory.
 * @param explicitDir Highest-priority explicit override from the host.
 */
export function resolveEverClineDir(explicitDir?: string): string {
	return explicitDir || process.env[EVERCLINE_DIR_ENV] || getDefaultEverClineDir()
}
