# Developing EverCline

Use Node.js 22 LTS, run `npm run setup`, then `npm run verify` from the repository root. The root package orchestrates three pinned installations; it does not depend on Bun or the replacement `@cline/*` workspaces.

`setup` also installs the repository Git hooks. Commits require `gitleaks` on `PATH` and run the shared typechecks.

## Source ownership

- `apps/vscode/src`: canonical core, extension host, provider adapters, storage, tools, and MCP.
- `apps/vscode/webview-ui`: editor UI.
- `apps/cli/src`: terminal UI and CLI host adapters; `agent/` and `exports.ts` expose the public SDK.
- `apps/cli/esbuild.mts`, `tsconfig*.json`, and `vitest.config.ts`: all aliases must resolve to the same `apps/vscode/src` tree.
- `scripts/verify-legacy-package.mjs`: independent installed-consumer verification of the CLI/SDK package.

Keep the runtime shared. Fix host compatibility in the appropriate adapter rather than copying or downgrading the canonical core. SDK declaration emission must fail on errors; do not restore `noCheck`, `noResolve`, or `|| true` to the declaration build.

## Independence invariants

EverCline must keep working with no Cline-operated services. Do not reintroduce:

- Telemetry/error-reporting keys or `data.cline.bot` destinations (see `src/shared/services/config/posthog-config.ts` and `evercline-independence.ts`).
- Remote-config fetching, Cline-account auth restoration, or MCP marketplace fetching outside the compile-time policy gates.
- CLI self-update paths that install upstream `cline` releases.
- Any read or write of official Cline's data (`~/.cline`, `Documents/Cline`, or the `CLINE_DIR` variable) outside the opt-in `evercline migrate` import.

## Checks

Run focused tests while editing, then `npm run verify` before merging. The package verification uses a temporary directory and a local deterministic model server; it must never rely on a developer's existing credentials or workspace state. Preserve permission callbacks and cancellation semantics.

`npm run dev:extension` starts the extension watcher; press F5 to launch its extension host. `npm run build:cli` produces both CLI and SDK outputs, and the **Run Legacy CLI** launch configuration starts the built terminal interface.

Keep `legacy-extension-v3.89.2` and `legacy-cli-sdk-v2.18.0` as immutable heritage branches. Work on feature branches based on `main`. Never merge upstream cline/cline `main`: that history contains the replacement engine.

Read `.clinerules/general.md` and `.clinerules/network.md` before changing core behavior. Preserve Apache-2.0 notices and the distinct EverCline product identities (`sonic-web-dev.evercline`, `@sonic-web-dev/evercline`, `evercline` binary).
