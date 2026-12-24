import * as assert from "assert"
import { afterEach, beforeEach, describe, it } from "mocha"
import os from "os"
import path from "path"
import { EVERCLINE_DIR_ENV, getDefaultEverClineDir, getLegacyClineDir, resolveEverClineDir } from "../evercline-paths"

/**
 * EverCline data-separation invariants (EC-04.1 / AT-04 / AT-10).
 *
 * The EverCline home directory must resolve as: explicit override >
 * EVERCLINE_DIR > ~/.evercline — and must NEVER resolve to the official
 * Cline home (~/.cline) implicitly, including when the legacy CLINE_DIR
 * environment variable is set.
 */
describe("EverCline path resolution", () => {
	let savedEverclineDir: string | undefined
	let savedClineDir: string | undefined

	beforeEach(() => {
		savedEverclineDir = process.env[EVERCLINE_DIR_ENV]
		savedClineDir = process.env.CLINE_DIR
		delete process.env[EVERCLINE_DIR_ENV]
		delete process.env.CLINE_DIR
	})

	afterEach(() => {
		if (savedEverclineDir === undefined) delete process.env[EVERCLINE_DIR_ENV]
		else process.env[EVERCLINE_DIR_ENV] = savedEverclineDir
		if (savedClineDir === undefined) delete process.env.CLINE_DIR
		else process.env.CLINE_DIR = savedClineDir
	})

	it("defaults to ~/.evercline using platform path APIs", () => {
		assert.strictEqual(resolveEverClineDir(), path.join(os.homedir(), ".evercline"))
		assert.strictEqual(getDefaultEverClineDir(), path.join(os.homedir(), ".evercline"))
	})

	it("prefers an explicit override over everything", () => {
		process.env[EVERCLINE_DIR_ENV] = path.join(os.tmpdir(), "env-evercline")
		const explicit = path.join(os.tmpdir(), "explicit evercline dir") // space on purpose
		assert.strictEqual(resolveEverClineDir(explicit), explicit)
	})

	it("honors EVERCLINE_DIR when no explicit override is given", () => {
		const envDir = path.join(os.tmpdir(), "évercline-unicode") // unicode on purpose
		process.env[EVERCLINE_DIR_ENV] = envDir
		assert.strictEqual(resolveEverClineDir(), envDir)
	})

	it("never honors the legacy CLINE_DIR variable (no silent store sharing)", () => {
		process.env.CLINE_DIR = path.join(os.tmpdir(), "official-cline-home")
		assert.strictEqual(resolveEverClineDir(), path.join(os.homedir(), ".evercline"))
	})

	it("keeps the official Cline home distinct and available as an import source only", () => {
		assert.strictEqual(getLegacyClineDir(), path.join(os.homedir(), ".cline"))
		assert.notStrictEqual(getLegacyClineDir(), getDefaultEverClineDir())
	})
})
