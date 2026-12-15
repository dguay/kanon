import type { AgentTaskSpec, MergeReferenceSyntax, StaticConfigMergeSpec } from "./types.js";

/**
 * Static-config merge tasks ride the Hybrid Agent Task bridge (ADR 0001): they are queued in `.kanon.json`, picked up by
 * `/kanon-bootstrap` or an automated agent CLI, and stamped through `completeAgentTask` only after the deterministic
 * reference check below passes.
 */
const STATIC_CONFIG_MERGE_SKILL = "kanon-bootstrap";

interface StaticConfigMergeTaskInput {
  /** Repo-relative path of the existing config the user keeps (e.g. `eslint.config.mjs`). */
  readonly target: string;
  /** Exact module specifiers / paths the target must reference (e.g. `./.kanon/eslint.base.mjs`). */
  readonly references: readonly string[];
  /** Exact copy-paste snippet that wires the preset(s) into `target`. */
  readonly snippet: string;
  /** Human-readable config label used in summaries (e.g. "ESLint flat config"). */
  readonly toolLabel: string;
  /** Bump when the wiring contract changes so completed tasks are re-queued. */
  readonly templateVersion: number;
  /** How `target` references the preset; defaults to `js` (string literals). */
  readonly syntax?: MergeReferenceSyntax;
}

/** Verbs used in proof standards and validation errors for each reference syntax. */
function referenceVerb(syntax: MergeReferenceSyntax | undefined): { readonly does: string; readonly doesNot: string } {
  switch (syntax) {
    case "shell":
      return { does: "runs", doesNot: "does not run" };
    case "yaml":
      return { does: "lists", doesNot: "does not list" };
    case "js":
    case undefined:
      return { does: "imports or extends", doesNot: "does not import or extend" };
    default: {
      const _exhaustive: never = syntax;
      return _exhaustive;
    }
  }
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
      `${input.target} ${referenceVerb(input.syntax).does} ${refs} (kanon presets first, then every pre-existing repo rule, ` +
      "plugin, ignore, and override unchanged) and the tool still loads the config",
    merge: {
      target: input.target,
      references: input.references,
      snippet: input.snippet,
      ...(input.syntax !== undefined && input.syntax !== "js" ? { syntax: input.syntax } : {}),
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

/**
 * Splits a shell script or YAML document into unquoted words, dropping `#` comments (a `#` that starts a word), so a
 * commented-out line never counts as wiring. `separators` are word boundaries besides whitespace.
 */
function collectWords(source: string, separators: string): readonly string[] {
  const words: string[] = [];
  for (const line of source.split("\n")) {
    let word = "";
    let quote: string | undefined;
    let inWord = false;
    for (const ch of line) {
      if (quote !== undefined) {
        if (ch === quote) {
          quote = undefined;
        } else {
          word += ch;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        inWord = true;
        continue;
      }
      if (ch === "#" && !inWord) {
        break;
      }
      if (/\s/.test(ch) || separators.includes(ch)) {
        if (word.length > 0) words.push(word);
        word = "";
        inWord = false;
        continue;
      }
      word += ch;
      inWord = true;
    }
    if (word.length > 0) words.push(word);
  }
  return words;
}

/** `./.kanon/x/` and `.kanon/x` name the same repo-relative path. */
function normalizePathWord(word: string): string {
  return word.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
}

function referencesIn(content: string, syntax: MergeReferenceSyntax | undefined): (ref: string) => boolean {
  switch (syntax) {
    case "shell": {
      // A command word such as `./.kanon/run-gate.sh`, `sh .kanon/run-gate.sh`, or `"$ROOT/.kanon/run-gate.sh"`.
      const words = collectWords(content, ";&|()`").map(normalizePathWord);
      return (ref) => {
        const wanted = normalizePathWord(ref);
        return words.some((word) => word === wanted || word.endsWith(`/${wanted}`));
      };
    }
    case "yaml": {
      const words = new Set(collectWords(content, ",[]{}").map(normalizePathWord));
      return (ref) => words.has(normalizePathWord(ref));
    }
    case "js":
    case undefined: {
      const literals = collectStringLiterals(content);
      return (ref) => literals.has(ref);
    }
    default: {
      const _exhaustive: never = syntax;
      return _exhaustive;
    }
  }
}

/** References from `merge.references` that `content` (the target config) does not yet reference. */
export function missingMergeReferences(
  content: string | undefined,
  merge: StaticConfigMergeSpec,
): readonly string[] {
  if (content === undefined) {
    return merge.references;
  }
  const has = referencesIn(content, merge.syntax);
  return merge.references.filter((ref) => !has(ref));
}

/** Deterministic validator for a static-config merge task; `content` is the target config (undefined when missing). */
export function validateStaticConfigMerge(
  content: string | undefined,
  merge: StaticConfigMergeSpec,
): { readonly ok: boolean; readonly errors: readonly string[] } {
  if (content === undefined) {
    return { ok: false, errors: [`Existing config is missing: ${merge.target} (it must be kept, not deleted)`] };
  }
  const { doesNot } = referenceVerb(merge.syntax);
  const errors = missingMergeReferences(content, merge).map(
    (ref) => `${merge.target} ${doesNot} the kanon preset "${ref}"`,
  );
  return { ok: errors.length === 0, errors };
}
