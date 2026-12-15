# Glossary

## Adoption

The **Adopt as-is** Brownfield Resolution: kanon records the existing repository artifact (for example `biome.json`) in the Manifest under the Component's `brownfield` field and writes nothing that would duplicate or orphan it (no presets, packages, or scripts). Re-runs keep the recorded Adoption without re-prompting. For a Mirror Conflict the same resolution is labeled **Keep mirror local**: the mirror entry stays untouched and is recorded under `mirrorConflicts` in the Manifest.

## Backup & replace

The Brownfield Resolution that moves (renames, never copies) each existing artifact to `<file>.kanon.bak` before scaffolding kanon's own version, so the tool never sees two competing configs. Backups stay visible to git and the wizard reminds you to review and remove them. For a Mirror Conflict, the mirror entry moves to `<mirror>/<name>.kanon.bak` and kanon's link or copy takes its place.

## Blueprint

The declarative desired state returned by a Component for a specific repository (`files`, `jsonPatches`, `markerPatches`, `packages`, and optional `agentTask`). Blueprints describe what should exist without touching disk.

## Brownfield Resolution

How a Component treats a pre-existing repository equivalent it detects on first install: `adopt` (Adoption), `merge` (install kanon presets alongside the existing artifact and queue a Static-config Merge Task to wire them in), or `replace` (Backup & replace). Each Component reports its detection, compatibility, and default resolution through the optional `detectBrownfield` hook, which selects its rows from the inspector's shared Tool Config detection table (linters, `tsconfig.json`, dependency-cruiser, knip, `check.sh`, Vitest/Jest, ast-grep). Merge/wire preset is offered, and is the default, only when every detected config is one kanon can wire its preset into; incompatible tools or formats (Jest, Biome, legacy eslintrc, JSON dependency-cruiser or knip configs) default to Adoption. The planner applies the resolution and the major-version guard (merge/replace never mix an older installed major with kanon's preset major without an explicit upgrade).

## Component

One installable capability mapped to a single Poteto Pyramid layer (1 through 5). A Component is either **CLI** (fully deterministic) or **Hybrid** (deterministic CLI scaffolding plus a queued Agent Task).

## Drift

A difference between what `kanon` last wrote (`baseHash` or `syncCommit`) and the current repository state. For `managed` files, Drift means local edits occurred on a managed file. For Hybrid artifacts, Drift means covered source files changed since `syncCommit`.

## Manifest

The `.kanon.json` file committed at the target repository root. It records installed Component versions, selected options, tracked file hashes (`baseHash`), owned JSON keys, skill mirrors, and Hybrid Agent Task status.

## Mirror Conflict

A pre-existing entry at a planned skill mirror target (`<mirror>/<skill>` for a skill kanon manages): a real directory or file that is not a byte-identical kanon copy of the canonical skill, or a symlink that does not point at the canonical skill. The planner reports it as a `mirror-conflict` operation, and the applier never touches it until it has an explicit resolution: **Promote to canonical**, **Keep mirror local** (Adoption), or **Backup & replace**. Mirror folder entries for skills kanon does not manage are never inspected.

## Ownership

The upgrade contract for a tracked file:
- **managed**: owned by `kanon` base presets or upkeep skills; auto-upgrades when unmodified locally, raises a Conflict on local edits.
- **merged**: shared file edited only inside owned JSON keys or delimited `kanon` comment markers.
- **scaffold-once**: created once and owned by the repository or agent afterward; never overwritten on re-run.

## Plan

The pure, ordered list of Reconciliation operations (`noop`, `create`, `upgrade`, `conflict`, `local-drift`, `adopt`, `replace`, `mirror-conflict`, `promote-skill`, `patch-json`, `patch-marker`, `install-packages`, `mirror-skills`, `queue-agent`, `flag-stale-agent`) computed before writing anything to disk.

## Promote to canonical

The Mirror Conflict resolution offered when a mirror holds a real skill directory and `.agents/skills/<name>` does not exist yet. The directory is renamed (never copied) into the canonical skills directory, and the mirror is linked or copied back to it. If kanon's own skill files differ from the promoted ones, those files surface as regular conflicts.

## Static-config Merge Task

The Agent Task queued when a static Component resolves a Brownfield detection with **Merge/wire preset**. It is stored as the Component's `agentTask` with a `merge` field: the existing `target` config, the exact `.kanon/...` `references` it must import or extend, a copy-paste `snippet`, and the reference `syntax` (`js` by default, `shell` for a gate script that must run `./.kanon/run-gate.sh`, `yaml` for an `sgconfig.yml` that must list `.kanon/codemods` under `ruleDirs`). It uses the same Manifest bridge as Hybrid tasks (`kanon agent-plan`, `/kanon-bootstrap`, automated agent CLIs), and its deterministic validator passes only when the target references every expected preset outside comments: as a string literal (`js`), a command word (`shell`, also `"$ROOT/.kanon/..."`), or a scalar value (`yaml`), with `./` prefixes ignored for the latter two. A pending task whose target already references the presets, for example after the user pasted the snippet, is marked completed on the next `kanon` run without prompts or an agent run.

## Stack Adapter

The seam isolating language/toolchain specifics (package detection, install commands, preset generation) from the stack-agnostic reconciliation engine.

## Sync Commit

The Git commit SHA (`syncCommit`) recorded when a Hybrid artifact (such as `verify-<app>`, `debug-<app>`, or a formal model) was last proven accurate against the repository's covered paths.
