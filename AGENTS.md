# Vanta Project Development Guide

## Overview

Vanta is a TypeScript/Node.js coding agent with a terminal UI. The CLI assembles a model client, an agent, and seven local tools. It supports the OpenAI Responses API and Anthropic Messages API; provider configuration comes from environment variables.

## Repository Map

- `src/index.ts`: CLI entry point; loads `.env`, selects the provider, registers tools, builds the system prompt, and starts the TUI.
- `src/prompt/system-prompt.ts`: base prompt, enabled-tool descriptions, and project instructions. At startup it loads nonempty `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, and `CLAUDE.MD` from the **current working directory** in that order; it does not recursively search subdirectories.
- `packages/agent/index.ts`: conversation loop, streamed model events, tool-call execution, cancellation, and context management. `client/` contains the model-client interface and the OpenAI/Anthropic adapters; `context-budget.ts` and `compaction.ts` handle token budgets and conversation summaries.
- `packages/tool/base.ts` and `packages/tool/index.ts`: tool contracts, registration, argument parsing/schema validation, execution, and tool results. `bash/`, `read/`, `write/`, `edit/`, `grep/`, `find/`, and `ls/` implement the built-in tools; `utils/` holds shared helpers.
- `packages/tui/index.ts`: terminal UI and agent event handling. `components/` contains chat/editor/footer widgets, `commands/` contains slash commands (currently `/effort`), and `keybindings.ts` defines custom shortcuts.
- `tests/`: intended location for `*.test.ts` tests; currently contains no test files.
- `dist/`: generated build output. `package.json`, `tsconfig.json`, `tsdown.config.ts`, and `pnpm-workspace.yaml` define scripts, type checking, building, and the workspace.

## Running and Configuration

- Use a Node.js version compatible with `^20.19.0 || >=22.12.0` and install dependencies with `pnpm install`.
- Set `VANTA_PROVIDER` to `openai` or `anthropic` (defaults to OpenAI for any other value). Configure the selected provider with `OPENAI_API_KEY`, `OPENAI_MODEL`, and optionally `OPENAI_BASE_URL`, or the corresponding `ANTHROPIC_*` variables. See `.env.examle` (the filename is spelled this way in the repository). Do not commit `.env` or credentials.
- `pnpm start` runs the CLI from source with `tsx`; `pnpm run build` builds the executable into `dist/`. Run the CLI from the project directory when you want this `AGENTS.md` included in its prompt.

## Development Guidelines

- Use TypeScript and preserve the existing module boundaries and local code style. Write code comments in Chinese.
- Keep provider-specific API details in `packages/agent/client/`; use the shared `ModelClient` interface for agent behavior. When adding a tool, define it with the existing `BaseTool` contract and JSON input schema, export/register it through `packages/tool/index.ts` and `src/index.ts`, and let the prompt derive its description from registered tool definitions.
- Keep user-facing TUI behavior in `packages/tui/`; route model output and tool activity through agent events rather than calling the UI from the agent.
- Do not edit `dist/` or `node_modules/` directly. Do not modify `README.md` unless the user explicitly requests it.
- After code changes, run checks appropriate to the scope:

```bash
pnpm run typecheck
pnpm test
pnpm run build
```

`pnpm test` targets `tests/*.test.ts`; the test directory is currently empty, so this command may fail until tests are added. For documentation-only changes, code checks are optional.
