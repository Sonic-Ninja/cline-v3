# Legacy priority fixes and investigation results

This work starts from `cf3f3f7c3fb545788e86771eea08380ba2bd7c61` and retains the shared v3 runtime in `apps/vscode/src`. The extension remains 3.89.2 and the legacy CLI/bundled SDK remains 2.18.0-legacy.1. The original release-reference branches are unchanged. Runtime and test work uses Node 22 on Linux.

## Six priority fixes

| Fork issue | Upstream report | Change and regression coverage |
| --- | --- | --- |
| [#1](https://github.com/Sonic-Ninja/cline-v3/issues/1) | [#15535](https://github.com/cline/cline/issues/15535) | Pin `simple-git` 4.3.0, with resolved `@simple-git/argv-parser` 3.1.3, and adapt named exports. Real disposable Git tests cover reads, worktrees, and shadow checkpoint create/diff/restore while preserving the user repository's HEAD/index. No unsafe Git option was enabled. |
| [#2](https://github.com/Sonic-Ninja/cline-v3/issues/2) | [#12020](https://github.com/cline/cline/issues/12020), candidate [PR #11638](https://github.com/cline/cline/pull/11638) | Safe-command autoapproval now requires an independent literal read-only policy in addition to the model flag. Unknown commands require explicit approval. Fake runners reproduce the previous unsafe decisions and verify allow/reject/cancel/UI-failure behavior. Permission and ignore checks remain in force. |
| [#3](https://github.com/Sonic-Ninja/cline-v3/issues/3) | [#11613](https://github.com/cline/cline/issues/11613) | Share validated, locked, atomic settings updates across the extension, CLI, remote configuration and initial creation. Tests exercise separate-process writers, failed persistence, malformed JSON, placeholders, unrelated fields, symlinks and watcher behavior. Application writers cooperate through the lock; observed external-editor changes return a conflict. |
| [#4](https://github.com/Sonic-Ninja/cline-v3/issues/4) | [#9822](https://github.com/cline/cline/issues/9822), [#15704](https://github.com/cline/cline/issues/15704) | Retain server identities across transient disconnects, serialize connection changes and prevent stale reconnects from undoing disable/removal/auth state. Recognized authorization failures expose authentication recovery without application-level replay of a write-capable tool. Fake SDK transport tests distinguish auth, transport and tool-result errors. |
| [#5](https://github.com/Sonic-Ninja/cline-v3/issues/5) | [#9948](https://github.com/cline/cline/issues/9948), [#9729](https://github.com/cline/cline/issues/9729) | Headless runs ignore historical failures and permit recoverable tool errors. Resume waits for the actual history-loaded ask; completion waits for the final ask after checkpoint/hooks. Genuine terminal outcomes fail, and signal exits use 130/143. Unit and installed-package fixtures cover recovery, persisted history, terminal errors and cancellation. |
| [#6](https://github.com/Sonic-Ninja/cline-v3/issues/6) | [#10631](https://github.com/cline/cline/issues/10631) | Guard provider reads with an idle deadline and make cancellation independent of non-cooperative iterator cleanup. Preserve history and require manual resume after timeout. SDK listeners follow replacement Tasks and reject stale generation events/permissions. Provider adapters and retry backoff use abort signals. See [streaming policy](legacy-streaming.md). |

The initial GitHub build also exposed an incomplete CLI lockfile. Reconciliation with npm 10.9.9 adds the missing Vitest-nested esbuild 0.28.2 platform graph without upgrading unrelated packages. CI retains setup and verification logs and uses pipefail so log capture cannot hide failed commands.

The inherited JetBrains dispatch job is restricted to its upstream repository: its target is `cline/intellij-plugin` and it requires upstream-owned app credentials. It is not one of this fork's three product checks. Existing extension E2E checks remain configured separately.

Controller shutdown also awaits MCP disposal before the SDK releases shared state or the CLI exits. Two regressions first reproduced premature shutdown and swallowed cleanup failures; the controller now waits and propagates failures to its caller.

Installed-package testing exposed two additional SDK recovery defects: SDK startup omitted the shared error service, and a failing Task could emit a stale resume prompt before replacement. SDK startup now initializes the service with ownership-aware cleanup. Stream recovery retains the persisted failure diagnostic and exposes only the replacement Task's resume prompt, so an immediate manual resume sends a new request with the original history.

## Command policy

The automatic safe-only grammar permits `pwd`, `ls`, `cat`, `head`, `tail` and `wc` with literal operands and reviewed read-only flags. Quoted filenames are supported. Shell operators, expansion, substitution, redirection, globbing, unknown flags and executables require approval. Package scripts, interpreters, Git helpers, network commands and writes are outside this automatic path. The policy is deliberately conservative and is not a shell sandbox: the user's aliases, functions and PATH still control executable resolution.

Explicit YOLO, global approve-all and unrestricted command selections retain their prior semantics. A model-supplied false flag alone cannot classify an unknown command as safe. The reviewed command is captured before awaiting approval, preventing a later block mutation from substituting different text.

## Three investigations

| Investigation | Established result | Remaining work |
| --- | --- | --- |
| [#7: MCP approval](https://github.com/Sonic-Ninja/cline-v3/issues/7), upstream [#10499](https://github.com/cline/cline/issues/10499) | Ordinary all-off requests made zero calls before approval in both native and parsed test paths. Reject, missing UI, cancellation, abandonment and buffered stale responses did not execute the fake tool. A separate delayed-response correlation defect was reproduced: an explicit approval for an old task can be delivered to the current task. | Keep open. Add task and ask IDs across the protocol, UI and response adapters; reject mismatched, stale and duplicate responses. The retained characterization test records the known defect and is not evidence it is safe. |
| [#8: checkpoint integrity](https://github.com/Sonic-Ninja/cline-v3/issues/8), upstream [#8273](https://github.com/cline/cline/issues/8273) | Persistent nested Git restoration failure falsely reported success and prevented attempts on other repositories. The fix restores every independent repository and aborts with retained `.git_disabled` paths when recovery fails. Permanent metadata deletion was not reproduced. | Keep open for actual killed-process, Windows locking and multi-host testing. Controlled overlap preserved final metadata, but the VS Code checkpoint path still lacks staging isolation between concurrent instances. |
| [#9: rejected edits](https://github.com/Sonic-Ninja/cline-v3/issues/9), upstream [#12912](https://github.com/cline/cline/issues/12912) | Failed saves and save-time content transformations could discard the rollback snapshot. Revert now verifies disk and editor content before resetting. The headless provider also restores originally empty files. Ordinary Reject bypass was not reproduced. | Keep open for actual VS Code UI, formatter/autosave extensions, dirty-buffer initial-save failures, notebooks and shutdown races. Fake-editor tests backed by real files do not establish those platform behaviors. |

MCP approval precedence remains YOLO OR global approve-all OR category OR per-tool. The legacy `enabled` setting is not an effective master switch, and the default category setting includes MCP. Tests record the effective controls explicitly rather than treating the legacy toggle as proof that every override is off.

## Verification and scope

Run `npm run setup` followed by `npm run verify`. The combined checks typecheck the extension/webview/CLI, run both unit suites, build the extension and CLI/SDK, package the VSIX, install the npm tarball into an independent consumer, and typecheck its declarations with `strict: true` and `skipLibCheck: false`.

The installed fixtures use deterministic loopback providers and isolated configuration/workspaces. They cover the legacy tool loop, explicit file permission, continuation, cancellation, history resume, stalled streams before/after first output, manual SDK recovery, concurrent MCP writes and malformed settings. The bundle-input checks require the canonical legacy Task in both CLI and SDK and reject the replacement SDK engine.

Current combined results are recorded in [VALIDATION.md](../VALIDATION.md). Provider adapter tests use mocks; the HTTP runtime fixture exercises OpenAI-compatible transport. Hosted model services, real OAuth providers, actual VS Code installation and native macOS/Windows builds are outside this Linux verification. SDK persisted-session loading and per-session MCP configuration remain unsupported (`loadSession: false`). Arbitrary external settings writers do not participate in the application's lock; an OS rename cannot guarantee a transaction with a non-cooperating editor.
