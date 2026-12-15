# Glossary

## Adoption

The **Adopt as-is** Brownfield Resolution: kanon records the existing repository artifact (for example `biome.json`) in the Manifest under the Component's `brownfield` field and writes nothing that would duplicate or orphan it (no presets, packages, or scripts). Re-runs keep the recorded Adoption without re-prompting.

## Backup & replace

The Brownfield Resolution that moves (renames, never copies) each existing artifact to `<file>.kanon.bak` before scaffolding kanon's own version, so the tool never sees two competing configs. Backups stay visible to git and the wizard reminds you to review and remove them.

## Blueprint

The declarative desired state returned by a Component for a specific repository (`files`, `jsonPatches`, `markerPatches`, `packages`, and optional `agentTask`). Blueprints describe what should exist without touching disk.

## Brownfield Resolution

How a Component treats a pre-existing repository equivalent it detects on first install: `adopt` (Adoption), `merge` (install kanon presets alongside the existing artifact for wiring), or `replace` (Backup & replace). Each Component reports its detection, compatibility, and default resolution through the optional `detectBrownfield` hook; the planner applies the resolution and the major-version guard (merge/replace never mix an older installed major with kanon's preset major without an explicit upgrade).

## Component

One installable capability mapped to a single Poteto Pyramid layer (1 through 5). A Component is either **CLI** (fully deterministic) or **Hybrid** (deterministic CLI scaffolding plus a queued Agent Task).

## Drift

A difference between what `kanon` last wrote (`baseHash` or `syncCommit`) and the current repository state. For `managed` files, Drift means local edits occurred on a managed file. For Hybrid artifacts, Drift means covered source files changed since `syncCommit`.

## Manifest

The `.kanon.json` file committed at the target repository root. It records installed Component versions, selected options, tracked file hashes (`baseHash`), owned JSON keys, skill mirrors, and Hybrid Agent Task status.

## Ownership

The upgrade contract for a tracked file:
- **managed**: owned by `kanon` base presets or upkeep skills; auto-upgrades when unmodified locally, raises a Conflict on local edits.
- **merged**: shared file edited only inside owned JSON keys or delimited `kanon` comment markers.
- **scaffold-once**: created once and owned by the repository or agent afterward; never overwritten on re-run.

## Plan

The pure, ordered list of Reconciliation operations (`noop`, `create`, `upgrade`, `conflict`, `adopt`, `replace`, `patch-json`, `patch-marker`, `install-packages`, `mirror-skills`, `queue-agent`, `flag-stale-agent`) computed before writing anything to disk.

## Stack Adapter

The seam isolating language/toolchain specifics (package detection, install commands, preset generation) from the stack-agnostic reconciliation engine.

## Sync Commit

The Git commit SHA (`syncCommit`) recorded when a Hybrid artifact (such as `verify-<app>`, `debug-<app>`, or a formal model) was last proven accurate against the repository's covered paths.
