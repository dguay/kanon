---
name: greenlight
description: Verify changes against the repository gate (./check.sh) and relevant runtime checks, reporting GREEN, RED, BLOCKED, and UNRUN checks separately with evidence. Use for /greenlight.
---

# Greenlight

Run the checks required for the scope of the change and report only what evidence proves.

## Procedure

1. Run the canonical repository gate `./check.sh` (or targeted scoped checks for small edits when a full gate is not requested).
2. Run relevant runtime verification (`{{skillsDir}}/verify-<app>/SKILL.md` if installed) when user-visible behavior changed. Compilation alone does not prove runtime behavior.
3. Report results in a table classifying every required check as **GREEN** (passed), **RED** (failed; distinguish regression vs pre-existing), **BLOCKED** (missing prerequisite), or **UNRUN** (skipped or stopped early).
4. Close requested gates with `GREENLIGHT: GREEN | RED | INCOMPLETE (scoped|full)`. Never mark an unobserved runtime check green.
