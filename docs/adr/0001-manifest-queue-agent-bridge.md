# 0001. Manifest Queue + CLI Subcommand Bridge for Hybrid Components

## Status

Accepted

## Context

Some verification components (`lint-rules`, `import-boundaries`, `dead-code`, `check-gate`) are 100% deterministic and should run with zero LLM tokens. Others (`runtime-verification`, `debug-skill`, `domain-model`, custom Bombadil specs, formal TLA+/Lean models) require reading the target repository, running the app, and proving behavior interactively.

We also work across multiple agent harnesses (T3 Code, GitHub Copilot desktop, Claude Code, Codex, Antigravity) without depending on Cursor-only or Grok-only automation.

## Decision

Split every Hybrid component cleanly at `.kanon.json`:

1. The deterministic CLI installs dependencies, scaffolds directories, and records structured `pendingAgentTasks` inside `.kanon.json`.
2. Any agent harness runs `/kanon-bootstrap`, which calls `kanon agent-plan --json` to read pending tasks in Poteto Pyramid order.
3. After authoring and proving each artifact end-to-end, the agent closes the task via `kanon agent-plan --complete <component> --covered <glob...>` rather than editing `.kanon.json` by hand.
4. Optional `--run-agent <adapter>` headless execution reuses the exact same manifest queue.

## Consequences

- Zero vendor lock-in and zero LLM credentials inside the CLI.
- Manifest schema integrity and `syncCommit` stamps stay enforced by Zod and Git inside `kanon`.
- Re-running `kanon status` or `kanon` later detects code drift deterministically against `syncCommit` and points to the matching `maintain-*` skill.
- Static Components reuse the same queue for **Merge/wire preset**: a Static-config Merge Task (`agentTask.merge`) asks the agent to wire a `.kanon/...` preset into an existing config. Its deterministic validator checks that the target references the preset, both in automated runs and in `kanon agent-plan --complete`. A pending task whose target already references the preset is marked completed on the next `kanon` run.
