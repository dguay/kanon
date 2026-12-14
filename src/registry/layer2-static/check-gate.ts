import { z } from "zod";
import { loadTemplateFile } from "../../core/templates.js";
import type {
  ComponentDefinition,
  DesiredFile,
  MarkerPatchSpec,
  PackageManager,
} from "../../core/types.js";

const optionsSchema = z.object({
  includeCiWorkflow: z.boolean(),
  nodeVersion: z.string().min(1),
});

type CheckGateOptions = z.infer<typeof optionsSchema>;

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
  planArtifacts(ctx) {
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

    const files: DesiredFile[] = [
      {
        path: ".kanon/run-gate.sh",
        ownership: "managed",
        content: runner,
        executable: true,
      },
      {
        path: "check.sh",
        ownership: "scaffold-once",
        content: wrapper,
        executable: true,
      },
    ];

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

    return {
      files,
      markerPatches,
      jsonPatches: [
        {
          path: "package.json",
          edits: [
            {
              path: ["scripts", "check"],
              value: "./check.sh",
              strategy: "set-if-absent",
            },
          ],
        },
      ],
    };
  },
};
