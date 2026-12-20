/**
 * A deliberately small automatic path for literal, read-only shell commands.
 * Anything outside this grammar needs approval, including build/test commands
 * (which can run arbitrary project code) and git (which can run configured helpers).
 * This is not a shell sandbox: executable resolution still belongs to the user's
 * shell. Explicit unrestricted approval modes remain separate from this policy.
 */
export function isReadOnlyCommand(command: string): boolean {
	// Reject shell syntax even inside quotes rather than guessing which shell's
	// quoting/expansion rules apply. Also reject control characters except spaces/tabs.
	// biome-ignore lint/suspicious/noControlCharactersInRegex: Control characters must not enter the automatic shell path.
	if (/[;&|<>`$\\(){}[\]*?!~#%^\r\n\x00-\x08\x0b-\x1f\x7f]|[^\S \t]/.test(command)) {
		return false
	}

	const tokens: string[] = []
	const trimmed = command.trim()
	const literal = /(?:"[^"]*"|'[^']*'|[^\s"']+)(?:\s+|$)/gy
	let offset = 0
	while (offset < trimmed.length) {
		literal.lastIndex = offset
		const match = literal.exec(trimmed)
		if (!match) return false
		const token = match[0].trim()
		tokens.push(token.startsWith('"') || token.startsWith("'") ? token.slice(1, -1) : token)
		offset = literal.lastIndex
	}

	const [executable, ...args] = tokens
	if (executable === "pwd") return args.length === 0 || (args.length === 1 && /^-[LP]$/.test(args[0]))

	const flags: Record<string, RegExp> = {
		ls: /^-[aAbBcCdFfghiklLmnopqQrRsStuUvwx1]+$/,
		cat: /^-[AbEenstTuv]+$/,
		head: /^-[qv]+$/,
		tail: /^-[qv]+$/,
		wc: /^-[clmwL]+$/,
	}
	if (!Object.hasOwn(flags, executable)) return false

	let operands = 0
	let optionsEnded = false
	for (let index = 0; index < args.length; index++) {
		const arg = args[index]
		if (!optionsEnded && arg === "--") {
			optionsEnded = true
		} else if (!optionsEnded && arg.startsWith("-")) {
			if ((executable === "head" || executable === "tail") && /^-(n|c)\d+$/.test(arg)) continue
			if ((executable === "head" || executable === "tail") && /^(-[nc]|--lines|--bytes)$/.test(arg)) {
				if (!/^\d+$/.test(args[++index] ?? "")) return false
			} else if (!flags[executable].test(arg)) {
				return false
			}
		} else {
			// Avoid stdin-dependent commands and empty operands. Commands with no
			// file operand (except ls/pwd) are intentionally left for manual approval.
			if (!arg || arg === "-") return false
			operands++
		}
	}
	return executable === "ls" || operands > 0
}
