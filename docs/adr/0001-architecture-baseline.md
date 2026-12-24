# ADR-0001: Architecture baseline for EverCline

- Status: Accepted
- Date: 2026-12-24

## Context

EverCline is a fork of [Cline](https://github.com/cline/cline) distributed as a
VS Code extension (`apps/vscode`), a CLI (`apps/cli`), and an SDK, all sharing a
single TypeScript core. No ADR log existed before this record; this baseline
captures the already-standing architecture so subsequent ADRs can be written as
deltas against it.

## Decision (baseline, as-built)

- **Monorepo** with npm workspaces. The VS Code extension in `apps/vscode` holds
  the shared core (`src/core`, `src/shared`) consumed by all surfaces.
- **Core flow**: `WebviewProvider → Controller → Task`. The `Task` class runs the
  agentic loop; providers implement `ApiHandler` and are constructed by
  `buildApiHandler()` in `src/core/api/index.ts`.
- **Storage**: file-backed JSON stores under the EverCline home directory
  (`EVERCLINE_DIR` env or `~/.evercline`), managed by `StorageContext`
  (`src/shared/storage/storage-context.ts`) and cached in-memory by the
  `StateManager` singleton (`src/core/storage/StateManager.ts`). Layout:
  `data/globalState.json`, `data/secrets.json` (0o600),
  `data/workspaces/<hash>/workspaceState.json`, per-task `tasks/<id>/settings.json`.
  VS Code `ExtensionContext` storage is a legacy migration source only.
- **Settings precedence** in `StateManager`:
  `remote config > session override > task settings > global settings`.
- **Rules/skills**: global rules and skills live under the EverCline home dir;
  workspace-local equivalents live in `.clinerules/`, `.cline/`, `.agents/` etc.
  Toggles are stored in global state (global scope) and workspace state (local
  scope).
- **Providers**: 40+ model providers behind `ApiHandler`; AWS Bedrock uses the
  AWS SDK v3 Converse API (`ConverseStreamCommand`/`ConverseCommand`) with
  `InvokeModelWithResponseStream` for DeepSeek R1 only.
- **Webview ↔ core** communication via gRPC-style protos in `proto/`
  (`npm run protos` regenerates).
- **Telemetry** is disabled by default in this distribution.

## Consequences

Future architectural changes (new config file formats, cross-surface override
layers, provider contract changes, storage schema changes) must be recorded as
delta ADRs in this directory. Code found contradicting an accepted ADR must be
fixed or superseded by a new ADR — never silently diverged from.
