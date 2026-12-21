# Legacy harness priority-fix validation

Date: December 21, 2026. Branch: `fix/legacy-priority-bugs`, targeting `integration/legacy-harness`.

## Provenance and scope

- Integration base: `cf3f3f7c3fb545788e86771eea08380ba2bd7c61`.
- Extension: upstream v3.89.2, commit `e1bdeeff68e95734901c7a4b3a31753bae54a634`.
- CLI and bundled SDK: upstream CLI v2.18.0, commit `86f463496cc814cf0055dbca4132b7f827425c53`.
- Canonical runtime: `apps/vscode/src/core/task`, controller and services. CLI and SDK bundle-input verification requires this source and rejects the replacement SDK engine.
- Fork identities remain `sonic-ninja.cline-legacy` 3.89.2 and private npm package `cline` 2.18.0-legacy.1.
- Local environment: Linux x64, Node 22.24.0, npm 10.9.9. The original release-reference branches are preserved.

Changes and investigation boundaries are mapped to all nine fork issues in [legacy-priority-fixes.md](docs/legacy-priority-fixes.md). [legacy-streaming.md](docs/legacy-streaming.md) documents idle timeout and cancellation behavior.

## Reproduce

```sh
npm run setup
npm run verify
```

`setup` performs clean, lockfile-based installs for the extension, webview and CLI. `verify` generates protocol bindings, strictly typechecks source, runs the extension and CLI/SDK test suites, builds production bundles and SDK declarations, packages the VSIX, and tests a newly installed npm tarball in an independent consumer. CI captures setup and verification logs with pipefail enabled.

## Prior verification (before approval/E2E follow-up)

| Check | Result |
| --- | --- |
| Clean lockfile-based installs: extension, webview, CLI | Passed |
| Strict source checks: extension, webview, CLI/SDK | Passed |
| Extension suite using the default typed test loader | 1,682 passed; 4 inherited live-Ollama cases pending |
| CLI/SDK suite | 463 passed across 29 files |
| Production CLI executable and SDK runtime bundle | Passed |
| SDK declaration packaging | Passed; 4 checked declaration files |
| Extension production bundle and VSIX | Passed; source/webview checks, lint/proto lint, production bundle and 110-file VSIX (9.89 MB) |
| Fresh-installed CLI/SDK consumer and recovery fixtures | Passed; strict declarations, CLI/SDK behavior, recovery, cancellation, stalled streams and MCP persistence |
| Staged secret scan | Passed with gitleaks 8.24.2; repeated by the commit hook |

Verification ran in sequential stages. The initial full run passed source checks and the extension suite, then exposed a cold Vite source-import timeout in the CLI tests. The next CLI run exposed a fixed-60ms shutdown-render assertion. The import budget is now bounded at 120 seconds without changing its console-side-effect assertion; shutdown tests wait for the rendered state and clean up their instances. The complete CLI/SDK rerun passed all 463 tests. The subsequent production builds, VSIX packaging and fresh-installed consumer checks all completed successfully (exit 0). No compiler checks or behavior assertions were disabled.

## Installed-package coverage

The consumer typechecks public SDK declarations with `strict: true` and `skipLibCheck: false`, then runs the actual production CLI/SDK against deterministic loopback providers and isolated directories. It exercises:

- CLI version/help and isolated provider configuration.
- SDK explicit permission, file writing, completion, continuation, cancellation and shutdown.
- CLI headless completion, correction of a recoverable tool error, and saved-task resume past historical failures.
- Current terminal-provider failure with exit 1 and SIGINT cancellation with exit 130.
- SDK and CLI stream stalls before and after first output, without automatic replay; persisted diagnostics, immediate manual SDK recovery, retained history and closed stalled connections.
- Concurrent CLI MCP updates, preservation of unrelated settings, reserved-name rejection and malformed JSON without overwrite or sensitive-content disclosure.
- Natural process exit after cleanup. Test watchdogs fail a leaked process rather than treating forced termination as success.

The streaming fixture exposed missing SDK ErrorService initialization and stale resume/failure-finalization behavior that unit doubles had not caught. These defects were fixed and are covered by the installed fixture and lifecycle regressions.

## Investigation outcomes and limits

- **#7 remains open for broader integration investigation:** the confirmed stale explicit-approval defect is fixed across the protocol and all three product adapters. Regressions reject missing, stale, duplicate and foreign identities with zero tool invocation. Ordinary all-off MCP execution without approval was not reproduced; live upstream-report-specific MCP scenarios remain separate from the confirmed fix.
- **#8 remains open:** nested Git restoration failures now fail visibly and recovery attempts independent repositories. Permanent Git metadata deletion was not reproduced. Actual killed-process, Windows-locking and multi-host tests remain; concurrent checkpoint staging isolation is not established.
- **#9 remains open:** failed/transformed rollback saves preserve recovery state; originally empty files can be restored. Ordinary Reject bypass was not reproduced. Actual VS Code UI, formatter/autosave extensions, dirty-buffer initial-save failures, notebooks and shutdown races remain to be tested.

Four inherited Ollama tests require a live server and remain pending: successful responses, timeout handling, retry handling and stream-processing errors. They are excluded from the passing total.

Provider adapter regressions use mocks; installed HTTP tests exercise OpenAI-compatible transport. This Linux verification does not establish hosted provider behavior, browser OAuth consent, enterprise proxies, actual extension installation, JetBrains integration or native macOS/Windows behavior. Other provider adapters retain the shared bounded wait but have no new transport-specific cleanup proof. An MCP transport close already detached during reconnect may finish its bounded cleanup after disposal's connection snapshot.

The legacy SDK still advertises `loadSession: false` and does not implement session-scoped MCP configuration passed to `newSession`; the CLI's persisted history and MCP settings are tested separately. Arbitrary external settings editors do not participate in application locks, so a final compare/rename race remains possible. Power-loss durability has not been simulated.

GitHub CI status belongs to the pull request checks. A local pass is not a claim that every inherited upstream workflow or native platform check has passed.

## Approval/E2E follow-up verification

The December 21 follow-up binds approvals to a unique task/ask identity, preserves drafts on rejected responses, updates public API callers, and repairs the cross-platform E2E setup. Prior totals above describe the earlier commit, not this follow-up. Focused checks pass: 84 core correlation tests, 21 extension response-consumer tests, 21 SDK lifecycle tests, 39 CLI adapter tests, and 9 E2E setup tests. The full webview suite passes all 177 tests across 19 files and is now part of the combined CI gate. Final combined and three-platform checks must pass for this commit before merging PR #10 into `integration/legacy-harness`. Production/main and original release-reference branches are outside this merge.

The E2E shared runtime uses CommonJS so both native Node setup and Playwright test imports load it consistently. The setup suite invokes Playwright test collection and requires all six UI tests plus global setup; it catches module-loading failures before browser downloads or UI execution.

The SDK retry follow-up covers the intermediate resume question produced by a recoverable stream failure. The same prompt stays active through automatic recovery and retains permission handling. Cancellation and a later manual-resume question still settle the turn. The final PR check links record verification of the exact merge revision.

The E2E matrix uses standard Ubuntu 24.04, Windows 2025 and Intel macOS 15 runners. The prior ARM64 macOS attempt was automatically cancelled before any runner was assigned; Linux and Windows each passed all nine setup regressions and seven Playwright tests. Final checks rerun on the complete follow-up revision.
