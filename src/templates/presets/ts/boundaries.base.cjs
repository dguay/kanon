// Managed by kanon (import-boundaries). Add repo-specific layer rules in dependency-cruiser.cjs.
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
    name: "no-test-imports-in-prod",
    severity: "error",
    comment: "Production source files must never import test utilities or fixtures.",
    from: { path: "^src" },
    to: { path: "^tests|\\.test\\.|\\.spec\\." },
  },
];

module.exports = { kanonBaseBoundaryRules };
