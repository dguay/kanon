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

2. **Work in pyramid order (Layer 1 -> Layer 3).** For each item in `pending` (then `stale` if requested):
   - Read the referenced skill at `item.skillPath` (under `{{skillsDir}}/`).
   - Follow that skill strictly against this repository: inspect real source code, scripts, and runtime behavior rather than inventing placeholders.
   - Satisfy `item.proofStandard` by actually running and proving the generated skill, model, or spec end-to-end.

3. **Stamp completion deterministically.** After each task is proven and its `expectedPaths` exist on disk, run the exact completion command emitted in `item.completeCommand`, replacing `--covered` globs with the concrete paths your verification actually guards:
   ```sh
   kanon agent-plan --complete <component-id> --covered "<glob1>" "<glob2>"
   ```

4. **Verify repository health.** Run `./check.sh` (if present) and `kanon status` to confirm deterministic gates remain green and completed tasks show a valid `syncCommit`.
