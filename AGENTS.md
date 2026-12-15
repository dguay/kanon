# kanon

Idempotent CLI wizard and agent bridge for installing and upgrading Poteto Pyramid verification loops across repositories.

## Entrypoints

- Gate: `./check.sh` (typecheck, lint, import boundaries, dead code, build, tests)
- Domain vocabulary: [GLOSSARY.md](GLOSSARY.md)
- Architecture decisions: [docs/adr/](docs/adr/)

## Rule to Enforcer

| Rule | Enforcer |
| --- | --- |
| No `any` or bare `as` casts; validate boundaries with Zod | `eslint.config.mjs` (`no-explicit-any`, `consistent-type-assertions: never`) |
| `src/core/` never imports `src/cli/`, `src/registry/`, or `src/stacks/` | `dependency-cruiser.cjs` |
| No unused files, exports, or dependencies | `knip.json` |
| Zero `console.log` inside core/registry/stacks | `eslint.config.mjs` (`no-restricted-syntax`) |
| Re-running `kanon` on an unchanged repo performs zero mutations | `tests/integration/fresh-ts-repo.test.ts` |
| Upgrading managed presets preserves repo overrides and never silently clobbers local edits | `tests/integration/upgrade-old-repo.test.ts` |
| Skill templates contain zero hardcoded `.cursor/skills` paths | `tests/templates.test.ts` |
| Skill mirroring never removes a pre-existing mirror directory without an explicit resolution | `tests/mirror-conflicts.test.ts`, `tests/integration/skill-mirror-conflicts.test.ts` |
| Every static Component with a pre-existing config (`tsconfig.json`, dependency-cruiser, knip, `check.sh`, Vitest/Jest, `sgconfig.y(a)ml`) offers Adopt as-is / Merge/wire preset / Backup & replace; Adopt writes no `.kanon/*` presets, packages, or scripts; re-runs are zero-mutation | `tests/brownfield-static-components.test.ts`, `tests/integration/brownfield-static-components.test.ts` |
| Hybrid Components with existing skills (`.agents/skills/` or any mirror) or non-stub `GLOSSARY*.md` / Bombadil spec offer Adopt as-is / Audit & upgrade / Create separate / Backup & replace; Adopt keeps names verbatim, scaffolds no stubs, stamps `completed` at `HEAD`; re-runs are zero-mutation | `tests/hybrid-skill-adoption.test.ts`, `tests/integration/hybrid-skill-adoption.test.ts` |
| Audit & upgrade tasks complete only once every `SKILL.md` has the Component's required section headings (and runtime verification's `features/README.md`) | `src/core/hybrid-adoption.ts` (`validateAdoptionAudit` in `completeAgentTask` and the automated runner), `tests/hybrid-skill-adoption.test.ts` |
| Static-config merge tasks complete only once the existing config references the expected `.kanon/...` preset; Merge/wire never edits that config during install | `src/core/static-config-merge.ts` (validator in `completeAgentTask`), `tests/static-config-merge.test.ts`, `tests/integration/static-config-merge.test.ts` |

## Irreducible Judgment Rules

- Push every recurring correction upward: architecture first, then types, then lint with replacement hint, then test, prose last.
- Keep `src/core/planner.ts` strictly pure (no disk writes, no terminal I/O).
- Never mutate `scaffold-once` files on upgrade; flag staleness via `syncCommit` instead.
