import { z } from "zod";
import { staticConfigMergeTask } from "../../core/static-config-merge.js";
import { loadTemplateFile } from "../../core/templates.js";
import type {
  ComponentDefinition,
  DesiredFile,
  MarkerPatchSpec,
  PackageManager,
  ToolConfigKind,
} from "../../core/types.js";
import { detectExistingConfig } from "../brownfield-config.js";

const optionsSchema = z.object({
  includeCiWorkflow: z.boolean(),
  nodeVersion: z.string().min(1),
});

type CheckGateOptions = z.infer<typeof optionsSchema>;

const GATE_KINDS: ReadonlySet<ToolConfigKind> = new Set(["check-script"]);
const RUNNER_PATH = "./.kanon/run-gate.sh";
const CHECK_SH_PATH = "./check.sh";
const PKG_CHECK_PATH = "package.json#scripts.check";
const MERGE_TASK_VERSION = 1;

function gateMergeSnippet(target: string): string {
  return [
    `# Add this line to ${target} (after \`set -e\` / \`cd "$(dirname "$0")"\`), next to your existing checks:`,
    RUNNER_PATH,
    "",
  ].join("\n");
}

function pkgCheckMergeSnippet(): string {
  return [
    "// 1. In package.json, point scripts.check at ./check.sh:",
    "{",
    '  "scripts": {',
    '    "check": "./check.sh"',
    "  }",
    "}",
    "// 2. Move any extra commands from your previous scripts.check (for example build) into check.sh below ./.kanon/run-gate.sh.",
    "",
  ].join("\n");
}

function bothGateMergeSnippet(target: string): string {
  return [
    `# 1. In ${target} (after \`set -e\` / \`cd "$(dirname "$0")"\`), run kanon's managed gate:`,
    RUNNER_PATH,
    "",
    '# 2. In package.json, point scripts.check at "./check.sh" and move any extra commands from the old scripts.check into check.sh.',
    "",
  ].join("\n");
}

function pkgRunPrefix(pm: PackageManager): string {
  switch (pm) {
    case "pnpm":
      return "pnpm run";
    case "npm":
      return "npm run";
    case "yarn":
      return "yarn";
    case "bun":
      return "bun run";
    default: {
      const _exhaustive: never = pm;
      return _exhaustive;
    }
  }
}

function buildWorkflow(pm: PackageManager, nodeVersion: string): string {
  const setupPm =
    pm === "pnpm"
      ? `      - uses: pnpm/action-setup@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: "${nodeVersion}"\n          cache: "pnpm"\n      - run: pnpm install --frozen-lockfile`
      : pm === "bun"
        ? `      - uses: oven-sh/setup-bun@v2\n      - run: bun install --frozen-lockfile`
        : pm === "yarn"
          ? `      - uses: actions/setup-node@v4\n        with:\n          node-version: "${nodeVersion}"\n          cache: "yarn"\n      - run: yarn install --immutable`
          : `      - uses: actions/setup-node@v4\n        with:\n          node-version: "${nodeVersion}"\n          cache: "npm"\n      - run: npm ci`;

  return `name: Kanon Gate

on:
  pull_request:
  push:
    branches: [main]

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
${setupPm}
      - run: ./check.sh
`;
}

export const checkGateComponent: ComponentDefinition<CheckGateOptions> = {
  id: "check-gate",
  layer: 2,
  mode: "cli",
  summary: "Canonical local ./check.sh gate running installed layers in fail-fast order (optional CI workflow)",
  stacks: ["typescript"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  defaultOptions() {
    return {
      includeCiWorkflow: false,
      nodeVersion: "22",
    };
  },
  detectBrownfield(ctx) {
    return detectExistingConfig({
      facts: ctx.facts,
      templatesDir: ctx.templatesDir,
      kinds: GATE_KINDS,
      mergeableKinds: GATE_KINDS,
    });
  },
  planArtifacts(ctx) {
    const resolution = ctx.brownfield?.resolution;
    const steps: string[] = [];
    if (ctx.selectedComponents.has("strict-types")) steps.push("run_if_script typecheck");
    if (ctx.selectedComponents.has("lint-rules")) steps.push("run_if_script lint");
    if (ctx.selectedComponents.has("import-boundaries")) steps.push("run_if_script boundaries");
    if (ctx.selectedComponents.has("dead-code")) steps.push("run_if_script dead-code");
    if (ctx.selectedComponents.has("codemods")) steps.push("run_if_script codemod:check");
    steps.push("run_if_script test");

    const runner = loadTemplateFile(ctx.templatesDir, "scripts/run-gate.sh.tmpl", {
      pkgRun: pkgRunPrefix(ctx.facts.packageManager),
      steps: steps.join("\n"),
    });

    const wrapper = `#!/bin/sh
set -eu

cd "$(dirname "$0")"

./.kanon/run-gate.sh

# Add custom repository-specific checks below. Upgrading kanon updates .kanon/run-gate.sh without touching this file.
`;

    const isMerge = resolution === "merge";
    const hasExistingCheckSh = isMerge && ctx.brownfield?.paths.includes("check.sh") === true;
    const hasExistingPkgCheck = isMerge && ctx.brownfield?.paths.includes(PKG_CHECK_PATH) === true;

    // Adopt as-is keeps the existing gate untouched: no orphaned .kanon/run-gate.sh and no check script edits.
    const files: DesiredFile[] =
      resolution === "adopt"
        ? []
        : [
            {
              path: ".kanon/run-gate.sh",
              ownership: "managed",
              content: runner,
              executable: true,
            },
          ];
    // Merge/wire keeps an existing check.sh untouched; when only package.json#scripts.check existed, scaffold check.sh.
    if (resolution !== "adopt" && !hasExistingCheckSh) {
      files.push({
        path: "check.sh",
        ownership: "scaffold-once",
        content: wrapper,
        executable: true,
      });
    }

    const markerPatches: MarkerPatchSpec[] = ctx.options.includeCiWorkflow
      ? [
          {
            path: ".github/workflows/kanon.yml",
            markerId: "ci-workflow",
            style: "hash",
            position: "top",
            content: buildWorkflow(ctx.facts.packageManager, ctx.options.nodeVersion),
          },
        ]
      : [];

    const agentTask = hasExistingCheckSh
      ? staticConfigMergeTask({
          target: "check.sh",
          references: [RUNNER_PATH],
          snippet: hasExistingPkgCheck ? bothGateMergeSnippet("check.sh") : gateMergeSnippet("check.sh"),
          toolLabel: "gate script",
          templateVersion: MERGE_TASK_VERSION,
          syntax: "shell",
          ...(hasExistingPkgCheck
            ? { extraTargets: [{ target: "package.json", references: [CHECK_SH_PATH], syntax: "package-script" }] }
            : {}),
        })
      : hasExistingPkgCheck
        ? staticConfigMergeTask({
            target: "package.json",
            references: [CHECK_SH_PATH],
            snippet: pkgCheckMergeSnippet(),
            toolLabel: "package.json check script",
            templateVersion: MERGE_TASK_VERSION,
            syntax: "package-script",
            extraTargets: [{ target: "check.sh", references: [RUNNER_PATH], syntax: "shell" }],
          })
        : undefined;

    return {
      files,
      markerPatches,
      ...(agentTask !== undefined ? { agentTask } : {}),
      jsonPatches:
        resolution === "adopt" || hasExistingPkgCheck
          ? []
          : [
              {
                path: "package.json",
                edits: [{ path: ["scripts", "check"], value: "./check.sh", strategy: "set-if-absent" }],
              },
            ],
    };
  },
};
