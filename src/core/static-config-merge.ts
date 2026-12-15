import type { AgentTaskSpec, StaticConfigMergeSpec } from "./types.js";

/**
 * Static-config merge tasks ride the Hybrid Agent Task bridge (ADR 0001): they are queued in `.kanon.json`, picked up by
 * `/kanon-bootstrap` or an automated agent CLI, and stamped through `completeAgentTask` only after the deterministic
 * reference check below passes.
 */
const STATIC_CONFIG_MERGE_SKILL = "kanon-bootstrap";

interface StaticConfigMergeTaskInput {
  /** Repo-relative path of the existing config the user keeps (e.g. `eslint.config.mjs`). */
  readonly target: string;
  /** Exact module specifiers the target must import or extend (e.g. `./.kanon/eslint.base.mjs`). */
  readonly references: readonly string[];
  /** Exact copy-paste snippet that wires the preset(s) into `target`. */
  readonly snippet: string;
  /** Human-readable config label used in summaries (e.g. "ESLint flat config"). */
  readonly toolLabel: string;
  /** Bump when the wiring contract changes so completed tasks are re-queued. */
  readonly templateVersion: number;
}

/** Builds the Blueprint `agentTask` for a Merge/wire preset resolution. Reusable by every static Component. */
export function staticConfigMergeTask(input: StaticConfigMergeTaskInput): AgentTaskSpec {
  const refs = input.references.join(", ");
  return {
    generatorSkill: STATIC_CONFIG_MERGE_SKILL,
    maintainSkill: undefined,
    templateVersion: input.templateVersion,
    expectedPaths: [input.target],
    defaultCoveredPaths: [input.target],
    summary: `Wire ${refs} into the existing ${input.toolLabel} ${input.target} while preserving every existing repo rule`,
    proofStandard:
      `${input.target} imports or extends ${refs} (kanon presets first, then every pre-existing repo rule, plugin, ` +
      "ignore, and override unchanged) and the tool still loads the config",
    merge: {
      target: input.target,
      references: input.references,
      snippet: input.snippet,
    },
  };
}

/**
 * Collects the contents of every string literal in a JS/TS/JSON(C) source, ignoring `//` and `/* *\/` comments, so a
 * commented-out import never counts as wiring.
 */
function collectStringLiterals(source: string): ReadonlySet<string> {
  const literals = new Set<string>();
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      const end = source.indexOf("\n", i + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < source.length && source[j] !== ch) {
        j += source[j] === "\\" ? 2 : 1;
      }
      literals.add(source.slice(i + 1, j));
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return literals;
}

/** References from `merge.references` that `content` (the target config) does not yet import or extend. */
export function missingMergeReferences(
  content: string | undefined,
  merge: StaticConfigMergeSpec,
): readonly string[] {
  if (content === undefined) {
    return merge.references;
  }
  const literals = collectStringLiterals(content);
  return merge.references.filter((ref) => !literals.has(ref));
}

/** Deterministic validator for a static-config merge task; `content` is the target config (undefined when missing). */
export function validateStaticConfigMerge(
  content: string | undefined,
  merge: StaticConfigMergeSpec,
): { readonly ok: boolean; readonly errors: readonly string[] } {
  if (content === undefined) {
    return { ok: false, errors: [`Existing config is missing: ${merge.target} (it must be kept, not deleted)`] };
  }
  const errors = missingMergeReferences(content, merge).map(
    (ref) => `${merge.target} does not import or extend the kanon preset "${ref}"`,
  );
  return { ok: errors.length === 0, errors };
}
