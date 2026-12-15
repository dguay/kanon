---
name: maintain-debug-skill
description: Audit and update a project-local debug skill (debug-<app>, or an adopted debug / debug-* skill) after code or tooling changes so every diagnostic command and script still runs cleanly, or upgrade an adopted skill in place. Use for /maintain-debug-skill.
---

# Maintain a Debug Skill

Keep the target debug skill aligned with current logs, env vars, storage schemas, and scripts. Targets are the `expectedPaths` of the `debug-skill` item in `kanon agent-plan --json` (default `{{skillsDir}}/debug-<app>/`); adopted skills keep their names verbatim and are never renamed or moved.

## Audit & upgrade (adopted skills)

When the task mode is audit & upgrade, keep every existing command and note, and make sure `SKILL.md` has `Triage`, `Logs`, `State`, and `Reproduce` section headings (kanon refuses completion until each exists). Then run the pass below.

## Pass

1. Locate each target `SKILL.md` and read its helper scripts.
2. Diff commits since `syncCommit` touching logging, config, storage, or CLI entrypoints.
3. Run each read-only diagnostic command and helper script to verify it still succeeds and matches current flags/paths.
4. Fix stale paths, env vars, or commands inside the target skill directories only (do not edit product code).
5. Stamp completion:
   ```sh
   kanon agent-plan --complete debug-skill --covered "<covered globs>"
   ```
