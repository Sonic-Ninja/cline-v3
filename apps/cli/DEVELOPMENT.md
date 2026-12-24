# EverCline CLI

The EverCline CLI, maintained in [Sonic-Web-Dev/evercline](https://github.com/Sonic-Web-Dev/evercline). Run EverCline tasks directly from the terminal with the same underlying functionality as the VS Code extension.

## Features

- **Reuses Core Codebase**: Shares the same Controller, Task, and API handling as the VS Code extension
- **Terminal Output**: Displays Cline messages directly in your terminal with colored output
- **Task History**: Access your task history from the command line
- **Configurable**: Use custom configuration directories and working directories
- **Image Support**: Attach images to your prompts using file paths or inline references

> This repository packages `@sonic-web-dev/evercline@1.0.0`. Upstream npm/Homebrew instructions install official Cline's replacement harness instead; use the local tarball described in [README.md](./README.md).

## Prerequisites

- Node.js 22 (matching the repository `.nvmrc`)
- npm
- The shared extension and CLI dependencies installed with `npm run setup`

## Installation

From the repository root:

```bash
# Install all dependencies first
npm run setup

# Ensure protos are generated
npm run generate

# Build and link the CLI globally
npm --prefix apps/cli run link
```

## Usage

### Interactive Mode (Default)

When you run `evercline` without any command, it launches an interactive welcome prompt:

```bash
# Launch interactive mode
evercline

# Or run a task directly
evercline "Create a hello world function in Python"

# With options
evercline -v --thinking "Analyze this codebase"
```

### Commands

#### `task` (alias: `t`)

Run a new task with a prompt.

```bash
evercline task "Create a hello world function in Python"
evercline t "Create a hello world function"
```

**Options:**

| Option | Description |
|--------|-------------|
| `-a, --act` | Run in act mode |
| `-p, --plan` | Run in plan mode |
| `-y, --yolo` | Enable yolo mode (auto-approve actions) |
| `-m, --model <model>` | Model to use for the task |
| `-i, --images <paths...>` | Image file paths to include with the task |
| `-v, --verbose` | Show verbose output including reasoning |
| `-c, --cwd <path>` | Working directory for the task |
| `--config <path>` | Path to Cline configuration directory |
| `-t, --thinking` | Enable extended thinking (1024 token budget) |

**Examples:**

```bash
# Run in plan mode with verbose output
evercline task -p -v "Design a REST API"

# Use a specific model with yolo mode
evercline task -m claude-sonnet-4-5-20250929 -y "Refactor this function"

# Include images with your prompt
evercline task -i screenshot.png diagram.jpg "Fix the UI based on these images"

# Or use inline image references in the prompt
evercline task "Fix the layout shown in @./screenshot.png"

# Enable extended thinking for complex tasks
evercline task -t "Architect a microservices system"

# Specify working directory
evercline task -c /path/to/project "Add unit tests"
```

#### `history` (alias: `h`)

List task history with pagination support.

```bash
evercline history
evercline h
```

**Options:**

| Option | Description |
|--------|-------------|
| `-n, --limit <number>` | Number of tasks to show (default: 10) |
| `-p, --page <number>` | Page number, 1-based (default: 1) |
| `--config <path>` | Path to Cline configuration directory |

**Examples:**

```bash
# Show last 10 tasks (default)
evercline history

# Show 20 tasks
evercline history -n 20

# Show page 2 with 5 tasks per page
evercline history -n 5 -p 2
```

#### `config`

Show current configuration including global and workspace state.

```bash
evercline config
```

**Options:**

| Option | Description |
|--------|-------------|
| `--config <path>` | Path to Cline configuration directory |

#### `auth`

Authenticate a provider and configure what model is used.

```bash
evercline auth
```

**Options:**

| Option | Description |
|--------|-------------|
| `-p, --provider <id>` | Provider ID for quick setup (e.g., openai-native, anthropic) |
| `-k, --apikey <key>` | API key for the provider |
| `-m, --modelid <id>` | Model ID to configure (e.g., gpt-4o, claude-sonnet-4-5-20250929) |
| `-b, --baseurl <url>` | Base URL (optional, only for openai provider) |
| `-v, --verbose` | Show verbose output |
| `-c, --cwd <path>` | Working directory for the task |
| `--config <path>` | Path to Cline configuration directory |

**Examples:**

```bash
# Interactive authentication
evercline auth

# Quick setup with provider and API key
evercline auth -p anthropic -k sk-ant-xxxxx

# Full quick setup with model
evercline auth -p openai-native -k sk-xxxxx -m gpt-4o

# OpenAI-compatible provider with custom base URL
evercline auth -p openai -k your-api-key -b https://api.example.com/v1
```

### Global Options

These options are available for the default command (running a task directly):

| Option | Description |
|--------|-------------|
| `-v, --verbose` | Show verbose output |
| `-c, --cwd <path>` | Working directory |
| `--config <path>` | Configuration directory |
| `--thinking` | Enable extended thinking (1024 token budget) |

## Development

### Quick Start

```bash
# 1. Install extension, webview, and CLI dependencies, then generate shared types
npm run setup
npm run generate

# 2. Build and link globally so you can run `evercline` from anywhere
npm --prefix apps/cli run link

# 3. Test it
evercline --help
```

### Scripts

Run these from the repository root:

| Script | Description |
|--------|-------------|
| `npm run setup` | Install extension, webview, and CLI dependencies |
| `npm run build:cli` | Generate protos and build production CLI and SDK bundles |
| `npm --prefix apps/cli run link` | Build and link the CLI globally |
| `npm --prefix apps/cli run unlink` | Remove the global `evercline` symlink |
| `npm run dev:cli` | Rebuild bundles when source files change |
| `npm run test:cli` | Run CLI and SDK unit tests |
| `npm run verify:package` | Check the packed artifact in an independent consumer |

### Development Workflow

1. Run `npm run generate` and `npm --prefix apps/cli run link` once.
2. Start `npm run dev:cli` and edit files in `apps/cli/src/` or the shared `apps/vscode/src/` core.
3. Run `evercline` in another terminal to try changes.
4. Run `npm run typecheck` and `npm run test:cli` before packaging. Watch mode rebuilds bundles; it does not run TypeScript checks or regenerate declarations.
5. Run `npm --prefix apps/cli run unlink` when you no longer need the global link.

### Proto Generation

The CLI uses proto-generated types for message passing (same as the VS Code extension). If you modify any `.proto` files, run:

```bash
npm run generate
```

This generates shared TypeScript files under `apps/vscode/src/generated/` and `apps/vscode/src/shared/proto/`. Do not regenerate them concurrently with a build.

## Package

The package is private (not published to npm). Build it from the repository root and create a local installable tarball:

```bash
npm run build:cli
npm --prefix apps/cli run package
npm run verify:package
```

Use the resulting `apps/cli/dist/sonic-web-dev-evercline-1.0.0.tgz` for installation or release assets. Upstream npm and Homebrew releases do not preserve EverCline's harness.

## Architecture

The CLI executable (`src/index.ts`) and SDK export (`src/exports.ts`) bundle the canonical controller, task engine, storage, and API implementations in `apps/vscode/src`. Each host supplies its own UI and host bridge adapters. Both bundles include the same shared task engine used by the v3 extension.

The CLI and SDK run the engine within the host process. Terminal adapters provide alternatives to VS Code APIs such as file dialogs and clipboard access. Host capabilities can differ; shared source does not imply every extension UI feature is available in the terminal or SDK.

### Key Files

| File | Purpose |
|------|---------|
| `src/index.ts` | Entry point, command definitions |
| `src/components/App.tsx` | Main React Ink app |
| `src/components/ChatView.tsx` | Task conversation UI |
| `src/controllers/CliWebviewProvider.ts` | Bridges core messages to terminal output |
| `src/vscode-context.ts` | Mock VS Code extension context for core compatibility |
| `src/vscode-shim.ts` | Shims for VS Code APIs that core depends on |
| `src/constants/colors.ts` | Terminal color definitions |

### React Ink

The CLI uses [React Ink](https://github.com/vadimdemedes/ink) for its terminal UI. This lets us build the interface with React components that render to the terminal. Key patterns:

- Components in `src/components/` render terminal UI
- Hooks in `src/hooks/` manage terminal-specific state (size, scrolling)
- The `useStateSubscriber` hook subscribes to core state changes

## Configuration

The CLI stores its data in `~/.evercline/data/` by default:

- `globalState.json`: Global settings and state
- `secrets.json`: API keys and secrets
- `workspace/`: Workspace-specific state
- `tasks/`: Task history and conversation data

Override with the `--config` option or `EVERCLINE_DIR` environment variable (`EVERCLINE_DATA_DIR` and `EVERCLINE_LOG_DIR` override the data and log subdirectories).

## Troubleshooting

### Build Errors

If you encounter build errors:

```bash
# Make sure all deps are installed
npm run setup

# Regenerate proto types
npm run generate

# Then rebuild
npm run build:cli
```

### "command not found: evercline"

The CLI isn't linked globally. Run:

```bash
npm --prefix apps/cli run link
```

### Changes Not Reflected

If your code changes aren't showing up:

1. Make sure watch mode is running (`npm run dev:cli`)
2. Check for TypeScript errors in the watch output
3. Try unlinking and relinking: `npm --prefix apps/cli run unlink && npm --prefix apps/cli run link`

### Import Errors from Core

The CLI imports from `@core/`, `@shared/`, etc. These paths are defined in `apps/cli/tsconfig.json` and resolve to the one shared source tree in `apps/vscode/src`. Run `npm run setup` and `npm run generate` from the repository root before building.
