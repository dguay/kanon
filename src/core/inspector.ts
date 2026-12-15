import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { z } from "zod";
import { hashDocContent } from "./hybrid-adoption.js";
import { getGitHead } from "./manifest.js";
import { scriptInvokesCheckGate } from "./static-config-merge.js";
import {
  SKILL_MIRROR_TARGETS,
  type DetectedPackageJson,
  type DetectedSkill,
  type FileHash,
  type PackageManager,
  type DetectedToolConfig,
  type RepoFacts,
  type StackId,
  type ToolConfigKind,
} from "./types.js";

const packageJsonSchema = z.object({
  name: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  scripts: z.record(z.string(), z.string()).optional(),
  eslintConfig: z.unknown().optional(),
  knip: z.unknown().optional(),
  jest: z.unknown().optional(),
});

const versionOnlySchema = z.object({ version: z.string() });

/**
 * Shared brownfield detection table: every pre-existing tool config a static Component could collide with, in each
 * tool's own resolution order. Component brownfield hooks select rows by `kind`.
 */
const TOOL_CONFIG_FILES: readonly { readonly path: string; readonly kind: ToolConfigKind }[] = [
  { path: "eslint.config.mjs", kind: "eslint-flat" },
  { path: "eslint.config.js", kind: "eslint-flat" },
  { path: "eslint.config.ts", kind: "eslint-flat" },
  { path: "eslint.config.cjs", kind: "eslint-flat" },
  { path: ".eslintrc", kind: "eslint-legacy" },
  { path: ".eslintrc.js", kind: "eslint-legacy" },
  { path: ".eslintrc.cjs", kind: "eslint-legacy" },
  { path: ".eslintrc.json", kind: "eslint-legacy" },
  { path: ".eslintrc.yml", kind: "eslint-legacy" },
  { path: ".eslintrc.yaml", kind: "eslint-legacy" },
  { path: "biome.json", kind: "biome" },
  { path: "biome.jsonc", kind: "biome" },
  { path: "oxlintrc.json", kind: "oxlint" },
  { path: ".oxlintrc.json", kind: "oxlint" },
  { path: "tsconfig.json", kind: "tsconfig" },
  { path: "dependency-cruiser.cjs", kind: "dependency-cruiser" },
  { path: ".dependency-cruiser.js", kind: "dependency-cruiser" },
  { path: ".dependency-cruiser.cjs", kind: "dependency-cruiser" },
  { path: ".dependency-cruiser.mjs", kind: "dependency-cruiser" },
  { path: ".dependency-cruiser.json", kind: "dependency-cruiser-json" },
  { path: "knip.json", kind: "knip-json" },
  { path: "knip.jsonc", kind: "knip-json" },
  { path: "knip.config.ts", kind: "knip" },
  { path: "knip.config.js", kind: "knip" },
  { path: "knip.config.mjs", kind: "knip" },
  { path: "knip.config.cjs", kind: "knip" },
  { path: "check.sh", kind: "check-script" },
  { path: "vitest.config.ts", kind: "vitest" },
  { path: "vitest.config.mts", kind: "vitest" },
  { path: "vitest.config.js", kind: "vitest" },
  { path: "vitest.config.mjs", kind: "vitest" },
  { path: "jest.config.ts", kind: "jest" },
  { path: "jest.config.js", kind: "jest" },
  { path: "jest.config.cjs", kind: "jest" },
  { path: "jest.config.mjs", kind: "jest" },
  { path: "jest.config.json", kind: "jest" },
  { path: "sgconfig.yml", kind: "ast-grep" },
  { path: "sgconfig.yaml", kind: "ast-grep" },
];

/** Tool configs embedded in package.json under a top-level key. */
const PACKAGE_JSON_CONFIG_KEYS = [
  { key: "eslintConfig", kind: "eslint-legacy" },
  { key: "knip", kind: "knip-json" },
  { key: "jest", kind: "jest" },
] as const satisfies readonly { readonly key: string; readonly kind: ToolConfigKind }[];

type PackageJsonConfigKey = (typeof PACKAGE_JSON_CONFIG_KEYS)[number]["key"];

/** Tool packages whose installed semver major is reported in RepoFacts.toolMajors. */
const PROBED_TOOL_PACKAGES = [
  "eslint",
  "@eslint/js",
  "@biomejs/biome",
  "oxlint",
  "typescript",
  "dependency-cruiser",
  "knip",
  "vitest",
  "jest",
  "@ast-grep/cli",
] as const;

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

const CANONICAL_SKILLS_DIR = ".agents/skills";
const SKILL_DIRS = [CANONICAL_SKILLS_DIR, ...SKILL_MIRROR_TARGETS] as const;

/** Hybrid documents a Component may adopt instead of overwriting (compared against kanon's stubs by content hash). */
const HYBRID_DOCS = ["GLOSSARY.md", "GLOSSARY-MAP.md", "verification/bombadil/spec.ts"] as const;

/** Frontmatter line of the draft `SKILL.md` stubs kanon scaffolds for Hybrid skills before `/kanon-bootstrap` runs. */
const KANON_SKILL_STUB = /^description: Pending \/kanon-bootstrap generation\./m;

function realpathOrUndefined(absPath: string): string | undefined {
  try {
    return realpathSync(absPath);
  } catch {
    return undefined;
  }
}

/**
 * Lists every skill directory (an entry holding `SKILL.md`) in the canonical skills folder and each mirror folder.
 * Mirror entries resolving to the canonical skill of the same name (kanon's links), whole mirror folders aliasing the
 * canonical folder, and `*.kanon.bak` backups are skipped. Read-only.
 */
function detectExistingSkills(rootDir: string): DetectedSkill[] {
  const skills: DetectedSkill[] = [];
  const canonicalReal = realpathOrUndefined(resolve(rootDir, CANONICAL_SKILLS_DIR));
  for (const root of SKILL_DIRS) {
    const absRoot = resolve(rootDir, root);
    const rootReal = realpathOrUndefined(absRoot);
    if (rootReal === undefined || (root !== CANONICAL_SKILLS_DIR && rootReal === canonicalReal)) {
      continue;
    }
    let names: string[];
    try {
      names = readdirSync(absRoot).sort((a, b) => a.localeCompare(b));
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.startsWith(".") || name.endsWith(".kanon.bak")) continue;
      const skillFile = resolve(absRoot, name, "SKILL.md");
      if (!existsSync(skillFile) || !statSync(skillFile).isFile()) continue;
      if (root !== CANONICAL_SKILLS_DIR) {
        const entryReal = realpathOrUndefined(resolve(absRoot, name));
        const canonicalEntryReal = realpathOrUndefined(resolve(rootDir, CANONICAL_SKILLS_DIR, name));
        if (entryReal !== undefined && entryReal === canonicalEntryReal) continue;
      }
      const pendingStub = KANON_SKILL_STUB.test(readFileSync(skillFile, "utf8"));
      skills.push({ name, path: `${root}/${name}`, root, pendingStub });
    }
  }
  return skills;
}

function detectHybridDocs(rootDir: string): Record<string, FileHash> {
  const docs: Record<string, FileHash> = {};
  for (const rel of HYBRID_DOCS) {
    const abs = resolve(rootDir, rel);
    if (existsSync(abs) && statSync(abs).isFile()) {
      docs[rel] = hashDocContent(readFileSync(abs, "utf8"));
    }
  }
  return docs;
}

interface ReadPackageJsonResult {
  readonly packageJson: DetectedPackageJson;
  readonly embeddedConfigKeys: ReadonlySet<PackageJsonConfigKey>;
}

function readPackageJson(rootDir: string): ReadPackageJsonResult | undefined {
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
      packageJson: {
        name: parsed.data.name,
        dependencies: parsed.data.dependencies ?? {},
        devDependencies: parsed.data.devDependencies ?? {},
        scripts: parsed.data.scripts ?? {},
      },
      embeddedConfigKeys: new Set(PACKAGE_JSON_CONFIG_KEYS.map((c) => c.key).filter((key) => parsed.data[key] !== undefined)),
    };
  } catch {
    return undefined;
  }
}

/**
 * Extracts the semver major from an exact version or a simple range (`10.1.0`, `^9.25.0`, `~8`, `>=9 <10`, `v9`).
 * Returns undefined for tags, URLs, and workspace protocols (`latest`, `*`, `workspace:*`, `github:...`).
 */
export function parseSemverMajor(spec: string): number | undefined {
  const trimmed = spec.trim().replace(/^npm:(?:@?[^@]+)@/, "");
  const match = /^(?:[\^~]|>=?|=)?\s*v?(\d+)/.exec(trimmed);
  if (match?.[1] === undefined) {
    return undefined;
  }
  const major = Number.parseInt(match[1], 10);
  return Number.isNaN(major) ? undefined : major;
}

function readInstalledVersion(rootDir: string, packageName: string): string | undefined {
  const pkgPath = resolve(rootDir, "node_modules", packageName, "package.json");
  if (!existsSync(pkgPath)) {
    return undefined;
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    const parsed = versionOnlySchema.safeParse(raw);
    return parsed.success ? parsed.data.version : undefined;
  } catch {
    return undefined;
  }
}

function detectToolMajors(
  rootDir: string,
  packageJson: DetectedPackageJson | undefined,
): Record<string, number> {
  const majors: Record<string, number> = {};
  for (const name of PROBED_TOOL_PACKAGES) {
    const installed = readInstalledVersion(rootDir, name);
    const declared = packageJson?.devDependencies[name] ?? packageJson?.dependencies[name];
    const major =
      (installed !== undefined ? parseSemverMajor(installed) : undefined) ??
      (declared !== undefined ? parseSemverMajor(declared) : undefined);
    if (major !== undefined) {
      majors[name] = major;
    }
  }
  return majors;
}

function detectToolConfigs(
  rootDir: string,
  embeddedConfigKeys: ReadonlySet<PackageJsonConfigKey>,
  packageJson: DetectedPackageJson | undefined,
): DetectedToolConfig[] {
  const configs: DetectedToolConfig[] = [];
  for (const candidate of TOOL_CONFIG_FILES) {
    if (existsSync(resolve(rootDir, candidate.path))) {
      configs.push({ path: candidate.path, kind: candidate.kind, location: "file" });
    }
  }
  for (const { key, kind } of PACKAGE_JSON_CONFIG_KEYS) {
    if (embeddedConfigKeys.has(key)) {
      configs.push({ path: `package.json#${key}`, kind, location: "package-json-key" });
    }
  }
  const checkScript = packageJson?.scripts["check"];
  if (checkScript !== undefined && !scriptInvokesCheckGate(checkScript)) {
    configs.push({ path: "package.json#scripts.check", kind: "check-script", location: "package-json-key" });
  }
  return configs;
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

  const packageJsonRead = readPackageJson(absRoot);
  const packageJson = packageJsonRead?.packageJson;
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
    existingSkills: detectExistingSkills(absRoot),
    hybridDocs: detectHybridDocs(absRoot),
    toolConfigs: detectToolConfigs(absRoot, packageJsonRead?.embeddedConfigKeys ?? new Set(), packageJson),
    toolMajors: detectToolMajors(absRoot, packageJson),
  };
}
