---
name: kanon-bootstrap
description: Execute pending or stale Hybrid verification tasks queued in .kanon.json in Poteto Pyramid order, prove each generated artifact end-to-end, and stamp completion via kanon agent-plan. Use for /kanon-bootstrap after running the kanon CLI.
---

# Kanon Bootstrap

Execute the non-deterministic repository tailoring queued by the `kanon` CLI. Never hand-edit `.kanon.json`; always update manifest state through `kanon agent-plan --complete`.

## Procedure

1. **Inspect the queue.** Run:
   ```sh
   kanon agent-plan --json
   ```
   If both `pending` and `stale` are empty, report that all Hybrid verification artifacts are in sync and stop.

2. **Wire static-config merges first.** For each `pending` item with `"type": "static-config-merge"`:
   - Edit only `item.merge.target` (the repository's existing config). Import or extend every specifier in `item.merge.references` verbatim, using `item.merge.snippet` as the reference shape.
   - Apply the kanon preset(s) first and keep every existing rule, plugin, ignore, and override after them, unchanged. Never create a second config file and never edit the managed `.kanon/` presets.
   - Confirm the tool still loads the config (for ESLint: run the repo's lint script), then run `item.completeCommand`. kanon refuses to complete the task until the target references every expected preset.

3. **Work in pyramid order (Layer 1 -> Layer 3).** For each remaining item in `pending` (then `stale` if requested):
   - Read the referenced skill at `item.skillPath` (under `{{skillsDir}}/`).
   - Follow that skill strictly against this repository: inspect real source code, scripts, and runtime behavior rather than inventing placeholders.
   - Satisfy `item.proofStandard` by actually running and proving the generated skill, model, or spec end-to-end.
   - When `item.adoption` is present, the artifacts predate kanon: keep the names in `item.adoption.names` verbatim, edit in place, and preserve every existing instruction. For `"resolution": "audit"`, add each heading in `item.adoption.requiredSections` and every missing `expectedPaths` file; kanon refuses completion until they exist.

4. **Stamp completion deterministically.** After each task is proven and its `expectedPaths` exist on disk, run the exact completion command emitted in `item.completeCommand`, replacing `--covered` globs with the concrete paths your verification actually guards:
   ```sh
   kanon agent-plan --complete <component-id> --covered "<glob1>" "<glob2>"
   ```

5. **Verify repository health.** Run `./check.sh` (if present) and `kanon status` to confirm deterministic gates remain green and completed tasks show a valid `syncCommit`.
