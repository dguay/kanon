---
name: create-verification-skill
description: Generate a project-local runtime verification skill under {{skillsDir}}/verify-<app>/ that launches and drives the real app like a user, maintains a user-POV feature map, and proves behavior with lasting evidence. Use for /create-verification-skill.
---

# Create a Verification Skill

Generate a project-local skill (`{{skillsDir}}/verify-<app>/`) written for the next agent reading it cold, mid-task. Zero placeholders allowed.

## 1. Interview the repo, not the user

Answer from source code and only ask what cannot be observed:

- **Surface:** Web UI, CLI/TUI, desktop app, API, mobile app, or library.
- **Run:** Documented dev/start command, ports, env vars, migrations, seed data, and auth.
- **Drive:** Prefer existing harnesses first (Playwright, PTY/tmux helpers, HTTP endpoints, CDP). Prefer stable selectors (ARIA labels, data attributes, routes, prompt strings) over coordinates.
- **Observe:** Screenshots, terminal transcripts, HTTP responses, logs, exit codes, DB/file side effects.
- **Isolate:** Whether two instances can run side by side (ports, temp dirs). If not, state explicitly to refuse double-driving a shared instance.

Fix or report a broken build/startup first; never author verification steps against a broken base.

## 2. Write `{{skillsDir}}/verify-<app>/SKILL.md`

Include valid YAML frontmatter (`name: verify-<app>` and concrete `description`) plus six grounded sections:

- **Launch:** Exact command reaching a usable state from empty data (including migrations/seeding), plus the real readiness signal and teardown steps.
- **Doctor:** One read-only health check answering whether the running instance is valid to drive.
- **Drive:** Concrete harness commands and real repo selectors/routes.
- **Evidence:** Where proof artifacts live and proof standards (exercise real user paths, capture action and resulting state, verify side effects, mock only existing external boundaries).
- **Cleanup:** Tear down only processes/state this run created. Cleanup must never delete captured evidence.
- **Helpers:** Any helper script in `scripts/` must be executable (`chmod +x`) with exact invocation shown in `SKILL.md`.

## 3. Seed the feature map

Create `{{skillsDir}}/verify-<app>/features/README.md` plus 3 to 5 user-POV feature files (`features/<feature>.md`). Each feature file uses four H2 sections:

- `## Sub-features`
- `## How to get to it (user POV)`
- `## Driving it with <harness>`
- `## Gotchas`

Never weaken a journey when seed data lacks a precondition; record the failure and missing precondition in `Gotchas`.

## 4. Prove end-to-end before finishing

Execute the generated skill end-to-end once: Launch -> Doctor -> drive ONE mapped feature -> capture evidence -> Cleanup -> confirm evidence still exists after cleanup. Clean up after failed attempts too.

## 5. Complete in Kanon manifest

Stamp completion and covered paths:
```sh
kanon agent-plan --complete runtime-verification --covered "<route/feature globs>"
```
Point the user at `/maintain-verification-skill` for ongoing upkeep.
