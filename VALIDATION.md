# Legacy harness integration validation

Date: December 20, 2026. Branch: `integration/legacy-harness`.

## Provenance and scope

- Extension: upstream v3.89.2, commit `e1bdeeff68e95734901c7a4b3a31753bae54a634`.
- CLI and bundled SDK: upstream CLI v2.18.0, commit `86f463496cc814cf0055dbca4132b7f827425c53`.
- Canonical runtime: `apps/vscode/src/core/task` and its controller/services. Both CLI and SDK esbuild input manifests verify this source is bundled and the replacement `sdk/packages` engine is absent.
- Fork identities: extension `sonic-ninja.cline-legacy` version 3.89.2; local npm tarball `cline` version 2.18.0-legacy.1. The npm package is private to prevent accidental registry publishing.
- Runtime target: Node.js 22. Validation uses Linux x64. CLI bundles target Node 22.

The integration also fixes legacy SDK prompt cancellation/continuation, watcher cleanup, and polling waits left behind when a task is permanently disposed. Regular aborted tasks can still display resume prompts; expected cancellation is consumed only for detached tasks, while unexpected errors remain visible. ACP protocol support is pinned to `@agentclientprotocol/sdk` 0.21.1, the earliest checked release with NodeNext-compatible public declarations; the Cline task/controller harness remains the v3 source.

## Reproduce

```sh
npm run setup
npm run verify
```

The combined workflow installs pinned dependencies, generates protocol bindings, typechecks source, runs unit tests, builds the products, packages the VSIX, and installs the CLI/SDK tarball in a clean consumer. The tarball consumer typechecks declarations with `strict: true` and `skipLibCheck: false` and runs the real SDK with a deterministic loopback model endpoint.

## Results

| Check | Result |
| --- | --- |
| CLI production build, source typecheck, and SDK declaration emit | Passed |
| Final CLI/SDK bundle rebuild under Node 22.24.0 | Passed; canonical legacy Task verified in both bundles |
| Extension unit suite under Node 22.24.0 | Passed on the final source: 1,477 tests; 4 upstream pending tests |
| CLI unit suite under Node 22.24.0 | Passed: 431 tests across 28 files |
| Extension registry/manifest consistency | Passed: 3 tests, included in extension total |
| SDK lifecycle regressions | Passed: 11 tests, included in CLI total |
| Shared StateManager lifecycle after shutdown fix | Passed: 2 focused tests |
| Task ask/resume/disposal lifecycle | Passed: 11 focused tests |
| ACP terminal numeric output limits | Passed: 5 tests, included in CLI total |
| Final VSIX production build and package | Passed: source and webview typechecks, webview production build, lint/proto lint, extension bundle, VSIX creation and archive inspection |
| Clean-consumer tarball checks | Passed: fresh npm install, strict NodeNext declarations, CLI version/help/auth/headless execution, SDK permission/file-write loop, continuation, cancelled-prompt settlement, shutdown and natural process exit |
| Staged-change secret scan | Passed with gitleaks 8.24.2; the Git commit hook repeats the scan and source typechecks |

Initial concurrent runs exposed two extension hook-test timeouts and an unbounded CLI import timeout. The final Node 22 extension run passed unchanged timeouts; bounding CLI workers to two resolved the import timeout. A final CLI source-import check also exceeded its 30-second limit when compiler work overlapped. The unchanged default two-worker suite was rerun in a quiet environment and passed all 431 tests. The restored ChatView test mock also needed to preserve the newly used `child_process.execFile` export. Its seven tests and the full CLI rerun pass.

The final full extension unit run used `TS_NODE_TRANSPILE_ONLY=true` for runtime execution; independent strict extension and CLI source typechecks, strict focused lifecycle tests, and the public SDK declaration checks also passed. This did not change the repository test configuration.

## Scope limits

This validation does not assert live model-provider behavior, hosted Cline account/OAuth acceptance of the fork identity, editor UI installation, JetBrains integration, or a macOS/Windows native-binary matrix. Shared `cline.*` editor settings are intentionally retained. Simultaneous operation with the official extension has not been exercised.

The legacy SDK does not support loading persisted sessions or applying session-scoped MCP servers passed to `newSession`; it advertises `loadSession: false`. The CLI's persistent history and MCP configuration paths remain. The packaged smoke test uses fresh sessions and does not assert those integrations.

The four pending extension tests cover Ollama successful responses, timeout handling, retry handling, and stream-processing errors. They were skipped because no Ollama server was available, and are not included in the passing total.

The new GitHub Actions workflow has been added but has not run on GitHub, because the integration branch has not yet been published.

## Publication

The original release reference branches remain intact. GitHub publication of the integration commit requires the connected GitHub app to have access to `Sonic-Ninja/cline-v3`. At preparation time, writes to that repository returned `403 Resource not accessible by integration`; the connected installations listed organization accounts only.
