/**
 * Command completeness check.
 *
 * Detects commands a POSIX shell would not run because it is still waiting for more input:
 * an unterminated quote, backtick or $( ... ), an unterminated heredoc, or a trailing
 * backslash, |, && or ||. Sent to a terminal, such a command leaves the shell at a
 * continuation prompt (e.g. `dquote>`) and never completes.
 *
 * This is NOT a shell parser and does not validate syntax. It is biased towards allowing:
 * whenever it meets a construct it cannot model with certainty it returns undefined
 * ("no issue found"), so a valid command should never be rejected. The command is never
 * executed or evaluated, and no process is spawned.
 *
 * Kept free of editor/host imports so it can be used from any host and unit tested directly.
 */

export type IncompleteCommandKind =
	| "unterminated_single_quote"
	| "unterminated_double_quote"
	| "unterminated_backtick"
	| "unterminated_command_substitution"
	| "unterminated_heredoc"
	| "trailing_backslash"
	| "trailing_operator"

export interface IncompleteCommandIssue {
	kind: IncompleteCommandKind
	/** One-sentence description of what is incomplete. */
	message: string
}

/** Shells whose quoting and continuation rules this check models. */
const POSIX_SHELL_NAMES = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash"])

/** Shells where $'...' may not be ANSI-C quoting, so its escapes cannot be modelled. */
const SHELLS_WITHOUT_ANSI_C_QUOTING = new Set(["sh", "dash", "ash"])

type ScanContext = { type: "double" } | { type: "backtick" } | { type: "param" } | { type: "cmdsub"; parenDepth: number }

interface PendingHeredoc {
	delimiter: string
	/** `<<-` strips leading tabs from the body and the terminator line. */
	stripTabs: boolean
}

function getShellName(shellPath: string): string {
	const baseName = shellPath.split(/[\\/]/).pop() ?? ""
	return baseName.toLowerCase().replace(/\.exe$/, "")
}

/**
 * Check whether a command is complete enough for the shell to run it.
 *
 * @param command The exact command text that will be sent to the shell
 * @param shellPath Path or name of the shell that will run it. Unknown and non-POSIX shells are not checked.
 * @returns The first definite issue found, or undefined if the command looks complete or cannot be modelled
 */
export function checkCommandCompleteness(command: string, shellPath: string | undefined): IncompleteCommandIssue | undefined {
	if (!shellPath) {
		return undefined
	}
	const shellName = getShellName(shellPath)
	if (!POSIX_SHELL_NAMES.has(shellName)) {
		return undefined
	}
	// The patterns of a `case` statement contain unbalanced ")", which this scanner does not model.
	if (/\besac\b/.test(command)) {
		return undefined
	}
	return scanCommand(command, !SHELLS_WITHOUT_ANSI_C_QUOTING.has(shellName))
}

/**
 * Format an issue as the tool error returned to the model in place of running the command.
 */
export function formatIncompleteCommandError(issue: IncompleteCommandIssue): string {
	return (
		`The command was not executed because it is incomplete: ${issue.message} ` +
		"The shell would wait for more input instead of running it. Fix the command and submit it again."
	)
}

function createIssue(kind: IncompleteCommandKind, detail?: string): IncompleteCommandIssue {
	switch (kind) {
		case "unterminated_single_quote":
			return { kind, message: "it contains a single quote (') that is never closed." }
		case "unterminated_double_quote":
			return { kind, message: 'it contains a double quote (") that is never closed.' }
		case "unterminated_backtick":
			return { kind, message: "it contains a backtick (`) command substitution that is never closed." }
		case "unterminated_command_substitution":
			return { kind, message: "it contains a $( command substitution that is never closed with )." }
		case "unterminated_heredoc":
			return {
				kind,
				message: `the heredoc is never terminated: no line consists of exactly the delimiter ${detail}.`,
			}
		case "trailing_backslash":
			return { kind, message: "it ends with a backslash, which continues the command onto a next line that is missing." }
		case "trailing_operator":
			return { kind, message: `it ends with the operator ${detail}, which needs another command after it.` }
	}
}

/**
 * Parse the delimiter that follows a `<<` operator.
 * Returns undefined for forms this check does not model (the caller then allows the command).
 */
function parseHeredocOperator(command: string, start: number): (PendingHeredoc & { end: number }) | undefined {
	let index = start
	let stripTabs = false
	if (command[index] === "-") {
		stripTabs = true
		index++
	}
	while (command[index] === " " || command[index] === "\t") {
		index++
	}

	let delimiter: string
	const first = command[index]
	if (first === "'" || first === '"') {
		const close = command.indexOf(first, index + 1)
		if (close === -1) {
			return undefined
		}
		delimiter = command.slice(index + 1, close)
		index = close + 1
	} else {
		if (first === "\\") {
			index++
		}
		const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(command.slice(index))
		if (!match) {
			// e.g. a digit: more likely an arithmetic shift than a heredoc
			return undefined
		}
		delimiter = match[0]
		index += delimiter.length
	}

	if (!delimiter || /[\n\\$`]/.test(delimiter)) {
		return undefined
	}
	// Anything glued onto the delimiter (e.g. E"O"F) is a form this check does not model.
	const after = command[index]
	if (after !== undefined && !/[\s;|&)<>]/.test(after)) {
		return undefined
	}
	return { delimiter, stripTabs, end: index }
}

/**
 * Find the line that terminates a heredoc body starting at `bodyStart`.
 * Returns where scanning should resume and where the next heredoc body would start,
 * or undefined if no terminator line exists.
 */
function findHeredocEnd(
	command: string,
	bodyStart: number,
	heredoc: PendingHeredoc,
): { resumeAt: number; nextBodyStart: number } | undefined {
	let lineStart = bodyStart
	while (lineStart < command.length) {
		let lineEnd = command.indexOf("\n", lineStart)
		if (lineEnd === -1) {
			lineEnd = command.length
		}
		let contentStart = lineStart
		if (heredoc.stripTabs) {
			while (contentStart < lineEnd && command[contentStart] === "\t") {
				contentStart++
			}
		}
		const line = command.slice(contentStart, lineEnd)
		if (line === heredoc.delimiter) {
			return { resumeAt: lineEnd, nextBodyStart: lineEnd + 1 }
		}
		// `$(cat <<EOF ... EOF)`: shells differ on whether this terminates the heredoc, so accept it.
		if (line.startsWith(`${heredoc.delimiter})`)) {
			return { resumeAt: contentStart + heredoc.delimiter.length, nextBodyStart: lineEnd + 1 }
		}
		lineStart = lineEnd + 1
	}
	return undefined
}

function scanCommand(command: string, supportsAnsiCQuoting: boolean): IncompleteCommandIssue | undefined {
	const length = command.length
	const stack: ScanContext[] = []
	const pendingHeredocs: PendingHeredoc[] = []
	// Last control operator seen outside quotes with nothing but whitespace after it
	let trailingOperator = ""
	let trailingBackslash = false
	let sawDoubleParen = false
	let i = 0

	const hasOpenBacktick = () => stack.some((context) => context.type === "backtick")

	while (i < length) {
		const ch = command[i]
		const next = command[i + 1]
		const top = stack[stack.length - 1]

		// ---- Inside "..." ----
		if (top?.type === "double") {
			if (ch === "\\") {
				i += 2
			} else if (ch === '"') {
				stack.pop()
				i++
			} else if (ch === "`") {
				// A backtick substitution ends at the next backtick even inside quotes; not modelled.
				if (hasOpenBacktick()) {
					return undefined
				}
				stack.push({ type: "backtick" })
				i++
			} else if (ch === "$" && next === "(") {
				stack.push({ type: "cmdsub", parenDepth: 0 })
				i += 2
			} else if (ch === "$" && next === "{") {
				stack.push({ type: "param" })
				i += 2
			} else {
				i++
			}
			continue
		}

		// ---- Inside ${...} ----
		if (top?.type === "param") {
			if (ch === "\\") {
				i += 2
			} else if (ch === "}") {
				stack.pop()
				i++
			} else if (ch === "'" || ch === '"' || ch === "`") {
				// Quoting rules inside parameter expansion differ between shells and operators.
				return undefined
			} else if (ch === "$" && next === "(") {
				stack.push({ type: "cmdsub", parenDepth: 0 })
				i += 2
			} else if (ch === "$" && next === "{") {
				stack.push({ type: "param" })
				i += 2
			} else {
				i++
			}
			continue
		}

		// ---- Unquoted: top level, inside $( ... ) or inside ` ... ` ----
		if (ch === "\\") {
			if (next === undefined || (next === "\n" && i + 2 >= length)) {
				trailingBackslash = true
			}
			if (next !== "\n") {
				// An escaped character is part of a word. A line continuation is not.
				trailingOperator = ""
			}
			i += 2
			continue
		}

		if (ch === "\n") {
			i++
			if (pendingHeredocs.length > 0) {
				let bodyStart = i
				let resumeAt = i
				for (const heredoc of pendingHeredocs) {
					const end = findHeredocEnd(command, bodyStart, heredoc)
					if (!end) {
						return createIssue("unterminated_heredoc", heredoc.delimiter)
					}
					resumeAt = end.resumeAt
					bodyStart = end.nextBodyStart
				}
				pendingHeredocs.length = 0
				i = resumeAt
			}
			continue
		}

		if (ch === " " || ch === "\t" || ch === "\r") {
			i++
			continue
		}

		if (ch === "#") {
			const previous = i > 0 ? command[i - 1] : undefined
			if (previous === undefined || /[\s;&|()]/.test(previous)) {
				// Start of a comment in bash, but not in an interactive zsh by default, so the
				// meaning of any quote after it depends on the shell and its options.
				return undefined
			}
		}

		if (ch === "'") {
			const close = command.indexOf("'", i + 1)
			if (close === -1) {
				return createIssue("unterminated_single_quote")
			}
			if (hasOpenBacktick() && command.slice(i + 1, close).includes("`")) {
				return undefined
			}
			trailingOperator = ""
			i = close + 1
			continue
		}

		if (ch === "$" && next === "'") {
			if (!supportsAnsiCQuoting) {
				return undefined
			}
			let j = i + 2
			while (j < length && command[j] !== "'") {
				j += command[j] === "\\" ? 2 : 1
			}
			if (j >= length) {
				return createIssue("unterminated_single_quote")
			}
			trailingOperator = ""
			i = j + 1
			continue
		}

		if (ch === '"') {
			stack.push({ type: "double" })
			trailingOperator = ""
			i++
			continue
		}

		if (ch === "`") {
			if (top?.type === "backtick") {
				stack.pop()
			} else if (hasOpenBacktick()) {
				return undefined
			} else {
				stack.push({ type: "backtick" })
			}
			trailingOperator = ""
			i++
			continue
		}

		if (ch === "$" && next === "(") {
			stack.push({ type: "cmdsub", parenDepth: 0 })
			trailingOperator = ""
			i += 2
			continue
		}

		if (ch === "$" && next === "{") {
			stack.push({ type: "param" })
			trailingOperator = ""
			i += 2
			continue
		}

		if (ch === "(") {
			if (next === "(" || command[i - 1] === "(") {
				sawDoubleParen = true
			}
			if (top?.type === "cmdsub") {
				top.parenDepth++
			}
			trailingOperator = ""
			i++
			continue
		}

		if (ch === ")") {
			if (top?.type === "cmdsub") {
				if (top.parenDepth > 0) {
					top.parenDepth--
				} else {
					stack.pop()
				}
			}
			trailingOperator = ""
			i++
			continue
		}

		if (ch === "<" && next === "<") {
			if (command[i + 2] === "<") {
				// Here-string: the word after it is scanned normally
				trailingOperator = ""
				i += 3
				continue
			}
			if (sawDoubleParen) {
				// Inside arithmetic, << is a shift. Cannot tell the two apart reliably.
				return undefined
			}
			const heredoc = parseHeredocOperator(command, i + 2)
			if (!heredoc) {
				return undefined
			}
			pendingHeredocs.push({ delimiter: heredoc.delimiter, stripTabs: heredoc.stripTabs })
			trailingOperator = ""
			i = heredoc.end
			continue
		}

		if (ch === ">" && next === "|") {
			// Redirection that overrides noclobber, not a pipe
			trailingOperator = ""
			i += 2
			continue
		}

		if (ch === "|") {
			if (next === "|") {
				trailingOperator = "||"
				i += 2
			} else if (next === "&") {
				// |& is a pipe in bash/zsh but not in every POSIX shell
				trailingOperator = ""
				i += 2
			} else {
				trailingOperator = "|"
				i++
			}
			continue
		}

		if (ch === "&") {
			if (next === "&") {
				trailingOperator = "&&"
				i += 2
			} else if (next === "|" || next === "!") {
				// zsh: run in the background and disown
				trailingOperator = ""
				i += 2
			} else {
				trailingOperator = ""
				i++
			}
			continue
		}

		// Any other character is part of a word or another operator
		trailingOperator = ""
		i++
	}

	if (stack.some((context) => context.type === "param")) {
		return undefined
	}

	const innermost = stack[stack.length - 1]
	if (innermost) {
		switch (innermost.type) {
			case "double":
				return createIssue("unterminated_double_quote")
			case "backtick":
				return createIssue("unterminated_backtick")
			case "cmdsub":
				return createIssue("unterminated_command_substitution")
		}
	}

	if (pendingHeredocs.length > 0) {
		return createIssue("unterminated_heredoc", pendingHeredocs[0].delimiter)
	}
	if (trailingBackslash) {
		return createIssue("trailing_backslash")
	}
	if (trailingOperator) {
		return createIssue("trailing_operator", trailingOperator)
	}
	return undefined
}
