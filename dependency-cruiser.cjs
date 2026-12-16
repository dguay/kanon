/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular dependencies hide ownership and break pure reconciliation.",
      from: {},
      to: { circular: true },
    },
    {
      name: "core-must-not-depend-on-cli",
      severity: "error",
      comment: "src/core/ is a pure zero-UI engine and must never import src/cli/.",
      from: { path: "^src/core" },
      to: { path: "^src/cli" },
    },
    {
      name: "core-must-not-depend-on-registry",
      severity: "error",
      comment: "src/core/ operates on generic ComponentDefinition contracts, never concrete registry components.",
      from: { path: "^src/core" },
      to: { path: "^src/registry" },
    },
    {
      name: "core-must-not-depend-on-stacks",
      severity: "error",
      comment: "src/core/ depends only on types and abstractions, not concrete stack adapters.",
      from: { path: "^src/core" },
      to: { path: "^src/stacks" },
    },
    {
      name: "stacks-must-not-depend-on-cli-or-registry",
      severity: "error",
      comment: "Stack adapters stay below registry and CLI layers.",
      from: { path: "^src/stacks" },
      to: { path: "^src/(cli|registry)" },
    },
    {
      name: "registry-must-not-depend-on-cli",
      severity: "error",
      comment: "Components return declarative blueprints and must never prompt or import CLI UI.",
      from: { path: "^src/registry" },
      to: { path: "^src/cli" },
    },
    {
      name: "no-test-imports-in-src",
      severity: "error",
      comment: "Production source must not import from tests/.",
      from: { path: "^src" },
      to: { path: "^tests" },
    },
  ],
  options: {
    exclude: { path: "^src/templates/" },
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
  },
};
