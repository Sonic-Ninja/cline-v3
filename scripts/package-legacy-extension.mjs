import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const extension = path.join(root, "apps/vscode")
const manifest = JSON.parse(fs.readFileSync(path.join(extension, "package.json"), "utf8"))
// EverCline identity guard: the packaged extension must carry the maintained
// EverCline identity and must never ship under the official Cline identity
// (publisher saoudrizwan / name claude-dev or cline-nightly).
if (manifest.publisher === "saoudrizwan" || manifest.name === "claude-dev" || manifest.name === "cline-nightly") {
	throw new Error("Refusing to package with the official Cline extension identity")
}
if (manifest.publisher !== "sonic-web-dev" || manifest.name !== "evercline") {
	throw new Error("Refusing to package with an unexpected identity; expected sonic-web-dev.evercline")
}
const artifacts = path.join(root, "artifacts")
fs.mkdirSync(artifacts, { recursive: true })
const vsce = path.join(extension, "node_modules/@vscode/vsce/vsce")
if (!fs.existsSync(vsce)) throw new Error("Install extension dependencies with npm run setup first")
const result = spawnSync(
	process.execPath,
	[
		vsce,
		"package",
		"--no-dependencies",
		"--allow-package-secrets",
		"sendgrid",
		"--out",
		path.join(artifacts, `evercline-${manifest.version}.vsix`),
	],
	{
		cwd: extension,
		stdio: "inherit",
		env: process.env,
	},
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
