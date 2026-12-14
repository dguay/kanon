import { z } from "zod";
import type { ComponentDefinition } from "../../core/types.js";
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
  planArtifacts(ctx) {
    return {
      files: [
        {
          path: ".kanon/sgconfig.base.yml",
          ownership: "managed",
          content: SGCONFIG_BASE,
        },
        {
          path: "sgconfig.yml",
          ownership: "scaffold-once",
          content: SGCONFIG_BASE,
        },
        {
          path: "codemods/no-shipped-console-log.yml",
          ownership: "scaffold-once",
          content: RULE_NO_CONSOLE_LOG,
        },
        {
          path: "codemods/no-await-in-loop.yml",
          ownership: "scaffold-once",
          content: RULE_NO_AWAIT_IN_LOOP,
        },
        {
          path: "codemods/no-non-null-assertion.yml",
          ownership: "scaffold-once",
          content: RULE_NO_NON_NULL_ASSERTION,
        },
      ],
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
