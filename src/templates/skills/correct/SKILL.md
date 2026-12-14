---
name: correct
description: Find recurring mistakes agents repeat in this repo and make each impossible at the highest Poteto Pyramid layer (architecture, types, lint with replacement message, test, docs last). Prove each check fails on a real past mistake. Use for /correct.
---

# Correct

When the operator keeps correcting agents for the same mistake, change the repository so the next agent cannot make it.

Assume every contributor sees only the files it opened, copies the nearest example, and takes the shortest path that compiles. Design the repo so a change that looks right locally is right globally.

## 1. Find the mistake classes

Read recent commits, reverts, review comments, agent instruction files, and workaround comments. Group repeated failures into classes. A class counts once it has happened twice.

## 2. Fix each class at the highest level that works

1. **Eliminate it with architecture.** Give each piece of state one owner and each task one supported path. Hide internals behind module boundaries so bad imports fail. Delete legacy APIs an agent would copy.
2. **Enforce it with types or static analysis.** Make illegal states unrepresentable. If bad code still compiles, add a lint rule (in `eslint.config.mjs` or `.kanon/`) whose error message names the exact replacement file, type, or function.
3. **Test the behavior.** Fix or delete any test that still passes when user-visible behavior breaks, or fails when only internals change.
4. **Write prose last, only for irreducible judgment calls.** Nothing fails automatically when prose is skipped.

## 3. Prove the check fails on a real break

Fix the highest-frequency classes one commit at a time. Prove each new check fails on a real past violation, then confirm the same command runs locally (`./check.sh`) and in CI. Any exception goes on the offending line with a reason, expiry date, and human approval.

## 4. Maintain the Rule-to-Enforcer table

Update the **Rule to Enforcer** table in `AGENTS.md` pairing each rule with what enforces it. If a rule was already listed with no enforcer and recurred, promote it to a deterministic check in the same change. Delete a prose rule once its mistake can no longer happen.

Report each mistake class with its evidence, the pyramid layer chosen, and why a higher layer could not enforce it.
