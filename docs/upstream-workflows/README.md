# Upstream-only workflow reference

`ext-jb-test-integration.yml` is retained here for provenance. It dispatches integration tests to `cline/intellij-plugin` using the upstream GitHub App and is not an executable workflow in this fork. It does not validate the legacy VS Code extension, CLI, or SDK. Its privileged `pull_request_target` trigger was rejected by GitHub policy before its upstream-only job condition could be evaluated.

The fork keeps `legacy-integration.yml` and `ext-vscode-test-e2e.yml` active for the shared v3 harness and all three supported products. No repository security policy is relaxed. Archived workflow failures remain in historical Actions runs.
