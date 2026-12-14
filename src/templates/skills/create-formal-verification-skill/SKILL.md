---
name: create-formal-verification-skill
description: Generate a project-local formal verification skill under {{skillsDir}}/verify-formal-<area>/ using TLA+, Lean 4, SMT, or code-level property verifiers for high-stakes invariants, concurrency, retries, or state machines. Use for /create-formal-verification-skill.
---

# Create a Formal Verification Skill

Formal verification checks every case in a stated scope (every interleaving in a model, every input up to a bound, or every input via proof). Pick the highest-risk promise in the repository, verify one key invariant, and leave a project-local skill any agent can rerun cold.

## 1. Choose the strongest target from code

Pick a real promise where a violation harms users and ordinary tests rarely reach the failure interleaving (concurrency, retries, leases, state transitions, parsers, money/ledger invariants).

## 2. Let the question pick the tool

- **Event ordering / concurrency / distributed state machines:** TLA+ with TLC (default across languages).
- **Algorithms requiring unbounded proof:** Lean 4.
- **Code-level input invariants:** SMT-backed verifier or language-native property generator if no formal verifier targets the language.

Prefer a tool developers can install reproducibly (`mise.toml` or pinned package) and state why you chose it.

## 3. Quality standards

- **True to the code:** Every model step maps to concrete files/functions; one indivisible code step is one model step.
- **Able to fail:** Demonstrate the check failing on a temporary broken variant (removed guard or reordered step), then revert the break.
- **Findings stay findings:** Never weaken a property to make existing buggy code pass.
- **Honest about scope:** State exact bounds, assumptions, and what is left out.
- **Readable without the tool:** Plain-English property statement and counterexample steps; for TLA+ or Lean 4, pair with `{{skillsDir}}/statechart/SKILL.md` to draw Mermaid statecharts and shortest counterexamples.
- **Sync record:** Record covered files/functions and current `syncCommit`.

## 4. Write `{{skillsDir}}/verify-formal-<area>/SKILL.md`

Include valid YAML frontmatter, covered files, bounds/assumptions, exact rerun command, how to distinguish real bugs from modeling drift, and pointer to `/maintain-formal-verification-skill`.

## 5. Complete in Kanon manifest

```sh
kanon agent-plan --complete formal-verification --covered "<verified file globs>"
```
