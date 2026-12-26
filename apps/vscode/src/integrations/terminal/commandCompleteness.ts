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
	/** The delimiter was quoted (`'EOF'`, `"EOF"` or `\EOF`), so the body is taken literally. */
	quoted: boolean
	/**
	 * The command the heredoc belongs to: the `$( ... )` or backtick substitution it was written in,
	 * or undefined at the top level. Its body starts at the next newline of that same command.
	 */
	owner: ScanContext | undefined
}

interface ParsedHeredocOperator {
	delimiter: string
	stripTabs: boolean
	quoted: boolean
	/** Index of the first character after the delimiter. */
	end: number
}

interface HeredocEnd {
	/** Where scanning of shell syntax resumes. */
	resumeAt: number
	/** Where the body of the next heredoc of the same command starts. */
	nextBodyStart: number
}

/**
 * How the shell decides where a heredoc ends, where shells differ.
 * Measured against zsh 5.9, bash 3.2, dash and ksh93. `sh` can be either bash or dash, so it
 * never gets a rule that would refuse a command one of them runs.
 */
interface HeredocRules {
	/**
	 * Lines joined by a backslash-newline are compared with the delimiter as one line (zsh, bash).
	 * False means the shell is not modelled here, not that it compares the lines separately.
	 */
	joinsContinuedLines: boolean
	/** A line `EOF)` inside `$( ... )` is body text and never ends the heredoc (zsh). */
	delimiterParenIsBodyText: boolean
	/**
	 * A heredoc inside `$( ... )` needs its own delimiter line (zsh, dash, ksh).
	 * False means the shell may end the heredoc where the substitution ends (bash does).
	 */
	commandSubstitutionNeedsDelimiterLine: boolean
}

function getShellName(shellPath: string): string {
	const baseName = shellPath.split(/[\\/]/).pop() ?? ""
	return baseName.toLowerCase().replace(/\.exe$/, "")
}

/**
 * Whether the shell at this path is one of the POSIX shells whose rules this module models.
 */
export function isPosixShell(shellPath: string | undefined): boolean {
	return !!shellPath && POSIX_SHELL_NAMES.has(getShellName(shellPath))
}

function getHeredocRules(shellName: string): HeredocRules {
	return {
		joinsContinuedLines: shellName === "zsh" || shellName === "bash",
		delimiterParenIsBodyText: shellName === "zsh",
		commandSubstitutionNeedsDelimiterLine: shellName === "zsh" || shellName === "dash" || shellName === "ksh",
	}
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
	return scanCommand(command, !SHELLS_WITHOUT_ANSI_C_QUOTING.has(shellName), getHeredocRules(shellName))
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
function parseHeredocOperator(command: string, start: number): ParsedHeredocOperator | undefined {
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
	let quoted = false
	const first = command[index]
	if (first === "'" || first === '"') {
		const close = command.indexOf(first, index + 1)
		if (close === -1) {
			return undefined
		}
		delimiter = command.slice(index + 1, close)
		index = close + 1
		quoted = true
	} else {
		if (first === "\\") {
			index++
			quoted = true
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
	return { delimiter, stripTabs, quoted, end: index }
}

/** True if the line ends with an unescaped backslash, i.e. an odd number of trailing backslashes. */
function endsWithLineContinuation(line: string): boolean {
	let backslashes = 0
	for (let index = line.length - 1; index >= 0 && line[index] === "\\"; index--) {
		backslashes++
	}
	return backslashes % 2 === 1
}

/**
 * Find the backtick that closes a backtick substitution, searching from `start`.
 * Inside backticks a backslash escapes the next character, so an escaped backtick does not close it.
 * Returns -1 if there is none.
 */
function findClosingBacktick(command: string, start: number): number {
	let index = start
	while (index < command.length) {
		if (command[index] === "\\") {
			index += 2
		} else if (command[index] === "`") {
			return index
		} else {
			index++
		}
	}
	return -1
}

/**
 * Find the line that terminates a heredoc body starting at `bodyStart`.
 *
 * `limit` is where the text that can hold the body ends: the closing backtick when the heredoc is
 * written inside a backtick substitution, otherwise the end of the command.
 *
 * Returns where scanning should resume and where the next heredoc body would start, undefined if
 * no terminator line exists, or "ambiguous" if the body contains a form this check cannot model
 * with certainty (the caller then allows the command).
 */
function findHeredocEnd(
	command: string,
	bodyStart: number,
	limit: number,
	heredoc: PendingHeredoc,
	rules: HeredocRules,
): HeredocEnd | "ambiguous" | undefined {
	// `$(cat <<EOF ... EOF)`: shells differ on whether `EOF)` terminates the heredoc. Where it can,
	// it only does so for a heredoc written inside the command substitution that the ")" closes.
	// Anywhere else, and always in zsh, such a line is ordinary body text.
	const allowDelimiterParen = heredoc.owner?.type === "cmdsub" && !rules.delimiterParenIsBodyText
	const classify = (text: string): "exact" | "paren" | undefined => {
		if (text === heredoc.delimiter) {
			return "exact"
		}
		if (allowDelimiterParen && text.startsWith(`${heredoc.delimiter})`)) {
			return "paren"
		}
		return undefined
	}

	let parenCandidate: HeredocEnd | undefined
	// Text of the lines joined so far by backslash-newline, while inside such a group of lines
	let continuedText: string | undefined
	let lineStart = bodyStart
	while (lineStart < limit) {
		const newlineIndex = command.indexOf("\n", lineStart)
		const hasNextLine = newlineIndex !== -1 && newlineIndex < limit
		const lineEnd = hasNextLine ? newlineIndex : limit
		const isTail = continuedText !== undefined
		let contentStart = lineStart
		// zsh and bash strip the tabs of a group of joined lines from its first line only.
		if (heredoc.stripTabs && !(isTail && rules.joinsContinuedLines)) {
			while (contentStart < lineEnd && command[contentStart] === "\t") {
				contentStart++
			}
		}
		const line = command.slice(contentStart, lineEnd)

		// With an unquoted delimiter, zsh and bash join lines that end in a backslash before they
		// look for the delimiter, so `EO\` + `F` terminates the heredoc and `text\` + `EOF` does not.
		// Other shells are not modelled: if such a group could terminate the heredoc, allow the command.
		const continuesOnNextLine = !heredoc.quoted && hasNextLine && endsWithLineContinuation(line)
		if (isTail || continuesOnNextLine) {
			const joined = (continuedText ?? "") + (continuesOnNextLine ? line.slice(0, -1) : line)
			if (!rules.joinsContinuedLines) {
				if ((isTail && classify(line)) || (!continuesOnNextLine && classify(joined))) {
					return "ambiguous"
				}
			} else if (!continuesOnNextLine) {
				const joinedMatch = classify(joined)
				if (joinedMatch === "exact" && !parenCandidate) {
					return { resumeAt: lineEnd, nextBodyStart: lineEnd + 1 }
				}
				if (joinedMatch) {
					// `EO\` + `F)`, or an earlier `EOF)` line that may already have ended the heredoc
					return "ambiguous"
				}
			}
			continuedText = continuesOnNextLine ? joined : undefined
			lineStart = lineEnd + 1
			continue
		}

		const match = classify(line)
		if (match === "exact") {
			// An earlier `EOF)` line may or may not have ended the heredoc already, depending on the shell.
			return parenCandidate ? "ambiguous" : { resumeAt: lineEnd, nextBodyStart: lineEnd + 1 }
		}
		if (match === "paren" && !parenCandidate) {
			parenCandidate = { resumeAt: contentStart + heredoc.delimiter.length, nextBodyStart: lineEnd + 1 }
		}
		lineStart = lineEnd + 1
	}
	// Without an exact delimiter line, the command can only be complete if `EOF)` ended the heredoc.
	return parenCandidate
}

function scanCommand(
	command: string,
	supportsAnsiCQuoting: boolean,
	heredocRules: HeredocRules,
): IncompleteCommandIssue | undefined {
	const length = command.length
	const stack: ScanContext[] = []
	let pendingHeredocs: PendingHeredoc[] = []
	// Last control operator seen outside quotes with nothing but whitespace after it
	let trailingOperator = ""
	let trailingBackslash = false
	let sawDoubleParen = false
	let i = 0

	const hasOpenBacktick = () => stack.some((context) => context.type === "backtick")
	const ownsPendingHeredoc = (context: ScanContext | undefined) =>
		pendingHeredocs.some((heredoc) => heredoc.owner === context)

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
			// A newline starts the bodies of the heredocs of the command it belongs to. A newline
			// inside $( ... ) does not start the body of a heredoc of the enclosing command.
			const ownedHeredocs = pendingHeredocs.filter((heredoc) => heredoc.owner === top)
			if (ownedHeredocs.length > 0) {
				// The text of a backtick substitution ends at its closing backtick, and so does
				// any heredoc body written inside it.
				const backtickClose = hasOpenBacktick() ? findClosingBacktick(command, i) : -1
				const limit = backtickClose === -1 ? length : backtickClose
				let bodyStart = i
				let resumeAt = i
				for (const heredoc of ownedHeredocs) {
					const end = findHeredocEnd(command, bodyStart, limit, heredoc, heredocRules)
					if (end === "ambiguous") {
						return undefined
					}
					if (!end) {
						if (backtickClose !== -1) {
							if (top?.type === "backtick") {
								// Without a delimiter line, the heredocs of a backtick substitution
								// end where the substitution ends.
								resumeAt = backtickClose
								break
							}
							// A heredoc of a $( ... ) inside backticks; not modelled.
							return undefined
						}
						if (top?.type === "backtick") {
							return createIssue("unterminated_backtick")
						}
						if (
							top?.type === "cmdsub" &&
							!heredocRules.commandSubstitutionNeedsDelimiterLine &&
							command.indexOf(")", bodyStart) !== -1
						) {
							// This shell may end the heredoc where the substitution ends; not modelled.
							return undefined
						}
						return createIssue("unterminated_heredoc", heredoc.delimiter)
					}
					resumeAt = end.resumeAt
					bodyStart = end.nextBodyStart
				}
				pendingHeredocs = pendingHeredocs.filter((heredoc) => heredoc.owner !== top)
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
				// The substitution closes before the body of its heredoc starts; not modelled.
				if (ownsPendingHeredoc(top)) {
					return undefined
				}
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
					// The substitution closes before the body of its heredoc starts; not modelled.
					if (ownsPendingHeredoc(top)) {
						return undefined
					}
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
			pendingHeredocs.push({
				delimiter: heredoc.delimiter,
				stripTabs: heredoc.stripTabs,
				quoted: heredoc.quoted,
				owner: top,
			})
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
