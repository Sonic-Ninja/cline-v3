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
		]

		for (const command of unmodelledCommands) {
			it(`allows ${JSON.stringify(command)}`, () => {
				assert.equal(checkCommandCompleteness(command, ZSH), undefined)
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
