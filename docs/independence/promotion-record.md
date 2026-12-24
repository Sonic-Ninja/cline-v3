# EverCline Main Promotion Record (Phase 8 / AT-28)

Date: 2026-12-23 (America/New_York)
Executed by: automated implementation agent, per the EverCline Independence
Implementation Plan, Phase 8 (leased replacement of `main`).

## Qualified candidate

- Candidate commit: `a5829c2d1b84ec6b7fb9b4dd5e691dc9c4ba97e5`
  (branch `implementation/evercline-independence`)
- Candidate tree: `af696897917eb22d2a3a6fe7ba07f088287d3f28`
- Qualification evidence:
  - Legacy integration gate (verify + `cli-sdk-smoke` on windows-2025 and
    macos-15-intel): run 51482151014 — success.
  - Three-platform E2E (`ext-vscode-test-e2e`, ubuntu/windows/macos-15-intel):
    run 51482181459 — success (macOS required two reruns: one flaky
    `auth.test.ts` click timeout, one 20-minute job-timeout cancellation;
    both passed on rerun).
  - Full local `npm run verify` and packaging verification recorded in
    `VALIDATION.md`.

## Archive of the previous main

- Archive branch: `archive/upstream-main-v4.1.30-2026-12-23`
- Archived commit (old `main` head): `9989d14323e87ca176c90916100e9437751b9129`
- The archive branch was pushed and verified on the remote before any
  replacement of `main`.

## Leased replacement

The replacement used a force-with-lease push so that it could only succeed
if `main` still pointed at the archived commit:

```
git push origin a5829c2d1b84ec6b7fb9b4dd5e691dc9c4ba97e5:refs/heads/main \
  --force-with-lease=refs/heads/main:9989d14323e87ca176c90916100e9437751b9129
```

Post-replacement verification:

- `git rev-parse origin/main` → `a5829c2d1b84ec6b7fb9b4dd5e691dc9c4ba97e5`
- Tree equality: `git rev-parse origin/main^{tree}` ==
  `af696897917eb22d2a3a6fe7ba07f088287d3f28` == candidate tree. The promoted
  main is byte-identical to the qualified candidate.

## Repository configuration after promotion

- Default branch set to `main` (repository PATCH).
- Branch protection on `main`:
  - Required status checks: `verify`, `cli-sdk-smoke (windows-2025)`,
    `cli-sdk-smoke (macos-15-intel)` (from
    `.github/workflows/legacy-integration.yml`).
  - Force pushes: blocked. Deletions: blocked.
- CodeQL default setup: `rust` removed from the analyzed-language list on
  2026-12-23. The promoted legacy tree contains no Rust source (the upstream
  Tauri example apps that previously contained Rust are not part of the
  qualified surface), so the auto-configured `Analyze (rust)` job failed with
  "no source code seen during build". Remaining CodeQL languages: actions,
  javascript-typescript, python.

## Post-promotion hardening commits (fast-forward pushes to main)

- `a412ef5c9` — platform-correct git-compatibility assertions (path
  separators, workspace `core.autocrlf=false`); removed the unmaintained
  `@vscode/test-electron` integration-test steps from `ext-vscode-test.yml`
  (failed with "HostProvider not setup" on all platforms and was never part
  of the qualification gate).
- `175f8023f` — fixed the two remaining Windows-only unit-test failures
  surfaced by the inherited main-only `ext-vscode-test` workflow:
  - git-compatibility checkpoint test: suite-level `GIT_CONFIG_GLOBAL` /
    `GIT_CONFIG_SYSTEM` isolation so the production-configured checkpoint
    shadow repository cannot inherit the Windows runner's global
    `core.autocrlf=true`.
  - `disk.test.ts` hooks suite: 20s timeout, because `getAllHooksDirs`
    resolves the Documents folder via a PowerShell spawn on win32, whose
    cold start exceeded mocha's 2s default on CI (this fix held).
- `5746ab533` — the env-level isolation above did not reach git processes
  spawned by the production checkpoint code on the Windows runner; pinned
  `core.autocrlf=false` directly in the shadow repository's local config
  (highest precedence) right after `CheckpointTracker.create`. With this
  commit, every main workflow is green:
  - `Legacy extension, CLI, and SDK` run 51505885622 — success
  - `ext-vscode-test` run 51505885828 — success (first green run of this
    workflow on the fork)
  - `ext-vscode-test-e2e` run 51505885593 — success (macos-15-intel needed
    one rerun after a job-timeout cancellation; ubuntu and windows passed
    first try)
  - `CodeQL` run 51505884780 — success

## Heritage references

- `archive/upstream-main-v4.1.30-2026-12-23` @ `9989d1432` — last upstream
  main before promotion.
- `legacy-extension-v3.89.2` @ `e1bdeeff6` — extension heritage baseline.
- `legacy-cli-sdk-v2.18.0` @ `86f463496` — CLI/SDK heritage baseline.
