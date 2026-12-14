import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli/index.js";
import { loadManifest, saveManifest } from "../../src/core/manifest.js";
import { hashContent } from "../../src/core/types.js";
import { createScriptedPrompts } from "../helpers/scripted-prompts.js";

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

describe("returning repo auto-detection, upgrades, conflicts, and adding components", () => {
  it("detects .kanon.json automatically, upgrades outdated lint rules, preserves repo overrides, handles conflicts, and adds new components", async () => {
    const repo = createLegacyRepo();

    // 1. Fresh setup via single `kanon` command
    const initCode = await runCli(["--cwd", repo, "--skip-install", "--no-agent"], {
      prompts: createScriptedPrompts(),
    });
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

    // 2. Returning `kanon` run auto-detects .kanon.json, defaults to "update", and upgrades .kanon/eslint.base.mjs cleanly
    let sawActionMenu = false;
    const upgradeCode = await runCli(["--cwd", repo, "--skip-install", "--no-agent"], {
      prompts: createScriptedPrompts({
        select: (msg, initial) => {
          if (msg === "What do you want to do?") {
            sawActionMenu = true;
            expect(initial).toBe("update");
          }
          return initial ?? "update";
        },
      }),
    });
    expect(sawActionMenu).toBe(true);
    expect(upgradeCode).toBe(0);

    const upgradedBase = readFileSync(join(repo, ".kanon/eslint.base.mjs"), "utf8");
    expect(upgradedBase).toContain("@typescript-eslint/consistent-type-assertions");
    expect(readFileSync(join(repo, "eslint.config.mjs"), "utf8")).toContain("REPO OVERRIDE");

    // 3. Conflict handling: local edit on managed file + outdated baseHash -> keep skips safely, backup-overwrite backs up and updates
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

    const keepCode = await runCli(["--cwd", repo, "--skip-install", "--no-agent"], {
      prompts: createScriptedPrompts({
        select: (msg, initial) => (msg.startsWith("Conflict on managed file") ? "keep" : (initial ?? "update")),
      }),
    });
    expect(keepCode).toBe(3);
    expect(readFileSync(join(repo, ".kanon/eslint.base.mjs"), "utf8")).toBe(localHack);

    const backupCode = await runCli(["--cwd", repo, "--skip-install", "--no-agent"], {
      prompts: createScriptedPrompts({
        select: (msg, initial) =>
          msg.startsWith("Conflict on managed file") ? "backup-overwrite" : (initial ?? "update"),
      }),
    });
    expect(backupCode).toBe(0);
    expect(existsSync(join(repo, ".kanon/eslint.base.mjs.kanon.bak"))).toBe(true);
    expect(readFileSync(join(repo, ".kanon/eslint.base.mjs"), "utf8")).toContain(
      "createKanonEslintConfig",
    );

    // 4. Adding a never-installed component (`codemods`) via the returning menu
    expect(existsSync(join(repo, "sgconfig.yml"))).toBe(false);
    const addCode = await runCli(["--cwd", repo, "--skip-install", "--no-agent"], {
      prompts: createScriptedPrompts({
        select: (msg, initial) => (msg === "What do you want to do?" ? "components" : (initial ?? "update")),
        multiselect: (msg, initial) =>
          msg.startsWith("Pick components") ? [...(initial ?? []), "codemods"] : (initial ?? []),
      }),
    });
    expect(addCode).toBe(0);
    expect(existsSync(join(repo, "sgconfig.yml"))).toBe(true);
    expect(readFileSync(join(repo, "eslint.config.mjs"), "utf8")).toContain("REPO OVERRIDE");
  });
});
