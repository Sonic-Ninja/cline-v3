/**
 * Running long multi-line commands from a script file.
 *
 * On macOS, a multi-line command of more than 1,024 bytes is damaged on its way into the
 * VS Code terminal: the text is intact up to byte 1,024 and garbled after it. The shell is
 * then left waiting for more input (e.g. at a `heredoc>` prompt) and the command never
 * completes. Single-line commands of that size were not affected in the cases observed.
 *
 * Such a command is written to a script file instead, and the terminal is sent a short
 * command that sources the file. Sourcing runs the script in the current shell, so `cd`,
 * exported variables and aliases behave as they would for a typed command.
 *
 * Kept free of editor/host imports so it can be unit tested directly.
 */

import { ClineTempManager } from "@services/temp"
import * as fs from "fs"
import * as path from "path"
import { Logger } from "@/shared/services/Logger"
import { isPosixShell } from "./commandCompleteness"

/**
 * Largest multi-line command, in bytes, that is still sent to the terminal directly.
 * Kept below the 1,024 bytes at which damage was observed, to leave a margin.
 */
export const MAX_DIRECT_MULTILINE_COMMAND_BYTES = 1000

export interface CommandScript {
	/** Path of the script file that holds the original command */
	filePath: string
	/** The short command to send to the terminal in place of the original command */
	terminalCommand: string
}

/**
 * Whether a command has to be run from a script file instead of being sent to the terminal directly.
 *
 * @param command The command exactly as it would be sent to the terminal
 * @param shellPath Path of the interactive shell the terminal runs. Unknown and non-POSIX shells are never redirected.
 * @param platform The platform the terminal runs on (defaults to the current one)
 */
export function shouldRunFromScript(
	command: string,
	shellPath: string | undefined,
	platform: NodeJS.Platform = process.platform,
): boolean {
	if (platform !== "darwin" || !isPosixShell(shellPath)) {
		return false
	}
	if (!command.includes("\n")) {
		return false
	}
	return Buffer.byteLength(command, "utf8") > MAX_DIRECT_MULTILINE_COMMAND_BYTES
}

/** Quote a path as a single word for a POSIX shell. */
function quoteForPosixShell(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Write a command to a script file and return the command that sources it.
 *
 * The file is readable and writable only by the current user, because a command can contain secrets.
 *
 * @param command The original command
 * @param tempDir Directory for the script file (defaults to the Cline temp directory, which is cleaned up periodically)
 * @throws If the file cannot be written
 */
export function createCommandScript(command: string, tempDir: string = ClineTempManager.getTempDir()): CommandScript {
	const fileName = `command-${Date.now()}-${Math.random().toString(36).substring(2, 9)}.sh`
	const filePath = path.join(tempDir, fileName)
	const content = command.endsWith("\n") ? command : `${command}\n`
	// "wx" fails if the file already exists, so an existing file is never overwritten or followed
	fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600, flag: "wx" })
	return { filePath, terminalCommand: `. ${quoteForPosixShell(filePath)}` }
}

/**
 * Delete a script file created by createCommandScript(). Never throws.
 */
export function deleteCommandScript(filePath: string): void {
	try {
		fs.unlinkSync(filePath)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			Logger.error(`Failed to delete command script: ${filePath}`, error)
		}
	}
}
