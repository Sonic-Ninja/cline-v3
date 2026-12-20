# Cline legacy CLI and SDK

This package preserves CLI 2.18.0's terminal interface and `ClineAgent` programmatic API, adapted to the final v3.89.2 core in [Sonic-Ninja/cline-v3](https://github.com/Sonic-Ninja/cline-v3).

Both `dist/cli.mjs` and `dist/lib.mjs` bundle the same controller and task implementation from `apps/vscode/src`. The SDK is the library export of this `cline` package; it does not use the replacement `@cline/sdk` engine.

## Build and install

From the repository root, using Node.js 22 or later:

```sh
npm run setup
npm run build:cli
npm --prefix apps/cli run package
npm install -g ./apps/cli/dist/cline-2.18.0-legacy.1.tgz
cline --version
```

The package is marked private to prevent accidental publishing under the upstream npm name. `npm pack` and installing its local tarball remain supported. Running `npm install -g cline` without the tarball installs upstream Cline, which uses a different harness. Fork builds do not automatically update to upstream npm releases.

For a programmatic consumer, install the same tarball as a local dependency:

```sh
npm install /absolute/path/to/cline-2.18.0-legacy.1.tgz
```

The public imports remain:

```ts
import { ClineAgent, ClineSessionEmitter } from "cline"
import type { ClineAgentOptions, PermissionHandler } from "cline"
```

Follow the ACP initialization/session lifecycle supported by `ClineAgent` and always call `shutdown()` when finished. The repository's `npm run verify:package` builds an independent TypeScript consumer of the packed artifact and exercises the SDK lifecycle.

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

[Apache 2.0 © 2026 Cline Bot Inc.](./LICENSE)
