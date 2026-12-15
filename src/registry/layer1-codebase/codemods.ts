import { z } from "zod";
import { staticConfigMergeTask } from "../../core/static-config-merge.js";
import type { ComponentDefinition, DesiredFile, ToolConfigKind } from "../../core/types.js";
import { detectExistingConfig, pickMergeTarget } from "../brownfield-config.js";
import { presetPackage } from "../versions.js";

const optionsSchema: z.ZodType<Record<string, never>> = z.record(z.string(), z.never());

const SGCONFIG_BASE = `# Managed by kanon (codemods). Extend via sgconfig.yml.
ruleDirs:
  - codemods
`;

const RULE_NO_CONSOLE_LOG = `id: no-shipped-console-log
language: typescript
severity: warning
message: Remove console.log or route diagnostics through the repository structured logger.
rule:
  pattern: console.log($$$ARGS)
`;

const RULE_NO_AWAIT_IN_LOOP = `id: no-await-in-loop
language: typescript
severity: warning
message: Avoid sequential await inside loops unless ordering is required; consider Promise.all.
rule:
  pattern: await $EXPR
  inside:
    stopBy: end
    any:
      - kind: for_statement
      - kind: for_in_statement
      - kind: while_statement
`;

const RULE_NO_NON_NULL_ASSERTION = `id: no-non-null-assertion
language: typescript
severity: warning
message: Avoid non-null assertions (!); narrow the value explicitly or validate at the boundary.
rule:
  kind: non_null_expression
`;

const SGCONFIG_KINDS: ReadonlySet<ToolConfigKind> = new Set(["ast-grep"]);
/** Managed rule directory an existing sgconfig lists under `ruleDirs` on Merge/wire preset. */
const MANAGED_RULE_DIR = ".kanon/codemods";
const MERGE_TASK_VERSION = 1;

const STARTER_RULES: readonly { readonly name: string; readonly content: string }[] = [
  { name: "no-shipped-console-log.yml", content: RULE_NO_CONSOLE_LOG },
  { name: "no-await-in-loop.yml", content: RULE_NO_AWAIT_IN_LOOP },
  { name: "no-non-null-assertion.yml", content: RULE_NO_NON_NULL_ASSERTION },
];

function sgconfigMergeSnippet(target: string): string {
  return [
    `# In ${target}, add kanon's managed rule directory to ruleDirs, keeping your existing entries:`,
    "ruleDirs:",
    `  - ${MANAGED_RULE_DIR}`,
    "  # - ...your existing rule directories stay here unchanged",
    "",
  ].join("\n");
}

export const codemodsComponent: ComponentDefinition<Record<string, never>> = {
  id: "codemods",
  layer: 1,
  mode: "cli",
  summary: "ast-grep AST codemod runner with curated starter rules from the official TypeScript catalog",
  stacks: ["typescript", "python"],
  defaultSelected: false,
  templateVersion: 2,
  optionsSchema,
  defaultOptions() {
    return {};
  },
  detectBrownfield(ctx) {
    return detectExistingConfig({
      facts: ctx.facts,
      templatesDir: ctx.templatesDir,
      kinds: SGCONFIG_KINDS,
      mergeableKinds: SGCONFIG_KINDS,
    });
  },
  planArtifacts(ctx) {
    if (ctx.brownfield?.resolution === "adopt") {
      // Adopt as-is: no orphaned .kanon rules, no ast-grep install, no codemod:check script.
      return { files: [] };
    }

    // Merge/wire keeps the existing sgconfig and its rule dirs; kanon's curated rules ship as a managed rule dir.
    const mergeTarget = pickMergeTarget(ctx.brownfield, ["sgconfig.yml", "sgconfig.yaml"]);
    const files: DesiredFile[] =
      mergeTarget !== undefined
        ? STARTER_RULES.map((rule) => ({
            path: `${MANAGED_RULE_DIR}/${rule.name}`,
            ownership: "managed" as const,
            content: rule.content,
          }))
        : [
            { path: ".kanon/sgconfig.base.yml", ownership: "managed", content: SGCONFIG_BASE },
            { path: "sgconfig.yml", ownership: "scaffold-once", content: SGCONFIG_BASE },
            ...STARTER_RULES.map((rule) => ({
              path: `codemods/${rule.name}`,
              ownership: "scaffold-once" as const,
              content: rule.content,
            })),
          ];

    return {
      files,
      ...(mergeTarget !== undefined
        ? {
            agentTask: staticConfigMergeTask({
              target: mergeTarget,
              references: [MANAGED_RULE_DIR],
              snippet: sgconfigMergeSnippet(mergeTarget),
              toolLabel: "ast-grep project config",
              templateVersion: MERGE_TASK_VERSION,
              syntax: "yaml",
            }),
          }
        : {}),
      jsonPatches: [
        {
          path: "package.json",
          edits: [
            {
              path: ["scripts", "codemod:check"],
              value: "ast-grep scan",
              strategy: "set-if-absent",
            },
          ],
        },
      ],
      packages: [presetPackage(ctx.templatesDir, "@ast-grep/cli")],
    };
  },
};
