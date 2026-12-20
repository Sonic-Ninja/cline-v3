import path from "path"
import { defineConfig } from "vitest/config"

export default defineConfig({
	test: {
		globals: true,
		environment: "node",
		maxWorkers: 2,
		coverage: {
			reporter: ["text", "json", "html"],
			exclude: ["node_modules/", "dist/"],
		},
		projects: [
			{
				extends: true,
				test: {
					name: "unit",
					include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
					exclude: ["src/**/*.markdown.test.tsx"],
				},
			},
			{
				extends: true,
				test: {
					name: "markdown",
					include: ["src/**/*.markdown.test.tsx"],
					env: { FORCE_COLOR: "3" },
				},
			},
		],
	},
	resolve: {
		alias: {
			vscode: path.resolve(__dirname, "src/vscode-shim.ts"),
			// Match the canonical shared legacy core paths in tsconfig.json
			"@": path.resolve(__dirname, "../vscode/src"),
			"@api": path.resolve(__dirname, "../vscode/src/core/api"),
			"@core": path.resolve(__dirname, "../vscode/src/core"),
			"@generated": path.resolve(__dirname, "../vscode/src/generated"),
			"@hosts": path.resolve(__dirname, "../vscode/src/hosts"),
			"@integrations": path.resolve(__dirname, "../vscode/src/integrations"),
			"@packages": path.resolve(__dirname, "../vscode/src/packages"),
			"@services": path.resolve(__dirname, "../vscode/src/services"),
			"@shared": path.resolve(__dirname, "../vscode/src/shared"),
			"@utils": path.resolve(__dirname, "../vscode/src/utils"),
		},
	},
})
