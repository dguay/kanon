import { z } from "zod";
import type { ComponentDefinition } from "../../core/types.js";

const optionsSchema: z.ZodType<Record<string, never>> = z.record(z.string(), z.never());

const SGCONFIG_BASE = `# Managed by kanon (codemods). Extend via sgconfig.yml.
ruleDirs:
  - codemods
`;

const STARTER_RULE = `id: no-shipped-console-log
language: typescript
severity: warning
message: Remove console.log or route diagnostics through the repository structured logger.
rule:
  pattern: console.log($$$ARGS)
`;

export const codemodsComponent: ComponentDefinition<Record<string, never>> = {
  id: "codemods",
  layer: 1,
  mode: "cli",
  summary: "AST codemod runner (ast-grep) and starter rule folder for structural migrations",
  stacks: ["typescript", "python"],
  defaultSelected: false,
  templateVersion: 1,
  optionsSchema,
  defaultOptions() {
    return {};
  },
  planArtifacts() {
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
          content: STARTER_RULE,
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
      packages: [{ name: "@ast-grep/cli", version: "^0.36.0", dev: true }],
    };
  },
};
