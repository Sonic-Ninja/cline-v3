import assert from "node:assert/strict"
import { describe, it } from "mocha"
import { isReadOnlyCommand } from "../CommandApprovalPolicy"

describe("literal read-only command policy", () => {
	for (const command of [
		"pwd",
		"pwd -P",
		"ls -la src",
		"ls",
		"cat -n 'file name.txt'",
		'head -n 20 "a file.txt"',
		"tail -c20 file.txt",
		"wc -l -- -filename",
	]) {
		it(`allows the documented read-only command ${command}`, () => assert.equal(isReadOnlyCommand(command), true))
	}
	for (const command of [
		"",
		" ",
		"cat",
		"cat -",
		"cat ''",
		"LS",
		"/bin/ls",
		"env ls",
		"sudo ls",
		"git status",
		"git diff",
		"npm test",
		"find . -exec touch file ;",
		"sed -i s/a/b/ file",
		"rg --pre script pattern",
		"ls --unknown-option",
		"tail -f file",
		"ls; touch file",
		"ls && touch file",
		"ls || touch file",
		"ls | sh",
		"ls > file",
		"ls\ntouch file",
		"ls\rfile",
		"ls $(touch file)",
		"ls `touch file`",
		"ls $HOME",
		"ls %TEMP%",
		"ls !TEMP!",
		"ls ^& touch file",
		"ls <(touch file)",
		"ls *",
		"ls #comment",
		'ls "$(touch file)"',
		"ls 'a; touch file'",
		"ls'evil'",
		'ls"evil"',
		"ls un'closed",
		"ls 'unclosed",
		"head -n bad file",
		"head -n",
		"pwd file",
		"ls \\path",
		"ls \u0000file",
		"ls\u00a0file",
		"\ufeffls",
	]) {
		it(`requires approval for syntax or behavior it cannot classify: ${JSON.stringify(command)}`, () =>
			assert.equal(isReadOnlyCommand(command), false))
	}
})
