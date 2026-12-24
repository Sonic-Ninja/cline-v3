# EverCline release checklist

Every release of EverCline (extension VSIX and CLI/SDK tarball) follows this checklist. Publication to a marketplace or npm is a separate, deliberate human action outside CI; this repository only builds and verifies.

## 1. Qualify the tree

- [ ] Clean checkout of the candidate commit (no uncommitted changes, Node 22, npm).
- [ ] `npm run setup` succeeds.
- [ ] `npm run verify` exits 0 (typecheck → extension/webview/CLI tests → CLI build → extension packaging → installed-consumer verification).
- [ ] CI green on the candidate: `legacy-integration.yml` (Linux verify + Windows/Intel-macOS CLI/SDK smoke) and `ext-vscode-test-e2e.yml` (three-platform E2E).
- [ ] No new `critical`/`major` scanner or gitleaks findings.

## 2. Identity and independence gates (must all hold)

- [ ] Extension manifest: name `evercline`, publisher `sonic-web-dev`, displayName `EverCline` (packaging script hard-fails otherwise).
- [ ] CLI package: `@sonic-web-dev/evercline`, `bin.evercline` present, `bin.cline` absent (verify script asserts).
- [ ] Bundle provenance: extension and CLI/SDK bundles include `src/core/task/index.ts` and exclude `@cline/core` (esbuild guards).
- [ ] PostHog keys/hosts remain empty; telemetry default remains `disabled`.
- [ ] Service policy constants remain false (account auth, remote config, marketplace fetch).
- [ ] Update policy: no code path installs upstream `cline` releases.
- [ ] Data paths resolve to `~/.evercline` / `Documents/EverCline`; `CLINE_DIR` is not honored.

## 3. Version and changelog

- [ ] Bump versions in `apps/vscode/package.json`, `apps/cli/package.json` (and lockfile top-levels) together.
- [ ] Update tarball/VSIX filenames in docs if the version changed.
- [ ] Add a CHANGELOG.md entry at the top (keep the historical Cline changelog below).

## 4. Artifacts

- [ ] `artifacts/evercline-<version>.vsix` — record SHA-256.
- [ ] `apps/cli/dist/sonic-web-dev-evercline-<version>.tgz` — record SHA-256.
- [ ] Update `VALIDATION.md` with the run date, counts, and checksums.

## 5. Publish (manual, outside CI)

- [ ] Confirm the destination is Sonic-Web-Dev-controlled (never the official `cline` npm package or `saoudrizwan`/Cline marketplace publisher).
- [ ] npm: remove `"private": true` only in the publish working copy, `npm publish --access public` under the `@sonic-web-dev` scope (requires scope ownership — currently provisional).
- [ ] Marketplace/OpenVSX: publish under the `sonic-web-dev` publisher only (requires publisher ownership — currently provisional).
- [ ] Attach artifacts + checksums to a GitHub release on this repository as the primary distribution channel until the identities are registered.

## 6. After release

- [ ] Tag the release commit (`vX.Y.Z`).
- [ ] Close issues shipped in the release with links to commits/CI evidence; never close open investigations without evidence.
