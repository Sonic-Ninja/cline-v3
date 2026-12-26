import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, beforeEach, describe, it } from "mocha"
import {
	createCommandScript,
	deleteCommandScript,
	MAX_DIRECT_MULTILINE_COMMAND_BYTES,
	shouldRunFromScript,
} from "../commandScript"

const ZSH = "/bin/zsh"

/** A multi-line command of exactly `bytes` bytes. */
function multiLineCommandOfBytes(bytes: number): string {
	const firstLine = "echo start\n"
	return firstLine + "x".repeat(bytes - firstLine.length)
}

describe("command script", () => {
	describe("shouldRunFromScript", () => {
		it("redirects a multi-line command over the limit", () => {
			const command = multiLineCommandOfBytes(MAX_DIRECT_MULTILINE_COMMAND_BYTES + 1)
			assert.equal(shouldRunFromScript(command, ZSH, "darwin"), true)
		})

		it("sends a multi-line command of exactly the limit directly", () => {
			const command = multiLineCommandOfBytes(MAX_DIRECT_MULTILINE_COMMAND_BYTES)
			assert.equal(Buffer.byteLength(command, "utf8"), MAX_DIRECT_MULTILINE_COMMAND_BYTES)
			assert.equal(shouldRunFromScript(command, ZSH, "darwin"), false)
		})

		it("sends a short multi-line command directly", () => {
			assert.equal(shouldRunFromScript("cat <<'EOF'\nhello\nEOF", ZSH, "darwin"), false)
		})

		it("sends a long single-line command directly", () => {
			const command = `echo ${"x".repeat(MAX_DIRECT_MULTILINE_COMMAND_BYTES * 2)}`
			assert.equal(shouldRunFromScript(command, ZSH, "darwin"), false)
		})

		it("measures the command in bytes, not characters", () => {
			// 400 characters of 3 bytes each: under the limit in characters, over it in bytes
			const command = `echo start\n${"\u20ac".repeat(400)}`
			assert.ok(command.length < MAX_DIRECT_MULTILINE_COMMAND_BYTES)
			assert.equal(shouldRunFromScript(command, ZSH, "darwin"), true)
		})

		it("redirects for every POSIX shell", () => {
			const command = multiLineCommandOfBytes(MAX_DIRECT_MULTILINE_COMMAND_BYTES + 1)
			for (const shellPath of ["/bin/sh", "/bin/bash", "/bin/zsh", "/bin/dash", "/bin/ksh", "/opt/homebrew/bin/bash"]) {
				assert.equal(shouldRunFromScript(command, shellPath, "darwin"), true, shellPath)
			}
		})

		it("never redirects for unknown or non-POSIX shells", () => {
			const command = multiLineCommandOfBytes(MAX_DIRECT_MULTILINE_COMMAND_BYTES + 1)
			for (const shellPath of [undefined, "", "/opt/homebrew/bin/fish", "/usr/local/bin/pwsh", "/usr/local/bin/nu"]) {
				assert.equal(shouldRunFromScript(command, shellPath, "darwin"), false, String(shellPath))
			}
		})

		it("never redirects on other platforms", () => {
			const command = multiLineCommandOfBytes(MAX_DIRECT_MULTILINE_COMMAND_BYTES + 1)
			assert.equal(shouldRunFromScript(command, "/bin/bash", "linux"), false)
			assert.equal(shouldRunFromScript(command, "C:\\Program Files\\Git\\bin\\bash.exe", "win32"), false)
		})
	})

	describe("createCommandScript", () => {
		let tempDir: string

		beforeEach(() => {
			tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "command-script-test-"))
		})

		afterEach(() => {
			fs.rmSync(tempDir, { recursive: true, force: true })
		})

		it("writes the command unchanged, ending with a newline", () => {
			const command = "python3 - <<'PY'\nprint(\"it's $HOME `x` \\\\ done\")\nPY"
			const script = createCommandScript(command, tempDir)
			assert.equal(path.dirname(script.filePath), tempDir)
			assert.equal(fs.readFileSync(script.filePath, "utf8"), `${command}\n`)
		})

		it("does not add a second trailing newline", () => {
			const command = "echo one\necho two\n"
			const script = createCommandScript(command, tempDir)
			assert.equal(fs.readFileSync(script.filePath, "utf8"), command)
		})

		it("creates a different file for every command", () => {
			const first = createCommandScript("echo one\necho two", tempDir)
			const second = createCommandScript("echo one\necho two", tempDir)
			assert.notEqual(first.filePath, second.filePath)
		})

		it("makes the file readable and writable only by its owner", function () {
			if (process.platform === "win32") {
				this.skip()
			}
			const script = createCommandScript("echo one\necho two", tempDir)
			assert.equal(fs.statSync(script.filePath).mode & 0o777, 0o600)
		})

		it("returns a single-line command that sources the quoted file", () => {
			const script = createCommandScript("echo one\necho two", tempDir)
			assert.equal(script.terminalCommand, `. '${script.filePath}'`)
			assert.equal(script.terminalCommand.includes("\n"), false)
		})

		it("quotes a path that contains a single quote and spaces", function () {
			if (process.platform === "win32") {
				this.skip()
			}
			const awkwardDir = path.join(tempDir, "it's a dir")
			fs.mkdirSync(awkwardDir)
			const script = createCommandScript("echo from-script\necho second-line", awkwardDir)
			const output = execFileSync("/bin/sh", ["-c", script.terminalCommand], { encoding: "utf8" })
			assert.equal(output, "from-script\nsecond-line\n")
		})

		it("runs the command in the shell that sources it, keeping its directory and variables", function () {
			if (process.platform === "win32") {
				this.skip()
			}
			const targetDir = fs.realpathSync(tempDir)
			const command = `cd '${targetDir}'\nexport COMMAND_SCRIPT_TEST_VALUE=kept\ncat <<'EOF'\nheredoc $HOME line\nEOF`
			const script = createCommandScript(command, tempDir)
			const output = execFileSync(
				"/bin/sh",
				["-c", `${script.terminalCommand}\necho "$COMMAND_SCRIPT_TEST_VALUE"\npwd -P`],
				{ encoding: "utf8", cwd: os.tmpdir() },
			)
			assert.equal(output, `heredoc $HOME line\nkept\n${targetDir}\n`)
		})

		it("throws if the file cannot be written", () => {
			assert.throws(() => createCommandScript("echo one\necho two", path.join(tempDir, "missing-dir")))
		})
	})

	describe("deleteCommandScript", () => {
		let tempDir: string

		beforeEach(() => {
			tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "command-script-test-"))
		})

		afterEach(() => {
			fs.rmSync(tempDir, { recursive: true, force: true })
		})

		it("deletes the script file", () => {
			const script = createCommandScript("echo one\necho two", tempDir)
			deleteCommandScript(script.filePath)
			assert.equal(fs.existsSync(script.filePath), false)
		})

		it("does not throw if the file is already gone", () => {
			const script = createCommandScript("echo one\necho two", tempDir)
			deleteCommandScript(script.filePath)
			assert.doesNotThrow(() => deleteCommandScript(script.filePath))
		})
	})
})
