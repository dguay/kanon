import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { z } from "zod";
import { getGitHead } from "./manifest.js";
import {
  SKILL_MIRROR_TARGETS,
  type DetectedPackageJson,
  type PackageManager,
  type RepoFacts,
  type StackId,
} from "./types.js";

const packageJsonSchema = z.object({
  name: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  scripts: z.record(z.string(), z.string()).optional(),
});

const PROBED_FILES = [
  "package.json",
  "tsconfig.json",
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "pyproject.toml",
  "eslint.config.mjs",
  "eslint.config.js",
  "eslint.config.ts",
  "biome.json",
  "dependency-cruiser.cjs",
  "knip.json",
  "vitest.config.ts",
  "check.sh",
  "AGENTS.md",
  "CLAUDE.md",
  "GLOSSARY.md",
  "GLOSSARY-MAP.md",
  ".gitignore",
  ".kanon.json",
  ".github/pull_request_template.md",
  ".github/workflows/kanon.yml",
  "verification/bombadil/spec.ts",
  "mise.toml",
] as const;

const SKILL_DIRS = [".agents/skills", ...SKILL_MIRROR_TARGETS] as const;

function readPackageJson(rootDir: string): DetectedPackageJson | undefined {
  const pkgPath = resolve(rootDir, "package.json");
  if (!existsSync(pkgPath)) {
    return undefined;
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    const parsed = packageJsonSchema.safeParse(raw);
    if (!parsed.success) {
      return undefined;
    }
    return {
      name: parsed.data.name,
      dependencies: parsed.data.dependencies ?? {},
      devDependencies: parsed.data.devDependencies ?? {},
      scripts: parsed.data.scripts ?? {},
    };
  } catch {
    return undefined;
  }
}

function detectPackageManager(existingFiles: ReadonlySet<string>): PackageManager {
  if (existingFiles.has("pnpm-lock.yaml")) return "pnpm";
  if (existingFiles.has("bun.lock") || existingFiles.has("bun.lockb")) return "bun";
  if (existingFiles.has("yarn.lock")) return "yarn";
  if (existingFiles.has("package-lock.json")) return "npm";
  return "pnpm";
}

function detectGitStatus(rootDir: string): { isGitRepo: boolean; gitHead: string | undefined; gitDirty: boolean } {
  try {
    const inside = execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (inside !== "true") {
      return { isGitRepo: false, gitHead: undefined, gitDirty: false };
    }
    const status = execFileSync("git", ["status", "--porcelain"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return {
      isGitRepo: true,
      gitHead: getGitHead(rootDir),
      gitDirty: status.length > 0,
    };
  } catch {
    return { isGitRepo: false, gitHead: undefined, gitDirty: false };
  }
}

function sanitizePackageName(raw: string): string {
  const stripped = raw
    .replace(/^@[^/]+\//, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return stripped.length > 0 ? stripped : "app";
}

export function inspectRepo(rootDir: string): RepoFacts {
  const absRoot = resolve(rootDir);
  const existingFiles = new Set<string>();
  for (const rel of PROBED_FILES) {
    if (existsSync(resolve(absRoot, rel))) {
      existingFiles.add(rel);
    }
  }

  const existingSkillDirs: string[] = [];
  for (const dir of SKILL_DIRS) {
    if (existsSync(resolve(absRoot, dir))) {
      existingSkillDirs.push(dir);
    }
  }

  const packageJson = readPackageJson(absRoot);
  const allDeps = new Set<string>([
    ...Object.keys(packageJson?.dependencies ?? {}),
    ...Object.keys(packageJson?.devDependencies ?? {}),
  ]);

  const stacks: StackId[] = [];
  if (existingFiles.has("tsconfig.json") || allDeps.has("typescript") || existingFiles.has("package.json")) {
    stacks.push("typescript");
  }
  if (existingFiles.has("pyproject.toml")) {
    stacks.push("python");
  }
  if (stacks.length === 0) {
    stacks.push("typescript");
  }

  const frameworks: ("react" | "node" | "next" | "vite")[] = [];
  if (allDeps.has("react")) frameworks.push("react");
  if (allDeps.has("next")) frameworks.push("next");
  if (allDeps.has("vite")) frameworks.push("vite");
  if (allDeps.has("@types/node") || frameworks.length === 0) frameworks.push("node");

  const git = detectGitStatus(absRoot);
  const packageName = sanitizePackageName(packageJson?.name ?? basename(absRoot));

  return {
    rootDir: absRoot,
    isGitRepo: git.isGitRepo,
    gitHead: git.gitHead,
    gitDirty: git.gitDirty,
    packageName,
    packageManager: detectPackageManager(existingFiles),
    packageJson,
    stacks,
    frameworks,
    existingFiles,
    existingSkillDirs,
  };
}
