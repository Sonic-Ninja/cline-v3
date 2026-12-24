# EverCline CLI and SDK

This package preserves Cline CLI 2.18.0's terminal interface and `ClineAgent` programmatic API, adapted to the final Cline v3.89.2 core and maintained independently as part of [EverCline](https://github.com/Sonic-Web-Dev/evercline).

Both `dist/cli.mjs` and `dist/lib.mjs` bundle the same controller and task implementation from `apps/vscode/src`. The SDK is the library export of this `@sonic-web-dev/evercline` package; it does not use the replacement `@cline/sdk` engine.

## Build and install

From the repository root, using Node.js 22 or later:

```sh
npm run setup
npm run build:cli
npm --prefix apps/cli run package
npm install -g ./apps/cli/dist/sonic-web-dev-evercline-1.0.0.tgz
evercline --version
```

The package is marked private to prevent accidental publishing; `npm pack` and installing its local tarball remain supported. The `@sonic-web-dev/evercline` npm identity is provisional until published. Running `npm install -g cline` installs upstream official Cline, which is a different product; EverCline never updates itself to upstream npm releases.

For a programmatic consumer, install the same tarball as a local dependency:

```sh
npm install /absolute/path/to/sonic-web-dev-evercline-1.0.0.tgz
```

The public imports are:

```ts
import { ClineAgent, ClineSessionEmitter } from "@sonic-web-dev/evercline"
import { EverClineAgent } from "@sonic-web-dev/evercline" // alias for ClineAgent
import type { ClineAgentOptions, PermissionHandler } from "@sonic-web-dev/evercline"
```

Follow the ACP initialization/session lifecycle supported by `ClineAgent` and always call `shutdown()` when finished. The repository's `npm run verify:package` builds an independent TypeScript consumer of the packed artifact and exercises the SDK lifecycle.

## Data and migration

EverCline stores CLI data under `~/.evercline` (override with `EVERCLINE_DIR`; `EVERCLINE_DATA_DIR` and `EVERCLINE_LOG_DIR` override the data and log subdirectories). It never reads or writes official Cline's `~/.cline`. To import a copy of existing Cline data:

```sh
evercline migrate            # dry-run preview
evercline migrate --apply    # copy-based import
```

## Development and verification

```sh
npm run typecheck
npm run test:cli
npm run build:cli
npm run verify:package
```

The ACP protocol transport is pinned to `@agentclientprotocol/sdk@0.21.1` because its declarations support strict NodeNext consumers; the upstream CLI dependency (`0.13.1`) shipped an invalid ESM type import. This compatibility fix retains the shared v3 task engine.

The build emits checked declaration files and rejects public declarations that leak internal source aliases. It also verifies both bundles include the legacy task runtime; esbuild metadata is retained in `apps/cli/dist/build-metadata/` for inspection and excluded from the distributable package.

See [DEVELOPMENT.md](./DEVELOPMENT.md) for CLI commands. Shared core changes belong in `apps/vscode/src`; host-specific behavior belongs in this directory.

## License

Apache-2.0. EverCline is a continuation of Cline, originally © Cline Bot Inc.; original notices are retained in [LICENSE](./LICENSE).
