# EverCline v1.0.0 — release notes and publication runbook

Release commit: `5bbbf11ac782aeb6289cff501708aba8a4a1a065` (`main`). Prepared December 24, 2026 per [release-checklist.md](release-checklist.md). Everything in §1–§4 of the checklist is complete and recorded below; §5 (publish) and §6 (tag, release) are deliberate human actions — exact commands are in "Publication runbook".

## Release notes (use as the GitHub release body)

---

EverCline 1.0.0 is the first release of this independently maintained continuation of the Cline v3 harness (extension heritage: Cline v3.89.2; CLI/SDK heritage: Cline CLI v2.18.0). The original v3 Task runtime is preserved and verified at package time in both artifacts.

**Highlights**

- VS Code extension `sonic-web-dev.evercline` (**EverCline**) and CLI/SDK `@sonic-web-dev/evercline` with the `evercline` binary. The SDK keeps exporting `ClineAgent` and adds an `EverClineAgent` alias.
- Separate data home: `~/.evercline` and `Documents/EverCline` (overridable via `EVERCLINE_DIR` / `EVERCLINE_DATA_DIR` / `EVERCLINE_LOG_DIR`). The legacy `CLINE_DIR` is deliberately not honored, so EverCline and official Cline never share a store.
- Opt-in, copy-based `evercline migrate` to import an existing `~/.cline` directory (dry-run by default; never modifies the source, never overwrites destination files).
- Telemetry disabled by default with upstream PostHog keys and `data.cline.bot` destinations removed from the build; Cline-account auth, remote-config fetch, and MCP marketplace fetch are compiled off.
- No self-update to upstream `cline` releases at any version.

**Artifacts (SHA-256)**

| Artifact | SHA-256 |
| --- | --- |
| `evercline-1.0.0.vsix` | `650f94d4d55ef9ee233c5ff5590bc27eafcccbd31897bb739af401cfa9065585` |
| `sonic-web-dev-evercline-1.0.0.tgz` | `7631caab04c5c45d157f8278eda37a06bf614856133c018e71c03bd2029ebc90` |

**Install**

- Extension: download the `.vsix`, verify the checksum, then in VS Code run “Extensions: Install from VSIX…” (or `code --install-extension evercline-1.0.0.vsix`).
- CLI/SDK: download the `.tgz`, verify the checksum, then `npm install -g ./sonic-web-dev-evercline-1.0.0.tgz` (installs the `evercline` binary).

**Verification evidence**

- `npm run verify` exit 0 at the release commit: typecheck; extension 1,739 passing / 4 pending; webview 177 passing; CLI/SDK 502 passing; packaging with identity + provenance guards; 24/24 installed-consumer checks. Details: [VALIDATION.md](../../VALIDATION.md).
- CI at `5bbbf11ac` (all success): [Legacy extension, CLI, and SDK](https://github.com/Sonic-Web-Dev/evercline/actions/runs/51512943614) · [ext-vscode-test](https://github.com/Sonic-Web-Dev/evercline/actions/runs/51512943586) · [ext-vscode-test-e2e](https://github.com/Sonic-Web-Dev/evercline/actions/runs/51512943683) · [CodeQL](https://github.com/Sonic-Web-Dev/evercline/actions/runs/51512942483).
- Acceptance matrix: [docs/independence/qualification.md](qualification.md); promotion record: [docs/independence/promotion-record.md](promotion-record.md).

**Known limitations**

- No live-provider acceptance run (AT-23 open; tracked in issue #9). Validation uses a deterministic local model server.
- macOS evidence is Intel (`macos-15-intel`); no reliable GitHub-hosted ARM macOS runner. Windows headless CLI cancellation relies on process exit semantics rather than catchable SIGINT.
- The npm scope `@sonic-web-dev` and the marketplace publisher `sonic-web-dev` are provisional (unregistered). Until they are registered, this GitHub release is the primary distribution channel; nothing has been published to npm or any marketplace.
- Issues #7–#9 remain open investigations.

**Heritage**

Preserved unchanged: `legacy-extension-v3.89.2` (`e1bdeeff6`) and `legacy-cli-sdk-v2.18.0` (`86f463496`). The historical Cline changelog is retained in [CHANGELOG.md](../../CHANGELOG.md).

---

## Publication runbook (human, manual, outside CI)

Checklist state: §1 qualify ✔ (verify exit 0 Dec 24, 2026; CI green at `5bbbf11ac`), §2 identity/independence gates ✔ (manifest `evercline`/`sonic-web-dev`/`EverCline`; CLI `@sonic-web-dev/evercline` with only `bin.evercline`; provenance guards pass; PostHog empty; policy constants false; no upstream-update path; `CLINE_DIR` not honored), §3 version 1.0.0 + CHANGELOG ✔, §4 artifacts + checksums + VALIDATION.md ✔.

The artifacts live in the qualification working copy:

- `artifacts/evercline-1.0.0.vsix`
- `apps/cli/dist/sonic-web-dev-evercline-1.0.0.tgz`

Before running anything below, re-verify checksums with `shasum -a 256 <file>` against the table above.

### 1. Tag the release commit

```sh
git tag v1.0.0 5bbbf11ac782aeb6289cff501708aba8a4a1a065
git push origin v1.0.0
```

### 2. Create the GitHub release (primary distribution channel)

```sh
gh release create v1.0.0 \
  --repo Sonic-Web-Dev/evercline \
  --title "EverCline v1.0.0" \
  --notes-file docs/independence/release-notes-v1.0.0.md \
  artifacts/evercline-1.0.0.vsix \
  apps/cli/dist/sonic-web-dev-evercline-1.0.0.tgz
```

(Or trim `--notes-file` to just the "Release notes" section above.)

### 3. npm (only after the `@sonic-web-dev` scope is registered and owned)

Confirm the destination is Sonic-Web-Dev-controlled — never the official `cline` package. In a disposable publish working copy of the release commit:

```sh
cd apps/cli
# remove "private": true from package.json in this working copy only
npm publish --access public
```

### 4. Marketplace / Open VSX (only after the `sonic-web-dev` publisher is registered and owned)

```sh
npx @vscode/vsce publish --packagePath artifacts/evercline-1.0.0.vsix
npx ovsx publish artifacts/evercline-1.0.0.vsix
```

Never publish under `saoudrizwan` or any Cline-owned publisher.

### 5. After release

- Close issues shipped in v1.0.0 with links to commits/CI evidence (issues #1–#6 are already closed; #7–#9 stay open — do not close without evidence).
- If a new version is cut later, restart at §1 of [release-checklist.md](release-checklist.md).
