---
name: maintain-verification-skill
description: Periodic audit keeping a project-local runtime verification skill (verify-<app>, or an adopted verify / verify-* skill) and its feature map accurate against source code and a live end-to-end pass, or upgrading an adopted skill in place. Use for /maintain-verification-skill.
---

# Maintain a Verification Skill

Feature maps drift whenever the application changes. Cover every mapped feature from source and exercise every feature live.

## Outcomes

Report exactly one outcome:
- **clean**: every feature covered from source and live; no corrections needed.
- **changed**: proven doc, harness, or feature-map corrections landed in one focused change.
- **blocked**: coverage could not finish or a fix could not land safely (name the blocker).

## Edit scope

Edit only the target verification skill directories: the `expectedPaths` of the `runtime-verification` item in `kanon agent-plan --json` (default `{{skillsDir}}/verify-<app>/`). Adopted skills keep their names verbatim (for example `verify` or `verify-web`); never rename or move them. Never edit product code during maintenance; product regressions are reported to the user, not hidden in docs.

## Audit & upgrade (adopted skills)

When the task mode is audit & upgrade, the existing skill predates kanon. Upgrade it in place to the Poteto structure without discarding existing commands or knowledge:
- Keep every existing instruction, command, and caveat; reorganize rather than rewrite.
- Ensure `SKILL.md` has `## Launch`, `## Doctor`, `## Drive`, `## Evidence`, and `## Cleanup` sections (kanon refuses completion until each heading exists).
- Add `features/README.md` indexing the top 3 to 5 user-facing features, one Markdown file per feature.
- Then run the pass below once to prove the upgraded skill end-to-end.

## Pass

1. **Locate target.** Use each `SKILL.md` listed in the task's `expectedPaths` (default `{{skillsDir}}/verify-<app>/SKILL.md`) with Launch/Drive sections and a `features/` map. If none exists, stop and point at `/create-verification-skill`.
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
