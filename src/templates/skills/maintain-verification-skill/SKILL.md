---
name: maintain-verification-skill
description: Periodic audit keeping a project-local verify-<app> skill and its feature map accurate against source code and a live end-to-end pass. Use for /maintain-verification-skill.
---

# Maintain a Verification Skill

Feature maps drift whenever the application changes. Cover every mapped feature from source and exercise every feature live.

## Outcomes

Report exactly one outcome:
- **clean**: every feature covered from source and live; no corrections needed.
- **changed**: proven doc, harness, or feature-map corrections landed in one focused change.
- **blocked**: coverage could not finish or a fix could not land safely (name the blocker).

## Edit scope

Edit only the verification skill directory (`{{skillsDir}}/verify-*/`). Never edit product code during maintenance; product regressions are reported to the user, not hidden in docs.

## Pass

1. **Locate target.** Find `{{skillsDir}}/verify-*/SKILL.md` with Launch/Drive sections and a `features/` map. If missing, stop and point at `/create-verification-skill`.
2. **Index hygiene.** Compare `features/README.md` with sibling files; fix missing, duplicate, or dead links.
3. **Source sweep.** Inspect every feature file against real source code (in parallel read-only passes when supported), noting likely doc drift and one concise live recipe per feature. Check recent commits since `syncCommit` for unmapped user-facing surfaces.
4. **Live pass.** Exercise every mapped feature live while holding three invariants:
   - Run **Doctor** before driving, on every fresh session, and after any failed drive; relaunch on wedged state.
   - Confirm evidence captured so far survives every cleanup at its documented path.
   - Clean up all residue started by each drive (including failed attempts) without killing unrelated processes.
5. **Triage.** Wrong user-POV steps -> fix doc drift. Working app behavior the harness cannot drive -> fix helper/harness and re-drive live. Broken app behavior -> record product regression without changing product code.
6. **Stamp syncCommit.** After verification passes (clean or changed), update the manifest:
   ```sh
   kanon agent-plan --complete runtime-verification --covered "<covered globs>"
   ```
