import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import path from "node:path"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const npm = process.platform === "win32" ? "npm.cmd" : "npm"
for (const directory of ["apps/vscode", "apps/vscode/webview-ui", "apps/cli"]) {
	const result = spawnSync(npm, ["ci", "--no-audit", "--no-fund"], {
		cwd: path.join(root, directory),
		stdio: "inherit",
		env: process.env,
		shell: process.platform === "win32",
	})
	if (result.error) throw result.error
	if (result.status !== 0) process.exit(result.status ?? 1)
}

// Install repository hooks from the monorepo root, where .git is located.
// Running the extension package's prepare hook from apps/vscode cannot do this.
const hooks = spawnSync(process.execPath, [path.join(root, "apps/vscode/node_modules/husky/bin.js")], {
	cwd: root,
	stdio: "inherit",
	env: process.env,
})
if (hooks.error) throw hooks.error
if (hooks.status !== 0) process.exit(hooks.status ?? 1)
