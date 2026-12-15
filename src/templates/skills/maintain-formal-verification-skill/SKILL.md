---
name: maintain-formal-verification-skill
description: Bring formal verification models, harnesses, or proofs back in line with covered code after commits skip the verify skill, distinguishing verification drift from real product bugs. Use for /maintain-formal-verification-skill.
---

# Maintain a Formal Verification Skill

A passing formal check on a stale model is dangerous because it proves properties of code that no longer exists.

## Outcomes

Assign one outcome per check:
- **in sync**: no covered change alters what the check describes, and it passes.
- **updated**: model/harness updated to match current code, proven able to fail, and passes.
- **bug**: verification describes current code and the code breaks the invariant.
- **blocked**: check could not be synced or executed (state why).

## Edit scope

Edit only verification models, harnesses, property files, and the target skill directories: the `expectedPaths` of the `formal-verification` item in `kanon agent-plan --json` (default `{{skillsDir}}/verify-formal-<area>/`). Adopted skills (for example `verify-formal` or `formal-verify-auth`) keep their names verbatim and are never renamed or moved. Never edit product code or weaken invariants to make a check pass.

## Audit & upgrade (adopted skills)

When the task mode is audit & upgrade, keep every existing model, command, and finding, and make sure `SKILL.md` has `Covered` (files and functions), `Bounds` (bounds and assumptions), and `Rerun` (exact command) section headings (kanon refuses completion until each exists). Then run the pass below.

## Pass

1. Locate each target `SKILL.md` and read covered files, bounds, command, and `syncCommit`.
2. Run the check as-is before editing and record the baseline result.
3. Diff covered files (and moved/renamed code touching guarded state) from `syncCommit` to `HEAD`. Classify every change:
   - No effect
   - Verification shape drift (update model from code)
   - Intended promise change (cite commit/test/doc evidence before updating property)
   - Potential bug (no evidence of intended promise change)
4. Update the model/harness directly from the code before rerunning.
5. Rerun and judge:
   - **Pass:** temporarily inject a break to prove the updated check can still fail, then revert the break.
   - **Fail:** replay the counterexample against real code step by step. Impossible step -> fix modeling error; real step -> report product bug with introducing commit and harm.
6. Update each target `SKILL.md` and stamp completion:
   ```sh
   kanon agent-plan --complete formal-verification --covered "<covered globs>"
   ```
