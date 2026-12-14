# Glossary

## Blueprint

The declarative desired state returned by a Component for a specific repository (`files`, `jsonPatches`, `markerPatches`, `packages`, and optional `agentTask`). Blueprints describe what should exist without touching disk.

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

The pure, ordered list of Reconciliation operations (`noop`, `create`, `upgrade`, `conflict`, `patch-json`, `patch-marker`, `install-packages`, `mirror-skills`, `queue-agent`, `flag-stale-agent`) computed before writing anything to disk.

## Stack Adapter

The seam isolating language/toolchain specifics (package detection, install commands, preset generation) from the stack-agnostic reconciliation engine.

## Sync Commit

The Git commit SHA (`syncCommit`) recorded when a Hybrid artifact (such as `verify-<app>`, `debug-<app>`, or a formal model) was last proven accurate against the repository's covered paths.
