# kanon

Adaptive, idempotent CLI wizard that sets up and maintains Poteto Pyramid verification loops across repositories.

## Quick start (first time)

Inside any project repository you want to set up or update:

```sh
cd /path/to/your-project
npx github:<your-github-user>/kanon
```

That is the only command someone needs to run once `kanon` is pushed to GitHub (works with private repositories too when SSH or `gh` auth is set up).

### Optional: install globally once

If you run `kanon` across many repos, install it globally once so you can type `kanon` directly:

```sh
# Directly from GitHub (no manual clone)
pnpm add -g github:<your-github-user>/kanon

# Or from a local clone of this repo
git clone <repo-url> ~/git/kanon
cd ~/git/kanon
pnpm install
pnpm run build
pnpm link --global
```

Then inside any new or existing project:

```sh
cd /path/to/your-project
kanon
```

To preview everything without writing files or calling an agent CLI:

```sh
kanon --dry-run
```

## How `kanon` adapts automatically

You do not need to remember separate `init`, `upgrade`, `add`, or `bootstrap` commands.

- **First run (no `.kanon.json`):** Walks through shared skills, Poteto Pyramid components, your local agent CLI (`claude`, `codex`, `opencode`, `copilot`), shows the plan, writes the deterministic layers, generates and validates the repo-specific skills, and runs `./check.sh`.
- **Returning repo (`.kanon.json` exists):** Reads your existing setup, reports outdated managed presets, pending or outdated skills, and uninstalled components, then lets you update presets and sync skills, add more components, or change settings. Already up-to-date items are skipped automatically.

## Helper commands

```sh
kanon                   # Main adaptive wizard (setup, update, add components, sync skills)
kanon --dry-run         # Preview the wizard and plan without changing anything
kanon status            # Read-only Pyramid scorecard and git drift check
kanon doctor            # Verify Node, package manager, local agent CLIs, and ./check.sh
kanon agent-plan        # Internal bridge command for manual /kanon-bootstrap runs
```

## Components (Poteto Pyramid order)

1. **Codebase Shape:** `strict-types`, `domain-model`, `codemods`
2. **Static Analysis & Gates:** `lint-rules`, `import-boundaries`, `dead-code`, `check-gate`
3. **Testing & Verification:** `test-harness`, `runtime-verification`, `debug-skill`, `ui-fuzzing-bombadil`, `formal-verification`
4. **Prose:** `agents-md-minimal`, `maintenance-skills`
5. **Human Review:** `pr-proof-contract`

## Idempotency & ownership

- **`managed`** (`.kanon/*.base.*`, upkeep skills): auto-upgraded on re-run when unmodified; conflicts prompt you (`keep`, `backup-overwrite`, or `overwrite`) instead of silently clobbering edits.
- **`merged`** (`package.json`, `AGENTS.md`, `.gitignore`, PR template, CI workflow): structured JSON key edits or `kanon:begin` / `kanon:end` marker blocks.
- **`scaffold-once`** (`eslint.config.mjs`, `GLOSSARY.md`, `verify-<app>`, `debug-<app>`, `verification/bombadil/spec.ts`): owned by your repo after creation; repo-specific skills track git drift via `syncCommit`.
