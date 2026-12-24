# EverCline 1.0.0 independence validation

Qualification date: December 23, 2026 (branch `implementation/evercline-independence`, promotion candidate `a5829c2d1`). Release qualification re-run: December 24, 2026 at the promoted `main` release commit `5bbbf11ac782aeb6289cff501708aba8a4a1a065`.

## Provenance and scope

- Work base: `integration/legacy-harness` at `faf6bfbd6adfdb9919a9d04f5e30b7a8499aadd8` (includes the merged priority-fix PR #10).
- Extension heritage: upstream Cline v3.89.2, commit `e1bdeeff68e95734901c7a4b3a31753bae54a634` (branch `legacy-extension-v3.89.2`).
- CLI and bundled SDK heritage: upstream Cline CLI v2.18.0, commit `86f463496cc814cf0055dbca4132b7f827425c53` (branch `legacy-cli-sdk-v2.18.0`).
- Canonical runtime: `apps/vscode/src/core/task`, controller, and services. Both the extension esbuild and the CLI/SDK esbuild verify at package time that bundle inputs include `src/core/task/index.ts` and exclude the replacement `@cline/core` engine.
- Product identities: extension `sonic-web-dev.evercline` 1.0.0 (displayName **EverCline**, all contribution IDs `evercline.*`), private npm package `@sonic-web-dev/evercline` 1.0.0, CLI binary `evercline`.
- Local qualification environment: macOS (arm64), Node 22, npm 10. CI qualification environment: ubuntu-latest plus windows-2025 and macos-15-intel smoke jobs (see `.github/workflows/legacy-integration.yml`).

## Reproduce

```sh
npm run setup
npm run verify
```

## Results (this tree)

`npm run verify` exits 0 and comprises, in order:

| Stage | Result |
| --- | --- |
| Extension + webview + CLI typecheck | Pass |
| Extension unit suite (mocha) | 1,739 passing, 4 pending (live-Ollama tests, skipped without a server), 0 failing |
| Webview suite (vitest) | 19 files, 177 passing |
| CLI/SDK suite (vitest) | 31 files, 502 passing |
| CLI/SDK production build + declaration emission | Pass (bundle provenance verified) |
| Extension packaging | `artifacts/evercline-1.0.0.vsix` produced; identity and provenance guards pass |
| Installed-consumer verification (`verify:package`) | All 24 PASS lines: runtime import, lifecycle, permissions, cancellation, idle-timeout recovery, resume, MCP settings-integrity scenarios |

Release artifact checksums (SHA-256), built December 24, 2026 from `main` at `5bbbf11ac` (the v1.0.0 release artifacts; packaging is not byte-reproducible, so each rebuild produces new digests even from the same tree):

- `artifacts/evercline-1.0.0.vsix`: `650f94d4d55ef9ee233c5ff5590bc27eafcccbd31897bb739af401cfa9065585`
- `apps/cli/dist/sonic-web-dev-evercline-1.0.0.tgz`: `7631caab04c5c45d157f8278eda37a06bf614856133c018e71c03bd2029ebc90`

Earlier qualification-build checksums (December 23, 2026, candidate `a5829c2d1`): vsix `c99f61c1fe791de3bd0c1d12b4b6eaa01687b741cc029a648e83eb6e0b6e0d32`, tgz `f0fba3e42991c64da37cab29f8553d83180d9cba94ad636674f2af56867d7fcc`.

CI at the release commit `5bbbf11ac` (all success): [Legacy extension, CLI, and SDK](https://github.com/Sonic-Web-Dev/evercline/actions/runs/51512943614), [ext-vscode-test](https://github.com/Sonic-Web-Dev/evercline/actions/runs/51512943586), [ext-vscode-test-e2e](https://github.com/Sonic-Web-Dev/evercline/actions/runs/51512943683), [CodeQL](https://github.com/Sonic-Web-Dev/evercline/actions/runs/51512942483).

## Independence checks included in the suites

- Service-policy invariants: compile-time constants assert Cline-account auth, remote-config fetch, and MCP marketplace fetch are disabled; `fetchRemoteConfig` is additionally covered by a default-policy test asserting zero network/clear/post-state activity.
- Telemetry: PostHog keys and hosts are empty/undefined in the build config; `telemetrySetting` defaults to `disabled`; config validation rejects the empty values.
- Update policy: version-matrix tests (legacy, stable, and prerelease version strings × startup and manual checks) assert zero fetches and zero installer spawns.
- Data separation: path-resolution tests cover `EVERCLINE_DIR` precedence, explicit host overrides, deliberate non-honoring of `CLINE_DIR`, and Unicode/space paths. Migration tests cover dry-run purity, secret non-exposure, source-byte preservation, idempotent conflict-skipping reruns, symlink skipping, and missing-source handling.
- Installed-consumer isolation: the `verify:package` consumer and E2E Playwright launcher isolate state with `EVERCLINE_DIR` pointing at temp directories.

## Boundaries

This is a build-and-unit/integration-level validation plus an installed-consumer exercise against a deterministic local model server. It is not a live-provider or interactive editor-UI acceptance run. Platform E2E (Linux/Windows/macOS Electron UI scenarios) runs in CI via `ext-vscode-test-e2e.yml`; Windows and Intel-macOS installed CLI/SDK smoke jobs run in `legacy-integration.yml`. ARM macOS has no reliable GitHub-hosted runner; macOS evidence is Intel.

The full acceptance matrix (AT-01–AT-34) with per-item status and evidence is in [docs/independence/qualification.md](docs/independence/qualification.md). The nine tracked fork issues map to [docs/legacy-priority-fixes.md](docs/legacy-priority-fixes.md); issues #7–#9 remain open investigations and are not claimed as verified.
