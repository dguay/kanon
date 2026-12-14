---
name: no-prose
description: Audit unstructured agent-facing prose (AGENTS.md, CLAUDE.md, skills, docs), replace mechanically enforceable rules with types, lints, or tests, and prune dead prose. Use for /no-prose.
---

# No Prose

Every byte of always-on prose burns context on every session and drifts without failing CI. Push enforceable rules up the Poteto Pyramid and delete the prose they replace.

## 1. Inventory and classify

Inspect `AGENTS.md`, `CLAUDE.md`, `{{skillsDir}}/**`, and repo guidance docs. Record byte sizes before and after. Classify every claim as:
- **Restates code/types/scripts** (delete immediately).
- **Mechanically enforceable** (convert to Layer 1-3 check).
- **Irreducible judgment call** (candidate to keep).

## 2. Enforce first, then delete dead prose

1. Delete claims already enforced by TypeScript, ESLint, dependency-cruiser, knip, or `./check.sh`.
2. Convert remaining enforceable claims into types, prescriptive lint rules (naming the replacement), or tests. Prove each new check fails on a real violation, then delete the prose completely; never leave duplicate prose beside a check.
3. Keep operational, runtime, and security guardrails until real enforcing code exists and passes.
4. Keep root `AGENTS.md` minimal (index + Rule-to-Enforcer table + irreducible survivors); move task-specific workflows into on-demand skills under `{{skillsDir}}/`.

## 3. Ablate questionable survivors (for multi-doc audits)

For surviving prose whose value is uncertain, run a blinded comparison across fresh sessions (full docs vs minimal root instructions) on 1 to 2 representative repo tasks with objective probe tests. Pre-register a prune rule before running and delete any doc or skill that fails to clear it.
