import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const extension = path.join(root, "apps/vscode")
const manifest = JSON.parse(fs.readFileSync(path.join(extension, "package.json"), "utf8"))
if (manifest.publisher !== "sonic-ninja" || manifest.name !== "cline-legacy") {
	throw new Error("Refusing to package the legacy fork with the upstream extension identity")
}
const artifacts = path.join(root, "artifacts")
fs.mkdirSync(artifacts, { recursive: true })
const vsce = path.join(extension, "node_modules/@vscode/vsce/vsce")
if (!fs.existsSync(vsce)) throw new Error("Install extension dependencies with npm run setup first")
const result = spawnSync(process.execPath, [vsce, "package", "--no-dependencies", "--allow-package-secrets", "sendgrid", "--out", path.join(artifacts, `cline-legacy-${manifest.version}.vsix`)], {
	cwd: extension,
	stdio: "inherit",
	env: process.env,
})
if (result.error) throw result.error
process.exit(result.status ?? 1)
