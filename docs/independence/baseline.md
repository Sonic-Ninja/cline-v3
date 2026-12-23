# EverCline independence — Phase 0 baseline

Recorded 2026-12-23 (America/New_York) during execution of the EverCline
Independence Implementation Plan. All observations were re-verified live at
execution time; none are copied from the plan without confirmation.

## Repository identity

| Item | Verified value |
| --- | --- |
| GitHub repository | `Sonic-Web-Dev/evercline` (node ID `R_kgDOWbBMYA`, numeric ID 1504726112) |
| Fork status | `fork: true`, parent `cline/cline` (`R_kgDOMSqWwQ`) |
| Default branch | `legacy-extension-v3.89.2` |
| Disk usage (GitHub) | 146,096 KB (~143 MiB) |
| origin remote | `git@github.com:Sonic-Web-Dev/evercline.git` (already renamed; no fix needed) |
| upstream remote | `git@github.com:cline/cline.git` (read-only; never fetched/merged during this work) |

## Remote refs at baseline (git ls-remote, 2026-12-23)

```
acf9b001dac58dcf5ae2a76c850554c53637f79f  refs/heads/fix/legacy-priority-bugs
faf6bfbd6adfdb9919a9d04f5e30b7a8499aadd8  refs/heads/integration/legacy-harness
86f463496cc814cf0055dbca4132b7f827425c53  refs/heads/legacy-cli-sdk-v2.18.0
e1bdeeff68e95734901c7a4b3a31753bae54a634  refs/heads/legacy-extension-v3.89.2
9989d14323e87ca176c90916100e9437751b9129  refs/heads/main          (upstream v4.1.30 line)
acf9b001dac58dcf5ae2a76c850554c53637f79f  refs/pull/10/head
```

Every ref matches the implementation plan's "verified starting point" exactly.
No intervening work existed to reconcile.

## Local checkout state (primary checkout — preserved, untouched)

The primary checkout at `/Users/jasonhartin/Developer/EverCline/evercline` was
found on branch `legacy-extension-v3.89.2` at `e1bdeeff6` with a heavily dirty
index: **3,395 staged deletions** and **2,553 untracked files** (the staged-
delete/untracked pairing consistent with a `git rm --cached` style operation
or an interrupted LFS-filter checkout), and the root `package.json` absent
from the working tree. Root cause contributor: `git-lfs` was **not installed**
on the machine while the repository requires the LFS filter
(`assets/docs/demo.gif`, `filter.lfs.required=true`), so checkouts in that
clone had previously failed partway.

Per the plan's "preserve all user changes" instruction and the operator's
no-git-writes policy, that checkout was left exactly as found. All
implementation work happens in an isolated linked worktree (below).

## Work branch and worktree

| Item | Value |
| --- | --- |
| Work branch | `implementation/evercline-independence` |
| Created from | `integration/legacy-harness` tip `faf6bfbd6adfdb9919a9d04f5e30b7a8499aadd8` |
| Worktree path | `/Users/jasonhartin/Developer/EverCline/evercline-worktrees/independence` |
| Checkout state | Clean; LFS file `assets/docs/demo.gif` (19,108,207 bytes) materialized after installing `git-lfs` 3.8.1 |

Toolchain deviation note: `git-lfs` 3.8.1 was installed via Homebrew during
Phase 0 because the repository cannot be checked out without it. This is an
environment repair, not a dependency change.

## Toolchain

| Tool | Version | Notes |
| --- | --- | --- |
| Node | v22.14.0 (nvm) | Repo pins Node 22 via `.tool-versions`. The shell default Node v26.15.1 fails `npm run setup` (`better-sqlite3` native build is incompatible with Node 26 V8); documented, and Node 22 used for all work |
| npm | 10.9.2 | Lockfile installs via `npm ci` (`scripts/setup-legacy.mjs`) |
| git | system git + git-lfs 3.8.1 | |
| OS | macOS (darwin arm64) | Local runs are Apple Silicon; CI provides Linux/Windows/Intel-macOS coverage |

## Backups (Phase 1, completed before any changes)

Location: `/Users/jasonhartin/Developer/EverCline/backups/2026-12-23/` (outside
every repository; not committed).

| Artifact | Verification |
| --- | --- |
| `evercline.git` (full `git clone --mirror`) | Contains all five branch refs + `refs/pull/10/head` |
| `evercline-all-refs.bundle` | `git bundle verify`: "records a complete history"; disposable restore resolved all five SHAs; sha256 recorded in `checksums.txt` |
| `ref-manifest.txt` | Matches the ls-remote table above |
| `lfs/d426d600…46d1ba` | The single LFS payload (19,108,207 bytes); sha256 of downloaded file equals the pointer OID — verified |
| `metadata/` | Paginated GitHub exports: `repo.json`, `issues.json` (10 incl. PR stub), `issue-comments.json` (9), `pr10.json`, `pr10-reviews.json` (0), `pr10-review-comments.json` (0), `workflows.json` (5), `labels.json` (10), `branches.json`, `rulesets.json`, `releases.json` (0), `milestones.json` (0) |

Not exportable: Actions secrets values (GitHub does not return plaintext);
secret *names* can be listed with admin scope if needed. No releases, no
milestones, no rulesets existed at baseline.

No backup tags or archive branches were pushed at this stage, pending the
Phase 6 release-trigger audit (EC-01.1 ordering requirement).

## Enabled GitHub workflows at baseline

| Workflow | State |
| --- | --- |
| `.github/workflows/legacy-integration.yml` | active |
| `.github/workflows/ext-vscode-test-e2e.yml` | active |
| `.github/workflows/ext-jb-test-integration.yml` | active (listed by API; file absent from integration tree — inherited registration) |
| `.github/workflows/repo-label-issues.yml` | active |
| `dynamic/github-code-scanning/codeql` | active (GitHub-managed) |

Files present in the integration tree: `legacy-integration.yml`,
`ext-vscode-test.yml`, `ext-vscode-test-e2e.yml`, `repo-label-issues.yml`,
`repo-stale-issues.yml`. Note `ext-vscode-test.yml` and
`repo-stale-issues.yml` exist as files; `repo-stale-issues.yml` does not
appear in the active list (scheduled workflows on non-default branches may
not register) — treated in Phase 6 (EC-06.3A) regardless, because promotion
to `main` would activate it.

## Unchanged baseline verification (EC-00.3)

Run in the clean worktree at `faf6bfbd6`, Node v22.14.0 / npm 10.9.2:

```
npm run setup    # npm ci in apps/vscode, webview-ui, apps/cli + husky — exit 0
npm run verify   # exit 0
```

Results (full log retained locally at `/tmp/evercline-logs/baseline-verify.log`):

| Suite | Result |
| --- | --- |
| Extension unit (`apps/vscode`, mocha) | **1,729 passing, 4 pending** (the four inherited live-Ollama cases; intentionally excluded) |
| Webview (vitest) | **177 passed** (19 files) |
| CLI/SDK (vitest) | **484 passed** (30 files) |
| CLI/SDK production build | OK — bundle-input guard confirmed `apps/vscode/src/core/task/index.ts` in both cli and sdk metafiles |
| Extension packaging | `artifacts/cline-legacy-3.89.2.vsix` (110 files, 9.9 MB) |
| Installed-package verification | All 24 PASS lines, incl. strict-consumer typecheck, approval/retry/cancellation/MCP persistence regressions |

Total 2,390 passing — identical to the totals recorded on PR #10's tested
head `acf9b001`, confirming the merge tree reproduces the tested behavior.

## Issue matrix (EC-00.2 source of truth)

| # | Title (abbrev.) | State @ baseline | Classification | Evidence in work base |
| --- | --- | --- | --- | --- |
| 1 | Update legacy Git dependencies (public advisories) | open | implemented, pending re-verification | Dependency bumps merged via PR #10; re-verify lockfiles + advisories at qualification |
| 2 | Independent approval for high-risk commands | open | implemented, verified at baseline | `CommandApprovalPolicy.test.ts` + installed-CLI safe-command PASS lines |
| 3 | Preserve valid MCP settings across concurrent/interrupted writes | open | implemented, verified at baseline | `McpSettingsStore.test.ts` + 3 installed-CLI MCP PASS lines |
| 4 | Recover MCP routing/auth after reconnect | open | implemented, verified at baseline | `McpHub.recovery.test.ts` |
| 5 | CLI recovery/resume on stale historical errors | open | implemented, verified at baseline | resume/exit-code PASS lines (exit 1 current failure, 130 cancellation) |
| 6 | Bound stalled streams; cancellation settles | open | implemented, verified at baseline | `Task.streamLifecycle.test.ts` + idle-timeout PASS lines |
| 7 | MCP tools with all auto-approval off (investigation) | open | still investigating | Stale-approval routing fixed (PR #10); broader extension-UI path unproven |
| 8 | Nested Git metadata across checkpoints (investigation) | open | still investigating | Checkpoint integrity tests pass; killed-process/Windows-locking cases unproven |
| 9 | Rejecting a legacy file-edit restore (investigation) | open | still investigating | Rollback fixes merged; formatter/autosave/notebook races unproven |

#1–#6 are closed only in Phase 10 after the acceptance matrix passes on the
exact EverCline candidate. #7–#9 remain open investigations and are exempted
from stale automation in Phase 6.

## Applicable local instructions found in the tree

`CLAUDE.md`, `.clinerules/` (upstream-era agent rules), `.github/` workflow
docs, `docs/legacy-priority-fixes.md`, `docs/legacy-streaming.md`,
`VALIDATION.md` (historical; superseded by the new qualification in Phase 7),
and inherited agent skill directories (`.agents/`, `.claude/`, `.codex/`,
`.cline/`) that describe **upstream v4 workflows** — treated as documentation,
not authorization (notably the publish-cli skill and release workflow docs,
retired in Phase 6 / EC-06.3).

## Deviations from the implementation plan

1. `git-lfs` had to be installed (plan did not anticipate the local absence).
2. Shell-default Node 26 is incompatible with `better-sqlite3`; all commands
   pinned to Node 22 via nvm per the repo's `.tool-versions`.
3. The primary checkout's dirty state (above) — worked around via a linked
   worktree; nothing in it was modified or committed.
4. `ext-jb-test-integration.yml` is registered as active in the Actions API
   even though no such file exists on the integration tip — inherited from an
   earlier branch; reviewed in Phase 6.

No other deviations. All plan starting facts verified correct.
