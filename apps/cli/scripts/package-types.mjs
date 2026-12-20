import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const sourceRoot = path.join(packageRoot, "src")
const dist = path.join(packageRoot, "dist")
const emittedRoot = path.join(dist, "types", "cli", "src")
const diagnosticHost = {
	getCanonicalFileName: (file) => file,
	getCurrentDirectory: () => packageRoot,
	getNewLine: () => "\n",
}

function checkDiagnostics(diagnostics) {
	if (diagnostics.length) {
		throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, diagnosticHost))
	}
}

// Never leave a stale declaration entrypoint after a failed build.
await Promise.all([
	fs.rm(path.join(dist, "types"), { recursive: true, force: true }),
	fs.rm(path.join(dist, "agent"), { recursive: true, force: true }),
	fs.rm(path.join(dist, "lib.d.ts"), { force: true }),
])

const configPath = path.join(packageRoot, "tsconfig.lib.json")
const config = ts.readConfigFile(configPath, ts.sys.readFile)
checkDiagnostics(config.error ? [config.error] : [])
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, packageRoot, undefined, configPath)
checkDiagnostics(parsed.errors)
const program = ts.createProgram(parsed.fileNames, parsed.options)

// Check the complete SDK and shared implementation. Emit only the declarations
// reachable from the public entrypoint: internal generated protobuf services
// are runtime implementation details and are not part of the SDK type surface.
checkDiagnostics([
	...program.getOptionsDiagnostics(),
	...program.getGlobalDiagnostics(),
	...program.getSyntacticDiagnostics(),
	...program.getSemanticDiagnostics(),
])

const declarations = new Map()
function emitDeclaration(relativePath) {
	if (declarations.has(relativePath)) return
	const sourcePath = path.resolve(sourceRoot, relativePath.replace(/\.d\.ts$/, ".ts"))
	if (!sourcePath.startsWith(`${sourceRoot}${path.sep}`)) {
		throw new Error(`Public SDK declarations reference internal source: ${relativePath}`)
	}
	const sourceFile = program.getSourceFile(sourcePath)
	if (!sourceFile) throw new Error(`Missing public SDK source: ${sourcePath}`)
	checkDiagnostics(program.getDeclarationDiagnostics(sourceFile))
	let content
	const result = program.emit(sourceFile, (outputPath, text) => {
		if (path.resolve(outputPath) === path.resolve(emittedRoot, relativePath)) content = text
	}, undefined, true)
	checkDiagnostics(result.diagnostics)
	if (result.emitSkipped || content === undefined) {
		throw new Error(`Failed to emit public SDK declaration: ${relativePath}`)
	}
	declarations.set(relativePath, content)
	const ast = ts.createSourceFile(relativePath, content, ts.ScriptTarget.Latest, true)
	const references = []
	function inspect(node) {
		if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
			references.push(node.moduleSpecifier.text)
		}
		if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
			references.push(node.argument.literal.text)
		}
		ts.forEachChild(node, inspect)
	}
	inspect(ast)
	for (const reference of references) {
		if (/^@(?:\/|core\/|shared\/|hosts\/|services\/|integrations\/|generated\/|utils\/|api\/|packages\/)/.test(reference)) {
			throw new Error(`Public SDK declarations leak an internal alias: ${reference}`)
		}
		if (reference.startsWith(".")) {
			emitDeclaration(path.join(path.dirname(relativePath), reference.replace(/\.js$/, "") + ".d.ts"))
		}
	}
}

emitDeclaration("exports.d.ts")
for (const [relativePath, content] of declarations) {
	const output = path.join(dist, relativePath === "exports.d.ts" ? "lib.d.ts" : relativePath)
	await fs.mkdir(path.dirname(output), { recursive: true })
	await fs.writeFile(output, content)
}

// Validate the published surface using Node's ESM resolution rules, including
// dependency declarations. Bundler resolution can hide invalid extensionless
// ESM imports in a dependency even when all implementation checks pass.
try {
	const publicProgram = ts.createProgram([path.join(dist, "lib.d.ts")], {
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.NodeNext,
		moduleResolution: ts.ModuleResolutionKind.NodeNext,
		strict: true,
		skipLibCheck: false,
		noEmit: true,
	})
	checkDiagnostics(ts.getPreEmitDiagnostics(publicProgram))
} catch (error) {
	await fs.rm(path.join(dist, "lib.d.ts"), { force: true })
	throw error
}
console.log(`Packaged ${declarations.size} checked SDK declaration files`)
