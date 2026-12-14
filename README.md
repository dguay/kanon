# kanon

Fully automated, idempotent CLI wizard for installing, upgrading, and maintaining Poteto Pyramid verification loops across repositories.

## Philosophy

Push every recurring check as high up the **Poteto Pyramid** as possible before spending tokens on prose or human review:

1. **Codebase Shape:** `strict-types`, `domain-model`, `codemods`
2. **Static Analysis & Gates:** `lint-rules`, `import-boundaries`, `dead-code`, `check-gate`
3. **Testing & Verification:** `test-harness`, `runtime-verification`, `debug-skill`, `ui-fuzzing-bombadil`, `formal-verification`
4. **Prose:** `agents-md-minimal`, `maintenance-skills` (`kanon-bootstrap`, `correct`, `maintain-*`, `no-prose`, `no-comments`)
5. **Human Review:** `pr-proof-contract`

## End-to-End Automated Wizard Flow

Running `kanon` in any repository executes all three phases in one pass:

1. **Deterministic Phase (0 tokens):** Detects stack/package manager, reconciles `.kanon.json` via 3-way hash checks, installs or upgrades managed presets (`.kanon/*`) and merged configs without clobbering repo overrides, installs devDependencies, and mirrors skills.
2. **Automated Hybrid Phase:** Detects installed local coding-agent CLIs (`claude`, `codex`, `opencode`, `copilot`), runs each pending (or stale) Hybrid component sequentially in Poteto Pyramid order, validates outputs deterministically (no remaining draft stubs, valid `SKILL.md` frontmatter, retry once with exact errors on failure), and checkpoints each `syncCommit` in `.kanon.json`.
3. **Final Gate Verification:** Runs `./check.sh` automatically to prove every deterministic layer is green.

## Commands

```sh
kanon                                   # Full interactive wizard (deterministic + agent + gate)
kanon --yes                             # Fully unattended run using saved or auto-detected agent CLI
kanon bootstrap [--include-stale]       # Run only pending (or stale) Hybrid tasks via local agent CLI
kanon plan                              # Dry-run diff (exit 0 clean, 2 pending, 3 conflicts)
kanon upgrade [--yes] [--include-stale] # Upgrade managed presets safely + optional stale agent sync
kanon add <component...> [--yes]        # Add new components and automate any queued Hybrid tasks
kanon status                            # Pyramid scorecard + syncCommit drift
kanon doctor                            # Verify local toolchain, agent CLIs, and gate availability
kanon agent-plan [--json]               # Inspect queue or stamp --complete <id> manually
```

## Local Development & Global Link

```sh
pnpm install
./check.sh
pnpm link --global                      # exposes `kanon` on PATH locally
```

## Idempotency & Ownership

- **`managed`** (`.kanon/*.base.*`, upkeep skills): auto-upgraded on re-run when unmodified; conflicts fail safe instead of clobbering local edits.
- **`merged`** (`package.json`, `AGENTS.md`, `.gitignore`, PR template, CI workflow): structured JSON key edits or `kanon:begin` / `kanon:end` marker blocks.
- **`scaffold-once`** (`eslint.config.mjs`, `GLOSSARY.md`, `verify-<app>`, `debug-<app>`, `verification/bombadil/spec.ts`): owned by the repository after creation; Hybrid artifacts checkpoint per task and track git drift via `syncCommit`.
