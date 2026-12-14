---
name: maintain-debug-skill
description: Audit and update a project-local debug-<app> skill after code or tooling changes so every diagnostic command and script still runs cleanly. Use for /maintain-debug-skill.
---

# Maintain a Debug Skill

Keep `{{skillsDir}}/debug-<app>/` aligned with current logs, env vars, storage schemas, and scripts.

## Pass

1. Locate `{{skillsDir}}/debug-*/SKILL.md` and read its helper scripts.
2. Diff commits since `syncCommit` touching logging, config, storage, or CLI entrypoints.
3. Run each read-only diagnostic command and helper script to verify it still succeeds and matches current flags/paths.
4. Fix stale paths, env vars, or commands inside `{{skillsDir}}/debug-*/` only (do not edit product code).
5. Stamp completion:
   ```sh
   kanon agent-plan --complete debug-skill --covered "<covered globs>"
   ```
