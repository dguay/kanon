---
name: create-debug-skill
description: Generate a project-local debugging skill under {{skillsDir}}/debug-<app>/ with executable diagnostic scripts for logs, local state/DB inspection, traces, and deterministic bug reproduction. Use for /create-debug-skill.
---

# Create a Debug Skill

Give future agents deterministic, scriptable ways to inspect runtime failures in this repository instead of scattering ad-hoc `console.log` statements.

## 1. Interview the repo

Inspect the codebase and local dev setup to identify:
- **Logs and telemetry:** Where structured logs, server logs, browser console errors, or crash reports go, and exact commands to tail or filter them.
- **Local state inspection:** Commands to inspect local databases, SQLite files, Redis/cache keys, queues, config files, or persisted artifacts safely (read-only by default).
- **Repro harness:** Minimal command to reproduce a bug locally in isolation (seeded state, targeted test filter, curl/HTTP request, or CLI invocation with debug flags).
- **Diagnostics toggles:** Real environment variables (`DEBUG`, log level, dry-run flags, feature flags) recognized by the codebase.
- **Known failure signatures:** Common startup, port, auth, schema, or build errors observed in the repo's scripts and docs.

## 2. Author `{{skillsDir}}/debug-<app>/SKILL.md` and helpers

Write `{{skillsDir}}/debug-<app>/SKILL.md` with YAML frontmatter (`name: debug-<app>` and concrete `description`) and sections:
- **Triage checklist:** Fast read-only checks to run first (versions, env vars, ports, health endpoints).
- **Inspect logs and traces:** Exact commands and filters.
- **Inspect state:** Safe read-only queries/scripts for local storage.
- **Reproduce in isolation:** Repeatable repro pattern that leaves the developer's main state clean.
- **Helpers:** Place reusable diagnostic scripts in `{{skillsDir}}/debug-<app>/scripts/` (`chmod +x`) and document every flag in `SKILL.md`.

## 3. Prove once before finishing

Run at least one diagnostic command or helper script from the generated skill against the repository and confirm it executes cleanly and produces useful output.

## 4. Complete in Kanon manifest

```sh
kanon agent-plan --complete debug-skill --covered "src/**"
```
