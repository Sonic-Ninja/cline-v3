import assert from "node:assert/strict"
import { describe, it } from "mocha"
import { checkCommandCompleteness, formatIncompleteCommandError, type IncompleteCommandKind } from "../commandCompleteness"

const ZSH = "/bin/zsh"

function kindOf(command: string, shellPath: string | undefined = ZSH): IncompleteCommandKind | undefined {
	return checkCommandCompleteness(command, shellPath)?.kind
}

describe("command completeness check", () => {
	describe("commands the shell would wait on", () => {
		const incompleteCommands: Array<[string, IncompleteCommandKind]> = [
			['git commit -m "Fix terminal execution', "unterminated_double_quote"],
			['echo "today is $(date)', "unterminated_double_quote"],
			["echo 'hello", "unterminated_single_quote"],
			["echo \"done\" 'oops", "unterminated_single_quote"],
			["echo $'it\\'s", "unterminated_single_quote"],
			["echo $(date", "unterminated_command_substitution"],
			["echo `date", "unterminated_backtick"],
			["cat <<EOF", "unterminated_heredoc"],
			["cat <<EOF\nhello", "unterminated_heredoc"],
			["cat <<'EOF'\nhello\nEOF2", "unterminated_heredoc"],
			// At the top level a line that only starts with the delimiter is body text
			["cat <<EOF\nhello\nEOF)", "unterminated_heredoc"],
			// A quoted delimiter keeps the body literal, so the lines are not joined
			["cat <<'EOF'\nEO\\\nF", "unterminated_heredoc"],
			// Joined lines that cannot form the delimiter do not terminate the heredoc
			["cat <<EOF\nhello\\\nworld", "unterminated_heredoc"],
			// zsh joins a line ending in a backslash with the next one before it looks for the delimiter
			["cat <<EOF\nhello\\\nEOF", "unterminated_heredoc"],
			["cat <<EOF\nEOF\\\nfoo", "unterminated_heredoc"],
			// With <<- the tabs of a group of joined lines are stripped from its first line only
			["cat <<-EOF\n\thello\\\n\tEOF", "unterminated_heredoc"],
			["cat <<-EOF\n\thello\n\tEO\\\n\tF", "unterminated_heredoc"],
			// In zsh a heredoc inside $( ... ) needs its own delimiter line
			['echo "$(cat <<EOF\nhi\n)"', "unterminated_heredoc"],
			["echo $(cat <<EOF\nhi\n)", "unterminated_heredoc"],
			["echo $(cat <<EOF\nhi", "unterminated_heredoc"],
			// In zsh a line "EOF)" is body text, so it does not end the heredoc
			["echo $(cat <<EOF\nhi\nEOF)", "unterminated_heredoc"],
			['echo "$(cat <<EOF\nhi\nEOF)"', "unterminated_heredoc"],
			["echo $(cat <<'EOF'\nhi\nEOF)", "unterminated_heredoc"],
			// A heredoc does not close the backtick substitution it is written in
			["echo `cat <<EOF\nhi", "unterminated_backtick"],
			["echo `cat <<EOF\nhi\nEOF", "unterminated_backtick"],
			["npm test &&", "trailing_operator"],
			["npm test && ", "trailing_operator"],
			["ls |", "trailing_operator"],
			["ls ||\n", "trailing_operator"],
			["echo hi \\", "trailing_backslash"],
			["echo hi \\\n", "trailing_backslash"],
		]

		for (const [command, expectedKind] of incompleteCommands) {
			it(`reports ${expectedKind} for ${JSON.stringify(command)}`, () => {
				assert.equal(kindOf(command), expectedKind)
			})
		}
	})

	describe("complete commands are never rejected", () => {
		const completeCommands = [
			"ls -la",
			'git commit -m "Fix terminal execution"',
			'git commit -m "line one\nline two"',
			'echo "it\'s fine"',
			"echo 'say \"hi\"'",
			'echo "escaped \\" quote"',
			'echo "price: \\$5"',
			"echo it\\'s",
			"echo $'it\\'s'",
			'echo "$(date)"',
			'echo "$(echo "nested")"',
			"echo `date`",
			"cat <<EOF\nhello\nEOF",
			"cat <<EOF > out.txt\nhello\nEOF",
			"cat <<'EOF'\nit's \"raw\nEOF",
			"cat <<-EOF\n\thello\n\tEOF",
			"cat <<A <<B\na\nA\nb\nB",
			"echo $(cat <<EOF\nhi\nEOF\n)",
			"echo `cat <<EOF\nhi\nEOF\n`",
			// A heredoc inside backticks ends at the closing backtick, with or without a delimiter line
			"echo `cat <<EOF\nhi\nEOF`",
			"echo `cat <<EOF\nhi\n`",
			'echo "`cat <<EOF\nhi\nEOF`"',
			"echo `cat <<EOF\nhi\n`\nEOF",
			"echo `cat <<A <<B\na\n`",
			// A line that starts with the delimiter is body text; its quote is not shell syntax
			"cat <<'EOF'\nEOF) \"\nEOF",
			// With a quoted delimiter a trailing backslash in the body is literal
			"cat <<'EOF'\nhello\\\nEOF",
			// zsh joins lines ending in a backslash before it looks for the delimiter
			"cat <<EOF\nhello\nEO\\\nF",
			"cat <<EOF\nhello\nE\\\nO\\\nF",
			"cat <<EOF\nhello\nEO\\\nF\necho done",
			"cat <<-EOF\n\thello\n\tEO\\\nF",
			"echo $(cat <<EOF\nhi\nEO\\\nF\n)",
			// The joined line is not the delimiter, but the line after it is
			"cat <<EOF\nhello\\\nEOF\nEOF",
			// Two backslashes are an escaped backslash, not a line continuation
			"cat <<EOF\nhello\\\\\nEOF",
			// In zsh the "EOF)" line is body text and the exact delimiter line ends the heredoc
			'echo $(cat <<EOF\nEOF) "\nEOF\n)',
			// A newline inside $( ... ) does not start the heredoc of the enclosing command
			"printf <<EOF '%s\\n' \"$(\necho hello\n)\"\nignored\nEOF",
			// Heredocs of the outer command and of a command substitution are separate
			"cat <<OUTER >\"$(cat <<INNER\nout.txt\nINNER\n)\"\nouter\nOUTER",
			'cat <<< "hello"',
			"npm test && npm run build",
			"ls | grep foo",
			"false || true",
			"npm run dev &",
			"echo foo \\\n  bar",
			"echo a >| file.txt",
			"echo $((1 << 2))",
			'for f in *; do echo "$f"; done',
			"curl -d '{\"a\": \"b\"}' https://example.com",
			"python -c \"print('hi')\"",
			"jq '.items[] | select(.a == \"b\")' file.json",
			'find . -name "*.ts" -exec grep -l "foo" {} \\;',
			'echo "# not a comment"',
		]

		for (const command of completeCommands) {
			it(`allows ${JSON.stringify(command)}`, () => {
				assert.equal(checkCommandCompleteness(command, ZSH), undefined)
			})
		}
	})

	describe("constructs it does not model are allowed", () => {
		const unmodelledCommands = [
			// Comment handling differs between bash and interactive zsh
			"echo hi # it's a comment",
			// case patterns contain unbalanced parentheses
			"case \"$x\" in a) echo 'hi ;; esac",
			// Quoting inside ${...} differs between shells and operators
			"echo \"${x:-'a}\"",
			// A command substitution closed before the body of its heredoc starts
			"echo $(cat <<EOF) \nhi\nEOF",
			// A heredoc of a $( ... ) inside backticks that has no delimiter line (a syntax error in zsh)
			"echo `echo $(cat <<EOF\nhi\nEOF)`",
			"echo `echo $(cat <<EOF\nhi\n)`",
		]

		for (const command of unmodelledCommands) {
			it(`allows ${JSON.stringify(command)}`, () => {
				assert.equal(checkCommandCompleteness(command, ZSH), undefined)
			})
		}
	})

	// Expected results measured with `<shell> -n` on zsh 5.9, bash 3.2, dash and ksh93.
	describe("heredoc rules that differ between shells", () => {
		const BASH = "/bin/bash"
		const SH = "/bin/sh"
		const DASH = "/bin/dash"
		const KSH = "/bin/ksh"

		const cases: Array<[string, string, IncompleteCommandKind | undefined]> = [
			// bash ends a heredoc inside $( ... ) at an "EOF)" line, or where the substitution ends
			["echo $(cat <<EOF\nhi\nEOF)", BASH, undefined],
			['echo "$(cat <<EOF\nhi\nEOF)"', BASH, undefined],
			["echo $(cat <<EOF\nhi\n)", BASH, undefined],
			['echo "$(cat <<EOF\nhi\n)"', BASH, undefined],
			// ... but not when the substitution is never closed
			["echo $(cat <<EOF\nhi", BASH, "unterminated_heredoc"],
			// bash joins lines ending in a backslash the same way as zsh
			["cat <<EOF\nhello\\\nEOF", BASH, "unterminated_heredoc"],
			["cat <<EOF\nhello\nEO\\\nF", BASH, undefined],
			["cat <<-EOF\n\thello\n\tEO\\\n\tF", BASH, "unterminated_heredoc"],
			["cat <<-EOF\n\thello\n\tEO\\\nF", BASH, undefined],
			// Shells differ on whether the first "EOF)" line already ended the heredoc; not modelled for bash
			['echo $(cat <<EOF\nEOF) "\nEOF\n)', BASH, undefined],
			// sh may be bash or dash, so it is never refused where those two differ
			["echo $(cat <<EOF\nhi\nEOF)", SH, undefined],
			['echo "$(cat <<EOF\nhi\n)"', SH, undefined],
			["cat <<EOF\nhello\\\nEOF", SH, undefined],
			["cat <<EOF\nhello\nEO\\\nF", SH, undefined],
			// dash and ksh need a delimiter line inside $( ... ), like zsh
			['echo "$(cat <<EOF\nhi\n)"', DASH, "unterminated_heredoc"],
			['echo "$(cat <<EOF\nhi\n)"', KSH, "unterminated_heredoc"],
			// Joined lines are not modelled for dash and ksh
			["cat <<EOF\nhello\\\nEOF", DASH, undefined],
			["cat <<EOF\nhello\nEO\\\nF", KSH, undefined],
			// A heredoc inside backticks ends at the closing backtick in every shell
			["echo `cat <<EOF\nhi\nEOF`", BASH, undefined],
			["echo `cat <<EOF\nhi\n`", SH, undefined],
			["echo `cat <<EOF\nhi\n`", DASH, undefined],
		]

		for (const [command, shellPath, expectedKind] of cases) {
			const outcome = expectedKind ? `reports ${expectedKind}` : "allows"
			it(`${outcome} for ${JSON.stringify(command)} in ${shellPath}`, () => {
				assert.equal(kindOf(command, shellPath), expectedKind)
			})
		}
	})

	describe("shell selection", () => {
		const unclosedQuote = 'echo "unclosed'

		for (const shellPath of ["/bin/zsh", "/bin/bash", "/bin/sh", "/usr/bin/dash", "C:\\Program Files\\Git\\bin\\bash.exe"]) {
			it(`checks commands for ${shellPath}`, () => {
				assert.equal(kindOf(unclosedQuote, shellPath), "unterminated_double_quote")
			})
		}

		for (const shellPath of [
			undefined,
			"",
			"/usr/bin/fish",
			"C:\\Program Files\\PowerShell\\7\\pwsh.exe",
			"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
			"C:\\Windows\\System32\\cmd.exe",
		]) {
			it(`does not check commands for ${JSON.stringify(shellPath)}`, () => {
				assert.equal(checkCommandCompleteness(unclosedQuote, shellPath), undefined)
			})
		}

		it("does not model $'...' for shells without ANSI-C quoting", () => {
			assert.equal(checkCommandCompleteness("echo $'a", "/bin/sh"), undefined)
			assert.equal(kindOf("echo $'a", "/bin/bash"), "unterminated_single_quote")
		})
	})

	describe("error message for the model", () => {
		it("says the command was not executed and what to fix", () => {
			const issue = checkCommandCompleteness('git commit -m "oops', ZSH)
			assert.ok(issue)
			const message = formatIncompleteCommandError(issue)
			assert.match(message, /was not executed/)
			assert.match(message, /double quote/)
			assert.match(message, /Fix the command and submit it again/)
		})

		it("names the missing heredoc delimiter", () => {
			const issue = checkCommandCompleteness("cat <<END_OF_FILE\nhello", ZSH)
			assert.ok(issue)
			assert.match(issue.message, /END_OF_FILE/)
		})

		it("names the trailing operator", () => {
			const issue = checkCommandCompleteness("npm test &&", ZSH)
			assert.ok(issue)
			assert.match(issue.message, /&&/)
		})
	})
})
