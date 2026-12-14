# kanon

Idempotent CLI wizard and agent bridge for installing, upgrading, and maintaining Poteto Pyramid verification loops across repositories.

## Philosophy

Push every recurring check as high up the **Poteto Pyramid** as possible before spending tokens on prose or human review:

1. **Codebase Shape:** `strict-types`, `domain-model`, `codemods`
2. **Static Analysis & Gates:** `lint-rules`, `import-boundaries`, `dead-code`, `check-gate`
3. **Testing & Verification:** `test-harness`, `runtime-verification`, `debug-skill`, `ui-fuzzing-bombadil`, `formal-verification`
4. **Prose:** `agents-md-minimal`, `maintenance-skills` (`kanon-bootstrap`, `correct`, `maintain-*`, `no-prose`, `no-comments`)
5. **Human Review:** `pr-proof-contract`

## Commands

```sh
kanon                         # Interactive wizard (init or add/upgrade on existing repo)
kanon plan                    # Dry-run diff (exit 0 clean, 2 pending, 3 conflicts)
kanon upgrade [--yes]         # Auto-upgrade managed presets while keeping repo overrides
kanon add <component...>      # Add new components without touching up-to-date ones
kanon status                  # Pyramid scorecard + syncCommit drift
kanon doctor                  # Verify local toolchain and deterministic gates
kanon agent-plan [--json]     # Pending/stale Hybrid tasks for /kanon-bootstrap
kanon agent-plan --complete <id> --covered "<glob>"
```

## Local Development & Global Link

```sh
pnpm install
./check.sh
pnpm link --global            # exposes `kanon` on PATH locally
```

## Idempotency & Ownership

- **`managed`** (`.kanon/*.base.*`, upkeep skills): auto-upgraded on re-run when unmodified; conflicts fail safe instead of clobbering local edits.
- **`merged`** (`package.json`, `AGENTS.md`, `.gitignore`, PR template, CI workflow): structured JSON key edits or `kanon:begin` / `kanon:end` marker blocks.
- **`scaffold-once`** (`eslint.config.mjs`, `GLOSSARY.md`, `verify-<app>`, `debug-<app>`, `verification/bombadil/spec.ts`): owned by the repository after creation; Hybrid artifacts track git drift via `syncCommit`.
