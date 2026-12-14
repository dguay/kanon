// Managed by kanon (lint-rules). Do not edit directly; add repo overrides in eslint.config.mjs.
// Curated community bases: @eslint/js, typescript-eslint (strictTypeChecked), eslint-plugin-unicorn (unopinionated),
// layered with Poteto Pyramid prescriptive agent guardrails.
import js from "@eslint/js";
import unicorn from "eslint-plugin-unicorn";
import globals from "globals";
import tseslint from "typescript-eslint";

const KANON_RESTRICTED_SYNTAX = [
  {
    selector: "CallExpression[callee.object.name='console'][callee.property.name='log']",
    message:
      "Do not ship console.log. Use the project structured logger or remove debug output.",
  },
  {
    selector: "CallExpression[callee.name='setTimeout']",
    message:
      "Avoid raw setTimeout workarounds. Prefer explicit state transitions, awaiting promises, or a dedicated scheduler module.",
  },
  {
    selector: "CallExpression[callee.name='requestAnimationFrame']",
    message:
      "Avoid ad-hoc requestAnimationFrame timers in product code. Encapsulate frame scheduling in a single approved primitive.",
  },
];

/**
 * Create the kanon base ESLint flat config.
 * @param {object} [options]
 * @param {boolean} [options.browser]
 * @param {string[]} [options.ignores]
 */
export function createKanonEslintConfig(options = {}) {
  const { browser = false, ignores = [] } = options;

  return tseslint.config(
    {
      ignores: ["dist/**", "node_modules/**", ".kanon/**", "verification/traces/**", ...ignores],
    },
    js.configs.recommended,
    ...tseslint.configs.strictTypeChecked,
    unicorn.configs.unopinionated,
    {
      languageOptions: {
        globals: browser ? { ...globals.browser, ...globals.node } : globals.node,
        parserOptions: {
          projectService: true,
        },
      },
      rules: {
        "@typescript-eslint/no-explicit-any": "error",
        "@typescript-eslint/consistent-type-assertions": [
          "error",
          {
            assertionStyle: "never",
          },
        ],
        "@typescript-eslint/ban-ts-comment": [
          "error",
          {
            "ts-ignore": true,
            "ts-nocheck": true,
            "ts-expect-error": "allow-with-description",
            minimumDescriptionLength: 10,
          },
        ],
        "@typescript-eslint/consistent-type-imports": [
          "error",
          { prefer: "type-imports", fixStyle: "inline-type-imports" },
        ],
        "@typescript-eslint/no-unused-vars": [
          "error",
          { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
        ],
        "no-restricted-syntax": ["error", ...KANON_RESTRICTED_SYNTAX],
      },
    },
    {
      files: ["*.config.mjs", "*.config.js", "*.config.ts", "*.config.cjs", "dependency-cruiser.cjs"],
      ...tseslint.configs.disableTypeChecked,
    },
    {
      files: ["**/*.cjs"],
      rules: {
        "@typescript-eslint/no-require-imports": "off",
        "unicorn/prefer-module": "off",
      },
    },
  );
}
