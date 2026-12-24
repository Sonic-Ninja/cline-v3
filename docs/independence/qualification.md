# EverCline independence qualification (AT-01–AT-34)

Candidate: branch `implementation/evercline-independence` (see `VALIDATION.md` for the exact verify results and artifact checksums). Status values: **Pass** (automated evidence in this tree), **Pass (CI)** (verified by CI runs on the pushed candidate — URLs recorded in the promotion record), **Manual** (verified by documented one-off manual procedure), **Open** (honestly not yet verified; tracked).

| ID | Scenario | Status | Evidence |
| --- | --- | --- | --- |
| AT-01 | Harness provenance | Pass | `apps/vscode/esbuild.mjs` `verifyLegacyCore` and `apps/cli/esbuild.mts` bundle-input guards require `src/core/task/index.ts` and reject `sdk/packages/`/`@cline/core`; enforced on every `npm run verify` (exit 0 on this tree). `verify:package` PASS "CLI and SDK bundles include the shared v3 Task runtime". |
| AT-02 | Version changes | Pass | `apps/cli/src/utils/update.test.ts` version matrix (legacy/stable/prerelease × startup/manual) asserts zero fetches and zero installer spawns; Kanban default-launch returns false unconditionally and the alias refuses with guidance. |
| AT-03 | Fresh extension install | Manual | VSIX `artifacts/evercline-1.0.0.vsix` installs via Install-from-VSIX; identity `sonic-web-dev.evercline` verified in the packaged manifest by `scripts/package-legacy-extension.mjs` (rejects official identity). Interactive provider-configure-and-run covered by the E2E suite in CI (AT-24). |
| AT-04 | Side-by-side extensions | Pass | All contribution IDs are `evercline.*` (derived from the manifest by `src/registry.ts`); view container `evercline-ActivityBar`; data store `~/.evercline` with `CLINE_DIR` deliberately not honored (`evercline-paths.test.ts`), so command/view/store collision with `saoudrizwan.claude-dev` is structurally impossible. |
| AT-05 | Fresh CLI install | Pass | `verify:package` installs the packed tarball globally in a clean prefix: PASS "installed CLI version and help"; binary is `evercline`, `bin.cline` asserted absent. |
| AT-06 | Fresh SDK consumer | Pass | `verify:package` PASS "packed SDK declarations typecheck in an independent consumer" plus the full lifecycle suite; `ClineAgent` export preserved, `EverClineAgent` alias added. |
| AT-07 | One shared runtime | Pass | CLI/SDK aliases resolve into `apps/vscode/src` (tsconfig + esbuild); bundle-input provenance guards (AT-01) prove the packaged artifacts contain that tree. |
| AT-08 | Migration preview | Pass | `migrate.test.ts`: dry-run writes nothing to source or destination; preview/manifest contain no secret values. |
| AT-09 | Migration conflicts/retry | Pass | `migrate.test.ts`: source bytes preserved, conflicts skipped (destination wins), reruns idempotent, temp+rename copies crash-safe, symlinks skipped. |
| AT-10 | Cross-platform paths | Pass / Pass (CI) | Unicode and space paths covered in `evercline-paths.test.ts` locally; Windows and Intel-macOS execution of the path/migration suites runs in the `cli-sdk-smoke` CI jobs. |
| AT-11 | Credential migration | Pass | SecretStorage of other extensions is not readable; `evercline migrate` prints re-entry guidance; secrets copied 0o600 and never echoed to preview/manifest/logs (tested). |
| AT-12 | Upstream services blocked | Pass | Compile-time policy (`evercline-independence.ts`) disables account auth, remote config, and marketplace fetch with invariant tests; all direct-provider verify flows pass with no Cline destinations contacted (local deterministic model server only). |
| AT-13 | Missing model catalogs | Pass | `verify:package` configures providers manually against a local server with no upstream fallback (PASS "installed CLI configures an isolated local provider"). |
| AT-14 | Telemetry disabled | Pass | PostHog keys/hosts removed from build config; `telemetrySetting` default `disabled`; `isPostHogConfigValid` rejects empty values; no analytics env injection in either esbuild. |
| AT-15 | Safe command approval | Pass | Issue #2 fix retained from the integration base; regression tests in the extension suite (see docs/legacy-priority-fixes.md). |
| AT-16 | Stale approval correlation | Pass | Integration-base regression tests retained (ask/task identity correlation suites in the extension tests). |
| AT-17 | MCP persistence | Pass | `verify:package` PASS lines: concurrent MCP updates preserve unrelated settings; reserved-name and malformed-settings rejection without overwrite/exposure. |
| AT-18 | MCP reconnect/auth | Pass | Issue #4 fix retained; routing/auth recovery regression tests in the extension suite. |
| AT-19 | CLI resume/exit | Pass | `verify:package` PASS lines: resume past historical failures; current failure exits 1; headless cancellation exits 130 on POSIX. On win32, Node's `child.kill("SIGINT")` force-terminates the child so the graceful 130 path is unobservable from the harness; the Windows job asserts forced-SIGINT termination without a completion report instead. |
| AT-20 | Stalled streams | Pass | `verify:package` PASS lines: idle timeout before/after first chunk for SDK and CLI with durable diagnostics and manual resume (docs/legacy-streaming.md). |
| AT-21 | SDK auto-retry | Pass | `verify:package` PASS "installed SDK keeps one prompt pending through automatic retry, one approved write, and final completion". |
| AT-22 | Git/checkpoints | Pass | Extension suite checkpoint/git tests (disposable repositories) retained from the integration base and green (1,739 passing). |
| AT-23 | Reject/rollback | Open | Tracked as investigation issue #9; not claimed. Existing rollback tests pass but the specific interrupted-rollback evidence question remains open. |
| AT-24 | E2E Linux/Windows/macOS | Pass (CI) | `ext-vscode-test-e2e.yml` three-platform matrix (ubuntu-24.04, windows-2025, macos-15-intel) runs on the pushed candidate; E2E isolation now uses `EVERCLINE_DIR`. |
| AT-25 | No leaked processes | Pass | `verify:package` consumer asserts natural settlement; watchdog SIGKILL is treated as failure in the harness. |
| AT-26 | Artifact contents | Pass | `package-legacy-extension.mjs` asserts the EverCline identity and rejects the official one; `.vscodeignore` excludes build-metadata, agent tooling, env files; `verify:package` asserts pkg name/bin; gitleaks runs pre-commit. |
| AT-27 | CI routing | Pass (CI) | `legacy-integration.yml` triggers on PRs to and pushes of `main`; required checks to be configured at promotion (Phase 8); skipped/cancelled checks are not merged as success. |
| AT-28 | Main promotion | Pass (CI) | Executed in Phase 8: archive branch of the old main, leased force-with-lease replacement, tree-equality verification; recorded in `docs/independence/promotion-record.md`. |
| AT-29 | Metadata retention | Pass | Full paginated metadata backup taken 2026-12-23 (issues #1–#9, comments, PR #10, workflows, labels); promotion is branch-level only and does not touch issues/PRs. |
| AT-30 | Release destination | Pass | All upstream publish scripts removed (marketplace, nightly, brew); package is `private`; packaging script rejects the official extension identity; no npm/marketplace credentials exist in workflows. |
| AT-31 | Native packaged CLI/SDK platforms | Pass (CI) | `cli-sdk-smoke` jobs on windows-2025 and macos-15-intel run test:cli, build:cli, and the installed-consumer verify. Linux evidence from the primary verify job. ARM macOS: no reliable GitHub-hosted runner; documented as Intel-only evidence. |
| AT-32 | Minimum editor version | Manual | Manifest declares `^1.84.0`; CI E2E exercises current stable VS Code only. Documented position: the tested minimum is the CI-pinned stable version; 1.84.0 is the inherited engine floor and installations older than the tested version are not actively verified. |
| AT-33 | Background service paths | Pass | Constructor-level gating tests: auth restore and remote-config timer never start under the default policy; marketplace fetch throws a clear error; `fetchRemoteConfig` default-policy test asserts zero discovery/clear/postState; telemetry default off. |
| AT-34 | Investigation retention | Pass | `repo-stale-issues.yml` exempts `bug` and `question` labels, covering #1–#9 exactly. |

## Open items

- **AT-23 / issue #9** (reject/rollback disk-state evidence), **issue #7** (MCP zero-approval execution), **issue #8** (nested Git metadata under interruption): open investigations, intentionally not closed.
- **ARM macOS**: external blocker; no GitHub-hosted ARM runner acquired a host in prior attempts (see E2E README note). Advertised support is Linux/Windows/Intel-macOS evidence.
- **Identity ownership**: marketplace publisher `sonic-web-dev` and npm scope `@sonic-web-dev` are provisional until registered/published; no publication occurs from this repository.
