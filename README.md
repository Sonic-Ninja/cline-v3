# Cline Legacy

This branch integrates the final Cline v3 extension with the legacy CLI and its programmatic SDK. All three use the original task/controller implementation in `apps/vscode/src`; there is no second agent engine in the active build.

| Product | Source | Base version | Output |
| --- | --- | --- | --- |
| VS Code extension | `apps/vscode` | 3.89.2 | `artifacts/cline-legacy-3.89.2.vsix` |
| CLI | `apps/cli` | 2.18.0 | `apps/cli/dist/cli.mjs` |
| SDK | `apps/cli/src/exports.ts` | Bundled with CLI | `apps/cli/dist/lib.mjs` and checked declarations |

The old SDK exports `ClineAgent` from the `cline` package. It is distinct from the replacement `@cline/sdk` engine used by upstream v4. The replacement engine, hub, and example applications have been removed from this integration branch; their historical source remains in Git.

## Setup and verification

Use Node.js 22 LTS and npm. From the repository root:

```sh
npm run setup
npm run verify
```

`setup` installs the pinned dependency sets for the extension, webview, and CLI. `verify` runs typechecks and unit tests, builds the extension and CLI/SDK, packages the extension, and installs the packed CLI/SDK into a clean temporary consumer project. The consumer typechecks the public declarations and exercises the actual legacy runtime against a deterministic local model server without API credentials.

Useful individual commands:

```sh
npm run build                # extension + CLI + bundled SDK
npm run build:extension
npm run build:cli            # also builds the SDK
npm run package:extension
npm run verify:package      # requires the CLI/SDK build outputs
npm run test:cli
```

The GitHub Actions workflow `.github/workflows/legacy-integration.yml` runs the combined verification on `integration/legacy-harness` and keeps build artifacts. It does not publish to npm or a marketplace.

## Using the outputs

Sideload the VSIX in VS Code using **Extensions → Install from VSIX**. This fork uses the separate identity `sonic-ninja.cline-legacy` and display name **Cline Legacy**, so official Cline updates cannot replace it.

Run the built CLI:

```sh
node apps/cli/dist/cli.mjs --help
```

Pack the CLI/SDK for installation in another project:

```sh
cd apps/cli
npm pack
```

Install that local tarball in the consumer project and use:

```ts
import { ClineAgent } from "cline"
```

Use the SDK example in `apps/cli/README.md` and the public types in `apps/cli/src/agent/public-types.ts`. Upstream CLI self-updates and the automatic Kanban migration are disabled for the legacy version; updates must be deliberately built from this fork.

The legacy SDK does not load persisted sessions or apply session-scoped MCP servers passed to `newSession`. Configure persistent MCP servers through the CLI; CLI MCP and history support remain. The legacy runtime supports one initialized `ClineAgent` per process; use its session API or separate processes for additional runtimes.

## Architecture and provenance

The extension owns the canonical core source. The CLI and SDK build aliases resolve `@core`, `@shared`, `@hosts`, and related imports directly into `apps/vscode/src`. Host adapters provide the editor, terminal, and programmatic interfaces around that shared implementation.

The preserved reference branches are unchanged:

- `legacy-extension-v3.89.2`: `e1bdeeff68e95734901c7a4b3a31753bae54a634`
- `legacy-cli-sdk-v2.18.0`: `86f463496cc814cf0055dbca4132b7f827425c53`

`integration/legacy-harness` ports the older CLI/SDK host interfaces onto the final v3 core. It retains separate product outputs and versions, while using one runtime source tree. Do not merge upstream `main` automatically: that branch contains the replacement engine.

Build verification is separate from a live-provider or editor-UI acceptance run. See `VALIDATION.md` for the exact checks completed for this integration.

The [priority fixes and investigations](docs/legacy-priority-fixes.md) document the six maintenance areas, regression coverage, and remaining investigation work. See the [stream timeout policy](docs/legacy-streaming.md) for the idle deadline and manual recovery behavior.

## License

Apache-2.0. Original Cline copyright and license notices are retained in `LICENSE` and packaged outputs.
