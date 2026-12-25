# ADR-0002: Per-project profile (.evercline/project.json)

- Status: Accepted
- Date: 2026-12-24
- Relates to: ADR-0001 (architecture baseline)

## Context

EverCline previously shared one global model configuration and one global set
of skills/rules across every VS Code window, CLI session, and SDK consumer.
Teams needed:

1. a **per-project model/provider pin** (e.g. "this repo always uses Bedrock
   Claude Sonnet in us-east-1"), committed to git and applied uniformly across
   all surfaces;
2. a way to scope which **global skills and rules** apply to a project; and
3. a **per-project identifier on AWS Bedrock calls** so usage can be attributed
   per project in Bedrock model invocation logs (CloudWatch/S3).

The `StateManager` already resolves settings through a layered precedence
(`remote config > session override > task settings > global`), and all three
surfaces obtain their `ApiConfiguration` through `StateManager.getApiConfiguration()`
→ `buildApiHandler()`. That seam makes a declarative per-project override layer
cheap and uniform.

## Decision

### 1. Project profile file

A project may commit `<workspace>/.evercline/project.json`:

```json
{
  "projectId": "sonic-optic",
  "meta": { "version": "1.4.2", "team": "platform" },
  "model": {
    "planModeApiProvider": "bedrock",
    "planModeApiModelId": "anthropic.claude-sonnet-4-5-20250929-v1:0",
    "actModeApiProvider": "bedrock",
    "actModeApiModelId": "anthropic.claude-sonnet-4-5-20250929-v1:0",
    "awsRegion": "us-east-1"
  },
  "skills": ["adr-process", "code-review"],
  "rules": ["network", "storage"]
}
```

- All fields optional. `model` keys must be valid `ApiHandlerOptionSettings`
  keys; **secret keys are rejected** at load time (credentials stay in the
  local secrets store).
- `skills` / `rules`, when present, are a **strict whitelist of GLOBAL**
  skills (by name) and global rules (by file name, extension optional). When
  omitted, global skills/rules follow the user's normal toggles. Project-local
  skills and `.clinerules/` content are never restricted by the whitelist.
- `meta` is a free-form string map merged into Bedrock `requestMetadata`.
- **Dynamic tokens**: `projectId` and `meta` values may contain `${git.branch}`
  and `${git.repo}` tokens, resolved at load time by reading the workspace's
  `.git/HEAD` and git config directly from the filesystem (worktree-aware, no
  `git` subprocess). An entry with unresolvable tokens is dropped with a
  warning — a literal `${...}` is never sent to Bedrock. StateManager also
  watches `.git/HEAD` so a branch switch re-resolves tokens mid-session
  (and the controller rebuilds the active task's API handler).
- Loader: `src/core/storage/project-profile.ts` (validation is fail-open per
  field; a malformed file is logged and ignored, never breaks startup).

### 2. StateManager layer

`StorageContext` now carries `workspacePath`; `StateManager.initialize()` loads
the profile and watches it with chokidar (live reload, same pattern as the
taskHistory watcher). The settings precedence becomes:

```
remote config > project profile > session override > task settings > global
```

Because `getApiConfiguration()` is the single source for `buildApiHandler()`
across VS Code, CLI, and SDK, the model override applies to all surfaces with
no per-surface code.

### 3. Bedrock usage attribution

- `ApiHandlerOptions` gains `projectId` and `projectMeta`, populated from the
  profile by `constructApiConfigurationFromCache()`.
- `AwsBedrockHandler` attaches a sanitized `requestMetadata`
  (`projectId`, `taskUlid`, plus `meta` entries; Converse limits enforced:
  ≤16 pairs, ≤256 chars, allowed character set) to **every
  `ConverseStreamCommand`/`ConverseCommand`**. These pairs appear verbatim in
  Bedrock model invocation logs, enabling per-project CloudWatch Logs Insights
  queries.
- The Bedrock client `userAgentAppId` is suffixed with the projectId so
  CloudTrail entries are attributable too — this also covers the DeepSeek R1
  `InvokeModelWithResponseStream` path, which has no `requestMetadata` support.

> Operational note: Bedrock **model invocation logging** must be enabled on the
> AWS account (one-time setting) for `requestMetadata` to appear in logs.

## Alternatives considered

- **Workspace-state model keys** (extend `workspaceState.json`): rejected —
  not committable to git, invisible to teammates, and would require UI plumbing
  for every model key.
- **Per-surface config files** (CLI flag file + VS Code setting): rejected —
  duplicates logic and drifts between surfaces; the StateManager layer gives
  one implementation for all three.
- **Bedrock inference profiles / cost allocation tags** for attribution:
  complementary but requires AWS-side resource management per project;
  `requestMetadata` works with zero AWS resource changes.

## Consequences

- Projects can pin model/provider/region in git; the webview settings UI shows
  effective values (profile wins silently in v1 — no editor UI, by decision).
- Known secret keys (API keys, tokens — anything in `SecretKeys`) are rejected
  at load, so the committed file cannot override the local secrets store. This
  does not prevent a user from pasting a sensitive value into a non-secret
  string field; `.evercline/project.json` is committed code and should be
  reviewed like any other file.
- Whitelists give projects deterministic prompt composition from global
  skills/rules.
- Bedrock usage is queryable per project:
  `filter requestMetadata.projectId = "sonic-optic" | stats sum(input.inputTokenCount), sum(output.outputTokenCount)`.

## Verification

- `apps/vscode`: `npx tsc --noEmit` clean.
- Unit suite: 1766 passing (includes new `project-profile.test.ts` — schema
  validation, loader, metadata sanitization — and new `bedrock.test.ts` cases
  asserting `requestMetadata` attachment/omission and `userAgentAppId` tagging).

## Files

- `apps/vscode/src/core/storage/project-profile.ts` (new — schema, loader, metadata helpers)
- `apps/vscode/src/core/storage/StateManager.ts` (profile cache, watcher, precedence)
- `apps/vscode/src/shared/storage/storage-context.ts` (`workspacePath` on StorageContext)
- `apps/vscode/src/shared/api.ts` (`projectId`/`projectMeta` on ApiHandlerOptions)
- `apps/vscode/src/core/api/index.ts` (pass-through to Bedrock handler)
- `apps/vscode/src/core/api/providers/bedrock.ts` (requestMetadata + userAgentAppId)
- `apps/vscode/src/core/context/instructions/user-instructions/skills.ts` (global skills whitelist)
- `apps/vscode/src/core/context/instructions/user-instructions/cline-rules.ts` (global rules whitelist)
- `apps/vscode/src/core/task/index.ts`, `.../SubagentRunner.ts`, `.../UseSkillToolHandler.ts` (whitelist wiring)
- Tests: `apps/vscode/src/core/storage/__tests__/project-profile.test.ts`,
  `apps/vscode/src/core/api/providers/__tests__/bedrock.test.ts`,
  `apps/vscode/src/core/task/tools/subagent/__tests__/SubagentRunner.test.ts`
