import { applyEdits, modify, parse } from "jsonc-parser";
import type { JsonPatchSpec } from "../types.js";

export interface JsonPatchResult {
  readonly nextContent: string;
  readonly changed: boolean;
  readonly changedKeys: readonly string[];
  readonly ownedKeys: readonly string[];
}

function getNestedValue(root: unknown, path: readonly string[]): { found: boolean; value: unknown } {
  let cursor: unknown = root;
  for (const segment of path) {
    if (cursor === null || typeof cursor !== "object" || Array.isArray(cursor)) {
      return { found: false, value: undefined };
    }
    const record: Record<string, unknown> = Object.fromEntries(Object.entries(cursor));
    if (!(segment in record)) {
      return { found: false, value: undefined };
    }
    cursor = record[segment];
  }
  return { found: true, value: cursor };
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function detectIndent(text: string): { tabSize: number; insertSpaces: boolean } {
  const match = /\n([ \t]+)"/.exec(text);
  const sample = match?.[1];
  if (sample === undefined) {
    return { tabSize: 2, insertSpaces: true };
  }
  if (sample.startsWith("\t")) {
    return { tabSize: 1, insertSpaces: false };
  }
  return { tabSize: sample.length, insertSpaces: true };
}

export function applyJsonPatch(
  existingContent: string | undefined,
  spec: JsonPatchSpec,
): JsonPatchResult {
  const baseText = existingContent === undefined ? "{}\n" : existingContent;
  const indent = detectIndent(baseText);
  let currentText = baseText;
  let parsed: unknown = parse(currentText);
  if (parsed === null || typeof parsed !== "object") {
    parsed = {};
    currentText = "{}\n";
  }

  const changedKeys: string[] = [];
  const ownedKeys: string[] = [];

  for (const edit of spec.edits) {
    const dottedKey = edit.path.join(".");
    ownedKeys.push(dottedKey);
    const existing = getNestedValue(parsed, edit.path);

    if (edit.strategy === "set-if-absent" && existing.found) {
      continue;
    }

    if (existing.found && deepEqual(existing.value, edit.value)) {
      continue;
    }

    const edits = modify(currentText, [...edit.path], edit.value, {
      formattingOptions: {
        tabSize: indent.tabSize,
        insertSpaces: indent.insertSpaces,
        eol: "\n",
      },
    });
    currentText = applyEdits(currentText, edits);
    parsed = parse(currentText);
    changedKeys.push(dottedKey);
  }

  const normalized = currentText.endsWith("\n") ? currentText : `${currentText}\n`;
  const changed = existingContent === undefined || normalized !== existingContent;

  return {
    nextContent: normalized,
    changed,
    changedKeys,
    ownedKeys,
  };
}
