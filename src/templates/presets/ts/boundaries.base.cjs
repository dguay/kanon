// Managed by kanon (import-boundaries). Add repo-specific layer rules in dependency-cruiser.cjs.
// Modeled on dependency-cruiser's official recommended ruleset (no-circular, no-orphans,
// not-to-unresolvable, not-to-dev-dep, no-duplicate-dep-types) plus prod/test isolation.
/** @type {import('dependency-cruiser').IForbiddenRuleType[]} */
const kanonBaseBoundaryRules = [
  {
    name: "no-circular",
    severity: "error",
    comment: "Circular dependencies blur ownership and break layered architecture.",
    from: {},
    to: { circular: true },
  },
  {
    name: "no-orphans",
    severity: "warn",
    comment: "Unreachable source files rot quietly and mislead future agents.",
    from: {
      orphan: true,
      pathNot: [
        "(^|/)\\.[^/]+\\.(js|cjs|mjs|ts|json)$",
        "\\.d\\.ts$",
        "(^|/)index\\.(js|ts|tsx)$",
        "(^|/)main\\.(js|ts|tsx)$",
        "^tests/",
      ],
    },
    to: {},
  },
  {
    name: "not-to-unresolvable",
    severity: "error",
    comment: "Imports must resolve to real modules on disk or declared dependencies.",
    from: {},
    to: { couldNotResolve: true },
  },
  {
    name: "not-to-dev-dep",
    severity: "error",
    comment: "Production source under src/ must not import devDependencies.",
    from: {
      path: "^src",
      pathNot: "\\.(test|spec)\\.(js|ts|tsx)$",
    },
    to: {
      dependencyTypes: ["npm-dev"],
      dependencyTypesNot: ["type-only"],
      pathNot: ["node_modules/@types/"],
    },
  },
  {
    name: "no-duplicate-dep-types",
    severity: "warn",
    comment: "Avoid listing the same package in both dependencies and devDependencies.",
    from: {},
    to: {
      moreThanOneDependencyType: true,
      dependencyTypesNot: ["type-only"],
    },
  },
  {
    name: "no-test-imports-in-prod",
    severity: "error",
    comment: "Production source files must never import test utilities or fixtures.",
    from: { path: "^src" },
    to: { path: "^tests|\\.test\\.|\\.spec\\." },
  },
];

module.exports = { kanonBaseBoundaryRules };
