---
name: no-comments
description: Audit comments in a diff or file set, remove stale or workaround-justifying comments, fix underlying root causes, and encode real constraints as types, lints, or tests. Use for /no-comments.
---

# No Comments

Comments go stale silently and give agents an escape hatch to justify workarounds instead of fixing root causes.

## Scope

Default to the current diff against `main` (including working tree), or the caller's named files.

## Steps

1. **Inspect every comment and lint/type suppression** (`@ts-ignore`, `@ts-expect-error`, `eslint-disable`) in scope.
2. **Delete stale, narrating, and workaround-justifying comments.** Keep a comment only when it documents an external constraint the repository cannot change (such as a third-party protocol quirk or OS bug) with a concrete reference.
3. **Fix root causes.** Whenever a deleted comment was excusing a timer hack, cast, or leaky branch, fix the underlying shape in scope instead of leaving a symptom guard.
4. **Encode real constraints.** For "do not remove" or ordering-constraint comments, propose and encode the cheapest Layer 1-3 check (type, runtime assertion, lint rule, or regression test), verify it fails when broken, and delete the comment.
5. **Report** deleted comments, kept external-constraint comments, root-cause fixes, and newly encoded checks.
