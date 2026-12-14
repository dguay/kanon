import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli/index.js";
import { loadManifest, saveManifest } from "../../src/core/manifest.js";
import { hashContent } from "../../src/core/types.js";

const tempDirs: string[] = [];

function createLegacyRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "kanon-upgrade-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "legacy-service", version: "1.0.0", scripts: { test: "vitest run" } }, null, 2),
  );
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("upgrading old repos and adding new components", () => {
  it("auto-upgrades outdated managed lint rules, preserves repo overrides, skips up-to-date items, and adds new components", async () => {
    const repo = createLegacyRepo();

    // Initialize default subset non-interactively
    const initCode = await runCli(["wizard", "--cwd", repo, "--yes", "--skip-install", "--no-agent"]);
    expect(initCode).toBe(0);

    // Add repo-specific override to scaffold-once eslint.config.mjs
    const customOverride = "\n// REPO OVERRIDE: keep custom rule\n";
    writeFileSync(
      join(repo, "eslint.config.mjs"),
      readFileSync(join(repo, "eslint.config.mjs"), "utf8") + customOverride,
    );

    // Simulate an older version of managed .kanon/eslint.base.mjs tracked in manifest
    const oldBaseContent = "// old kanon v0.0.1 eslint base\nexport function createKanonEslintConfig() { return []; }\n";
    writeFileSync(join(repo, ".kanon/eslint.base.mjs"), oldBaseContent);

    const manifest = loadManifest(repo)!;
    const lintRec = manifest.components["lint-rules"]!;
    saveManifest(repo, {
      ...manifest,
      kanonVersion: "0.0.1",
      components: {
        ...manifest.components,
        "lint-rules": {
          ...lintRec,
          version: "0.0.1",
          files: {
            ...lintRec.files,
            ".kanon/eslint.base.mjs": {
              ownership: "managed",
              baseHash: hashContent(oldBaseContent),
            },
          },
        },
      },
    });

    // Plan must report changes pending (exit 2)
    expect(await runCli(["plan", "--cwd", repo])).toBe(2);

    // Upgrade must cleanly replace .kanon/eslint.base.mjs while preserving eslint.config.mjs overrides
    const upgradeCode = await runCli(["upgrade", "--cwd", repo, "--yes", "--skip-install", "--no-agent"]);
    expect(upgradeCode).toBe(0);

    const upgradedBase = readFileSync(join(repo, ".kanon/eslint.base.mjs"), "utf8");
    expect(upgradedBase).toContain("@typescript-eslint/consistent-type-assertions");
    expect(readFileSync(join(repo, "eslint.config.mjs"), "utf8")).toContain("REPO OVERRIDE");

    // Simulate a conflict: local edit on managed file + outdated baseHash -> non-interactive upgrade fails safe (exit 3)
    const localHack = "// local human hack inside managed file\n";
    writeFileSync(join(repo, ".kanon/eslint.base.mjs"), localHack);
    const afterUpgradeManifest = loadManifest(repo)!;
    saveManifest(repo, {
      ...afterUpgradeManifest,
      components: {
        ...afterUpgradeManifest.components,
        "lint-rules": {
          ...afterUpgradeManifest.components["lint-rules"]!,
          files: {
            ...afterUpgradeManifest.components["lint-rules"]!.files,
            ".kanon/eslint.base.mjs": {
              ownership: "managed",
              baseHash: hashContent(oldBaseContent),
            },
          },
        },
      },
    });

    const conflictCode = await runCli(["upgrade", "--cwd", repo, "--yes", "--skip-install", "--no-agent"]);
    expect(conflictCode).toBe(3);
    expect(readFileSync(join(repo, ".kanon/eslint.base.mjs"), "utf8")).toBe(localHack);

    // Force overwrite resolves conflict cleanly
    expect(await runCli(["upgrade", "--cwd", repo, "--yes", "--force", "--skip-install", "--no-agent"])).toBe(0);
    expect(readFileSync(join(repo, ".kanon/eslint.base.mjs"), "utf8")).toContain(
      "createKanonEslintConfig",
    );

    // Adding a never-installed component (codemods) works without disturbing existing components
    expect(existsSync(join(repo, "sgconfig.yml"))).toBe(false);
    expect(await runCli(["add", "codemods", "--cwd", repo, "--yes", "--skip-install", "--no-agent"])).toBe(0);
    expect(existsSync(join(repo, "sgconfig.yml"))).toBe(true);
    expect(readFileSync(join(repo, "eslint.config.mjs"), "utf8")).toContain("REPO OVERRIDE");
  });
});
