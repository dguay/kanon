// Managed by kanon (lint-rules, React profile). Do not edit directly; add repo overrides in eslint.config.mjs.
// Curated React bases: @eslint-react/eslint-plugin (recommended-type-checked)
// and eslint-plugin-react-you-might-not-need-an-effect (strict).
import eslintReact from "@eslint-react/eslint-plugin";
import reactYouMightNotNeedAnEffect from "eslint-plugin-react-you-might-not-need-an-effect";

const REACT_RESTRICTED_SYNTAX = [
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
  {
    selector:
      "CallExpression[callee.name='useEffect'], CallExpression[callee.object.name='React'][callee.property.name='useEffect']",
    message:
      "Raw useEffect is banned in product code. Derive values during render, handle side effects in event handlers, or move the primitive into an approved hook path.",
  },
];

/**
 * Create the kanon React ESLint flat config layer.
 * @param {object} [options]
 * @param {string[]} [options.allowUseEffectPaths]
 */
export function createKanonReactEslintConfig(options = {}) {
  const { allowUseEffectPaths = ["src/framework/**", "src/hooks/**"] } = options;

  return [
    eslintReact.configs["recommended-type-checked"],
    reactYouMightNotNeedAnEffect.configs.strict,
    {
      ignores: allowUseEffectPaths,
      rules: {
        "no-restricted-syntax": ["error", ...REACT_RESTRICTED_SYNTAX],
      },
    },
  ];
}
