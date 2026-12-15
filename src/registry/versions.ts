import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import type { PackageSpec } from "../core/types.js";

const versionsMapSchema = z.record(z.string().min(1), z.string().min(1));

export type PresetPackageName =
  | "@antithesishq/bombadil"
  | "@ast-grep/cli"
  | "@eslint-react/eslint-plugin"
  | "@eslint/js"
  | "@stryker-mutator/core"
  | "@stryker-mutator/vitest-runner"
  | "@testing-library/react"
  | "@total-typescript/tsconfig"
  | "@tsconfig/strictest"
  | "@types/node"
  | "dependency-cruiser"
  | "eslint"
  | "eslint-plugin-react-you-might-not-need-an-effect"
  | "eslint-plugin-unicorn"
  | "fast-check"
  | "globals"
  | "jsdom"
  | "knip"
  | "typescript"
  | "typescript-eslint"
  | "vitest";

const cache = new Map<string, Readonly<Record<string, string>>>();

function loadVersions(templatesDir: string): Readonly<Record<string, string>> {
  const existing = cache.get(templatesDir);
  if (existing !== undefined) {
    return existing;
  }
  const raw: unknown = JSON.parse(
    readFileSync(resolve(templatesDir, "presets/versions.json"), "utf8"),
  );
  const parsed = versionsMapSchema.parse(raw);
  cache.set(templatesDir, parsed);
  return parsed;
}

export function presetPackage(
  templatesDir: string,
  name: PresetPackageName,
  dev = true,
): PackageSpec {
  const versions = loadVersions(templatesDir);
  const version = versions[name];
  if (version === undefined) {
    throw new Error(`Missing version entry for "${name}" in presets/versions.json`);
  }
  return { name, version, dev };
}
