# kanon

Adaptive, idempotent CLI wizard that sets up and maintains Poteto Pyramid verification loops across repositories.

## Quick start (first time)

Inside any project repository you want to set up or update:

```sh
cd /path/to/your-project
npx github:dguay/kanon
```

That is the only command someone needs to run (works directly from GitHub with zero manual cloning).

### Optional: install globally once

If you run `kanon` across many repos, install it globally once so you can type `kanon` directly:

```sh
# Directly from GitHub (no manual clone)
pnpm add -g github:dguay/kanon

# Or from a local clone of this repo
git clone https://github.com/dguay/kanon.git ~/git/kanon
cd ~/git/kanon
pnpm install
pnpm run build
pnpm link --global
```

Then inside any new or existing project:

```sh
cd /path/to/your-project
kanon
```

To preview every file, path, package, and skill without writing files or calling an agent CLI:

```sh
kanon --dry-run
```

## How `kanon` adapts automatically

You do not need to remember separate `init`, `upgrade`, `add`, or `bootstrap` commands.

- **First run (no `.kanon.json`):** Walks through shared skills, Poteto Pyramid components, your local agent CLI (`claude`, `codex`, `opencode`, `copilot`), shows every file and destination path before writing, writes the deterministic layers, generates and validates repo-specific skills, and runs `./check.sh`.
- **Returning repo (`.kanon.json` exists):** Reads your existing setup, reports outdated managed presets, pending or outdated skills, and uninstalled components, then lets you update presets and sync skills, add more components, or change settings. Already up-to-date items are skipped automatically.

## Helper commands

```sh
kanon                   # Main adaptive wizard (setup, update, add components, sync skills)
kanon --dry-run         # Preview every item and destination path without changing anything (exit 3 on unresolved conflicts)
kanon status            # Read-only Pyramid scorecard and git drift check
kanon doctor            # Verify Node, package manager, local agent CLIs, and ./check.sh
kanon agent-plan        # Internal bridge command for manual /kanon-bootstrap runs
```

## Updating bundled upstream skills & preset versions (maintainers)

`kanon` bundles audited, harness-agnostic copies of upstream skills and pins curated npm preset versions in `src/templates/presets/versions.json` so target repos stay reproducible and offline-safe. Inside this repository:

```sh
pnpm run sync-upstream                        # Check upstream skill commits AND latest npm preset versions
pnpm run sync-upstream -- --write --skills-only  # Pull exact upstream skills (including companion files), tokenize {{skillsDir}}, update UPSTREAM.json
pnpm run sync-upstream -- --write             # Sync skills AND bump curated npm versions in versions.json
git diff src/templates/                       # Audit changes before committing
./check.sh
```

## Components (Poteto Pyramid order)

1. **Codebase Shape:** `strict-types`, `domain-model`, `codemods`
2. **Static Analysis & Gates:** `lint-rules`, `import-boundaries`, `dead-code`, `check-gate`
3. **Testing & Verification:** `test-harness`, `runtime-verification`, `debug-skill`, `ui-fuzzing-bombadil`, `formal-verification`
4. **Prose:** `agents-md-minimal`, `maintenance-skills`
5. **Human Review:** `pr-proof-contract`

## Idempotency & ownership

- **`managed`** (`.kanon/*.base.*`, upkeep skills): auto-upgraded on re-run when unmodified; conflicts prompt you (`keep`, `backup-overwrite`, or `overwrite`) instead of silently clobbering edits.
- **`merged`** (`package.json`, `AGENTS.md`, `.gitignore`, PR template, CI workflow): structured JSON key edits or `kanon:begin` / `kanon:end` marker blocks.
- **`scaffold-once`** (`eslint.config.mjs`, `GLOSSARY.md`, `verify-<app>`, `debug-<app>`, `verification/bombadil/spec.ts`): owned by your repo after creation; repo-specific skills track git drift via `syncCommit`.

## Existing repositories (brownfield)

On first install, `kanon` checks each static Component for an equivalent the repo already has:

| Component | Detected configs | Merge/wire preset wires | Default |
| --- | --- | --- | --- |
| `lint-rules` | `eslint.config.{mjs,js,ts,cjs}`, `.eslintrc*`, `package.json` `eslintConfig`, `biome.json(c)`, `(.)oxlintrc.json` | `import ... from "./.kanon/eslint.base.mjs"` | Merge for flat ESLint, Adopt otherwise |
| `strict-types` | `tsconfig.json` | `"extends": ["./.kanon/tsconfig.base.json", ...]` | Merge |
| `import-boundaries` | `dependency-cruiser.cjs`, `.dependency-cruiser.{js,cjs,mjs,json}` | `require("./.kanon/boundaries.base.cjs")` | Merge for JS configs, Adopt for JSON |
| `dead-code` | `knip.json(c)`, `knip.config.{ts,js,mjs,cjs}`, `package.json` `knip` | `import ... from "./.kanon/knip.base.json"` | Merge for `knip.config.*`, Adopt for JSON |
| `check-gate` | `check.sh` | a `./.kanon/run-gate.sh` line | Merge |
| `test-harness` | `vitest.config.{ts,mts,js,mjs}`, `jest.config.{ts,js,cjs,mjs,json}`, `package.json` `jest` | `mergeConfig(kanonVitestConfig, ...)` from `./.kanon/vitest.base.mjs` | Merge for Vitest, Adopt for Jest |
| `codemods` | `sgconfig.yml`, `sgconfig.yaml` | `.kanon/codemods` under `ruleDirs` | Merge |

You then pick how to handle it:

- **Adopt as-is** (default for incompatible tools or formats such as Biome, Oxlint, legacy eslintrc, Jest, and JSON dependency-cruiser/knip configs): records the config in `.kanon.json`. Nothing else is written: no `.kanon` presets, no extra packages, no scripts (so a Jest repo never gets `"test": "vitest run"`).
- **Merge/wire preset** (default for compatible configs, see the table): writes the `.kanon` presets, leaves your config untouched during install, and queues a config merge task in `.kanon.json` (shown as `MERGE` in the plan). With an agent CLI configured, kanon has the agent import the preset (for example `./.kanon/eslint.base.mjs`) into your existing config. It checks that the config references the preset, retries within `--max-retries`, and only then marks the task complete. In `manual` / `--no-agent` mode the task stays pending for `/kanon-bootstrap`, and the summary prints the exact snippet to paste yourself. Once your config references the preset, the next `kanon` run marks the task completed without prompting.
- **Backup & replace**: moves the existing config (or alternate filename, such as `.dependency-cruiser.json` or `jest.config.ts`) to `<file>.kanon.bak` (not gitignored), scaffolds kanon's own config (`eslint.config.mjs`, `tsconfig.json`, `dependency-cruiser.cjs`, `knip.json`, `check.sh`, `vitest.config.ts`, `sgconfig.yml`), and reminds you to review and remove the backups. Configs embedded in `package.json` cannot be moved aside, so this option is not offered for them.

If the repo pins an older major of ESLint, TypeScript, dependency-cruiser, knip, or Vitest than kanon's preset, choosing Merge/wire or Backup & replace asks you to either upgrade that major explicitly or fall back to Adopt as-is. Plans and `--dry-run` list these decisions as `ADOPT` / `REPLACE`. Re-runs keep the recorded decision without prompting again. To change it, use "Add or change components".

### Skill mirror conflicts

When you link skills into `.claude/skills`, `.cursor/skills`, `.github/skills`, `.gemini/skills`, or `.codex/skills`, `kanon` never deletes a real directory, file, or foreign symlink that already sits where it would link one of its skills. The plan lists each one as a mirror `CONFLICT`. `--dry-run` exits with code `3` while any are unresolved. A real run asks you how to handle each one:

- **Promote to canonical & link back** (default when `.agents/skills/<name>` does not exist yet): moves the directory to `.agents/skills/<name>` and links (or copies) it back. If kanon's own `SKILL.md` differs, it shows up as a normal file conflict.
- **Keep mirror local**: leaves it untouched and records the choice in `.kanon.json`, so later runs don't ask again.
- **Backup & replace**: moves it to `<mirror>/<name>.kanon.bak` (not gitignored), installs kanon's link or copy, and reminds you to review and remove the backup.

Other skills in those folders are never touched. With the copy strategy, kanon refreshes a copy only when it still matches the canonical skill byte for byte. An edited copy is reported as a conflict.

### Existing verification skills, glossaries, and fuzz specs (Hybrid Components)

Hybrid Components also check for work the repo already has, so the agent pass (Phase 2) never overwrites it. Skills are looked up by name in `.agents/skills/` and every mirror folder (`.claude/skills/`, `.cursor/skills/`, `.github/skills/`, `.gemini/skills/`, `.codex/skills/`):

| Component | Detected | Maintained by |
| --- | --- | --- |
| `runtime-verification` | skills named `verify` or `verify-*` (not `verify-formal*`) | `/maintain-verification-skill` |
| `formal-verification` | skills named `verify-formal`, `verify-formal-*`, or `formal-verify*` | `/maintain-formal-verification-skill` |
| `debug-skill` | skills named `debug` or `debug-*` | `/maintain-debug-skill` |
| `domain-model` | `GLOSSARY.md`, `GLOSSARY-MAP.md` | `/domain-modeling` |
| `ui-fuzzing-bombadil` | `verification/bombadil/spec.ts` | `/maintain-verification-skill` |

Files that still match kanon's own stub, ignoring line endings and trailing whitespace, are not offered. That includes leftover `(Pending Bootstrap)` skills. When several skills match, you pick which ones to bind. Their names are kept as they are (for example `verify` or `verify-web`) in `.kanon.json`, `AGENTS.md`, `kanon status`, and the `maintain-*` prompts. You then pick one of these:

- **Adopt as-is** (default): binds the Component to the existing paths and writes no stubs (no `features/README.md`, no `verify-<app>`). It marks the Component's agent task completed at the current `HEAD` (`syncCommit`), so Phase 2 skips it. Later source changes are flagged as outdated and synced with the Component's `maintain-*` skill.
- **Audit & upgrade via `maintain-*`**: keeps the existing instructions and queues the `maintain-*` skill (not `create-*`) to upgrade them in place. kanon refuses to mark it complete until each `SKILL.md` has the required section headings: Launch, Doctor, Drive, Evidence, and Cleanup, plus `features/README.md`, for runtime verification; Triage, Logs, State, and Reproduce for debug; Covered, Bounds, and Rerun for formal verification.
- **Create separate**: leaves the existing skills untouched and indexes them in `AGENTS.md`. kanon then creates its own new skill next to them. You can also get this by ticking "Also create a new ... skill alongside" in the skill multi-select. If kanon's default name is already taken, you're asked for another one.
- **Backup & replace**: moves the selected skill directories or documents to `*.kanon.bak` and scaffolds kanon's own.

If an adopted skill exists only in a mirror folder (for example `.claude/skills/verify`), you're asked to **Promote to `.agents/skills/` & link back** (the default) or **Keep in place**. Promotion uses the mirror conflict flow above. It also links back into that mirror folder even if you did not pick it as a mirror target. Re-runs keep every recorded decision, with zero prompts and zero file changes.

## Dependencies & curated references

### `kanon` CLI runtime & build dependencies

| Package | Role | Reference |
| --- | --- | --- |
| `@clack/prompts` | Interactive terminal wizard prompts | https://github.com/bombshell-dev/clack |
| `zod` | Runtime schema validation for `.kanon.json` and component options | https://github.com/colinhacks/zod |
| `jsonc-parser` | Format- and comment-preserving JSON patching (`package.json`, configs) | https://github.com/microsoft/node-jsonc-parser |
| `picocolors` | Lightweight terminal ANSI styling | https://github.com/alexeyraspopov/picocolors |
| `tsup` | ESM CLI bundling and `prepare` build hook for `npx github:...` | https://github.com/egoist/tsup |

### Curated community presets installed into target repositories

| Component | Packages / Curated References | Source |
| --- | --- | --- |
| **`strict-types`** | `@total-typescript/tsconfig` (Matt Pocock), `@tsconfig/strictest` (`tsconfig/bases`), `typescript` | https://github.com/total-typescript/tsconfig, https://github.com/tsconfig/bases |
| **`lint-rules`** | `eslint` (v10 flat config), `@eslint/js`, `typescript-eslint` (`strictTypeChecked`), `eslint-plugin-unicorn` (`unopinionated`, Sindre Sorhus), `globals`, plus React: `@eslint-react/eslint-plugin` (`recommended-type-checked`) and `eslint-plugin-react-you-might-not-need-an-effect` (`strict`) | https://typescript-eslint.io, https://github.com/sindresorhus/eslint-plugin-unicorn, https://eslint-react.xyz, https://github.com/NickvanDyke/eslint-plugin-react-you-might-not-need-an-effect |
| **`import-boundaries`** | `dependency-cruiser` (standard recommended ruleset: `no-circular`, `no-orphans`, `not-to-unresolvable`, `not-to-dev-dep`, `no-duplicate-dep-types`, prod/test isolation) | https://github.com/sverweij/dependency-cruiser |
| **`dead-code`** | `knip` (unused files, exports, and dependencies with built-in framework plugins) | https://github.com/webpro-nl/knip |
| **`codemods`** | `@ast-grep/cli` (curated starter rules from the official TypeScript catalog) | https://github.com/ast-grep/ast-grep |
| **`test-harness`** | `vitest`, `@types/node`, React `@testing-library/react` + `jsdom`, optional `fast-check` (property-based testing), optional `@stryker-mutator/core` + `@stryker-mutator/vitest-runner` (mutation testing) | https://vitest.dev, https://testing-library.com, https://fast-check.dev, https://stryker-mutator.io |
| **`ui-fuzzing-bombadil`** | `@antithesishq/bombadil` (Antithesis UI property-based testing & fuzzing) | https://github.com/antithesishq/bombadil |
| **`check-gate`** | Local `./check.sh` canonical gate + optional GitHub Actions (`actions/checkout@v4`, `actions/setup-node@v4`, `pnpm/action-setup@v4`) | https://github.com/actions |

### Upstream skill sources (pinned in `src/templates/skills/UPSTREAM.json`)

| Source | Skills | Repository |
| --- | --- | --- |
| **`pstack` (Lauren / poteto)** | `correct`, `create-verification-skill`, `maintain-verification-skill`, `create-formal-verification-skill`, `maintain-formal-verification-skill`, `statechart`, `no-prose`, `no-comments` | https://github.com/cursor/plugins/tree/main/pstack/skills |
| **`mattpocock/skills` (Matt Pocock)** | `domain-modeling`, `codebase-design` | https://github.com/mattpocock/skills |
| **Kanon built-in** | `kanon-bootstrap`, `create-debug-skill`, `maintain-debug-skill` | Bundled in `src/templates/skills/` |
