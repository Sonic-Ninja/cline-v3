# EverCline

EverCline is an independently maintained, open-source AI coding agent for VS Code and the terminal. It preserves the original Cline v3 task/controller harness — the extension core from Cline 3.89.2 and the CLI/SDK host interfaces from Cline CLI 2.18.0 — and continues development under its own identity, free of any mandatory external services.

| Product | Source | Heritage base | Output |
| --- | --- | --- | --- |
| VS Code extension (`sonic-web-dev.evercline`) | `apps/vscode` | Cline extension 3.89.2 | `artifacts/evercline-1.0.0.vsix` |
| CLI (`evercline`) | `apps/cli` | Cline CLI 2.18.0 | `apps/cli/dist/cli.mjs` |
| SDK (`@sonic-web-dev/evercline`) | `apps/cli/src/exports.ts` | Bundled with CLI | `apps/cli/dist/lib.mjs` and checked declarations |

All three products use the original task/controller implementation in `apps/vscode/src`; there is no second agent engine in the active build. The SDK is the library export of the `@sonic-web-dev/evercline` package and exports `ClineAgent` (with an `EverClineAgent` alias); it does not use the replacement `@cline/sdk` engine from upstream v4.

## Independence

EverCline works fully without any Cline-operated service:

- **No telemetry or error reporting.** The upstream PostHog analytics keys and hosts are removed from the build; telemetry defaults to disabled.
- **No remote configuration.** Remote-config fetching from Cline servers is disabled at compile time.
- **No account requirement.** Cline-account auth restoration and the MCP marketplace fetch are gated off; bring your own provider API keys (Anthropic, OpenAI, Gemini, Bedrock, OpenRouter, local models, and more).
- **No upstream auto-update.** The CLI never installs upstream `cline` releases; updates are deliberate builds from this repository.
- **Separate data home.** EverCline stores its data in `~/.evercline` (override with `EVERCLINE_DIR`) and `Documents/EverCline`, never touching official Cline's `~/.cline` or `Documents/Cline`.

## Setup and verification

Use Node.js 22 LTS and npm. From the repository root:

```sh
npm run setup
npm run verify
```

`setup` installs the pinned dependency sets for the extension, webview, and CLI. `verify` runs typechecks and unit tests, builds the extension and CLI/SDK, packages the extension, and installs the packed CLI/SDK into a clean temporary consumer project. The consumer typechecks the public declarations and exercises the actual runtime against a deterministic local model server without API credentials.

Useful individual commands:

```sh
npm run build                # extension + CLI + bundled SDK
npm run build:extension
npm run build:cli            # also builds the SDK
npm run package:extension
npm run verify:package       # requires the CLI/SDK build outputs
npm run test:cli
```

The GitHub Actions workflow `.github/workflows/legacy-integration.yml` runs the combined verification (plus Windows and Intel-macOS installed CLI/SDK smoke jobs) on `main` and `integration/legacy-harness` and keeps build artifacts. It does not publish to npm or a marketplace.

## Installing the extension

Sideload the VSIX in VS Code using **Extensions → Install from VSIX** with `artifacts/evercline-1.0.0.vsix`. EverCline uses the separate identity `sonic-web-dev.evercline` and display name **EverCline**, so official Cline marketplace updates can never replace it, and both can be installed side by side.

The marketplace publisher (`sonic-web-dev`) and npm scope (`@sonic-web-dev`) identities are provisional until publication; EverCline currently distributes via this repository's build outputs and CI artifacts only.

## Installing the CLI and SDK

```sh
npm run setup
npm run build:cli
npm --prefix apps/cli run package
npm install -g ./apps/cli/dist/sonic-web-dev-evercline-1.0.0.tgz
evercline --version
```

For a programmatic consumer, install the same tarball as a local dependency and import:

```ts
import { ClineAgent } from "@sonic-web-dev/evercline"
// or the alias:
import { EverClineAgent } from "@sonic-web-dev/evercline"
```

Use the SDK example in `apps/cli/README.md` and the public types in `apps/cli/src/agent/public-types.ts`. The runtime supports one initialized agent per process; use its session API or separate processes for additional runtimes. The SDK does not load persisted sessions or apply session-scoped MCP servers passed to `newSession`; configure persistent MCP servers through the CLI.

## Migrating from official Cline

EverCline never reads or writes official Cline's data. To import a copy of your existing `~/.cline` settings, tasks, and skills:

```sh
evercline migrate            # dry-run preview; writes nothing
evercline migrate --apply    # copy-based import into ~/.evercline
```

The migration is copy-only (your Cline data is never modified or deleted), skips anything that already exists in the destination, copies secrets with owner-only permissions, and writes an import manifest for auditability. Secrets held in VS Code's SecretStorage by the official extension cannot be read and must be re-entered.

## Architecture and provenance

The extension owns the canonical core source. The CLI and SDK build aliases resolve `@core`, `@shared`, `@hosts`, and related imports directly into `apps/vscode/src`. Host adapters provide the editor, terminal, and programmatic interfaces around that shared implementation.

The preserved heritage branches are unchanged:

- `legacy-extension-v3.89.2`: `e1bdeeff68e95734901c7a4b3a31753bae54a634`
- `legacy-cli-sdk-v2.18.0`: `86f463496cc814cf0055dbca4132b7f827425c53`

Do not merge upstream `main` from cline/cline automatically: that history contains the replacement engine that this project deliberately does not use.

Build verification is separate from a live-provider or editor-UI acceptance run. See `VALIDATION.md` for the exact checks completed, and `docs/independence/` for the independence qualification records.

The [priority fixes and investigations](docs/legacy-priority-fixes.md) document the six maintenance areas, regression coverage, and remaining investigation work. See the [stream timeout policy](docs/legacy-streaming.md) for the idle deadline and manual recovery behavior.

## Heritage and license

EverCline is a continuation of the Cline v3 harness, originally developed by Cline Bot Inc. and contributors under Apache-2.0. Original Cline copyright and license notices are retained in `LICENSE` and packaged outputs. EverCline is not affiliated with or endorsed by Cline Bot Inc.

Apache-2.0.
