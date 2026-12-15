import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { WizardPrompts } from "../../src/cli/wizard.js";
import { runCli } from "../../src/cli/index.js";
import { loadManifest } from "../../src/core/manifest.js";
import { createScriptedPrompts } from "../helpers/scripted-prompts.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function createRepo(files: Readonly<Record<string, string>>, pkg: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "kanon-brownfield-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@kanon.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Kanon Test"], { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/index.ts"), "export const x = 1;\n");
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "brownfield-app", version: "1.0.0", ...pkg }, null, 2)}\n`);
  for (const [rel, content] of Object.entries(files)) {
    writeFileSync(join(dir, rel), content);
  }
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" });
  return dir;
}

/** Content + mtime snapshot of every non-.git file, to prove a run performed zero mutations. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const abs = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        out.set(relative(dir, abs), `${statSync(abs).mtimeMs}:${readFileSync(abs, "utf8")}`);
      }
    }
  };
  walk(dir);
  return out;
}

interface Recorder {
  readonly prompts: WizardPrompts;
  readonly selects: string[];
  readonly notes: string[];
  readonly outros: string[];
}

function recordingPrompts(answers: Parameters<typeof createScriptedPrompts>[0] = {}): Recorder {
  const base = createScriptedPrompts(answers);
  const selects: string[] = [];
  const notes: string[] = [];
  const outros: string[] = [];
  return {
    selects,
    notes,
    outros,
    prompts: {
      ...base,
      select: (opts) => {
        selects.push(opts.message);
        return base.select(opts);
      },
      note: (message, title) => {
        notes.push(`${title ?? ""}\n${message}`);
      },
      outro: (message) => {
        outros.push(message);
      },
    },
  };
}

const LINTER_PROMPT = "lint-rules: found existing";
const ARGS = ["--skip-install", "--no-agent", "--skip-check"];

describe("brownfield linter adoption end-to-end", () => {
  it("adopts Biome by default, writes no ESLint presets or scripts, and re-runs with zero mutations or prompts", async () => {
    const biomeConfig = '{ "linter": { "enabled": true } }\n';
    const repo = createRepo(
      { "biome.json": biomeConfig },
      { devDependencies: { "@biomejs/biome": "^1.9.4" }, scripts: { check: "biome check ." } },
    );

    // Dry run surfaces ADOPT explicitly and writes nothing.
    const dry = recordingPrompts();
    expect(await runCli(["--cwd", repo, "--dry-run", ...ARGS], { prompts: dry.prompts })).toBe(0);
    expect(dry.selects.some((m) => m.startsWith(LINTER_PROMPT) && m.includes("biome.json"))).toBe(true);
    expect(dry.notes.join("\n")).toMatch(/ADOPT\s+biome\.json/);
    expect(existsSync(join(repo, ".kanon.json"))).toBe(false);

    const first = recordingPrompts();
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: first.prompts })).toBe(0);

    expect(readFileSync(join(repo, "biome.json"), "utf8")).toBe(biomeConfig);
    expect(existsSync(join(repo, ".kanon/eslint.base.mjs"))).toBe(false);
    expect(existsSync(join(repo, ".kanon/eslint.react.mjs"))).toBe(false);
    expect(existsSync(join(repo, "eslint.config.mjs"))).toBe(false);
    const pkgAfter: unknown = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    expect(pkgAfter).toMatchObject({ scripts: { check: "biome check ." } });
    expect(pkgAfter).not.toHaveProperty(["scripts", "lint"]);
    expect(JSON.stringify(pkgAfter)).not.toContain("eslint");
    expect(pkgAfter).toMatchObject({ devDependencies: { "@biomejs/biome": "^1.9.4" } });
    const manifest = loadManifest(repo);
    expect(manifest?.schemaVersion).toBe(1);
    expect(manifest?.components["lint-rules"]?.brownfield).toEqual({
      resolution: "adopt",
      tool: "biome",
      paths: ["biome.json"],
    });

    // Re-run: no brownfield re-prompt and zero file mutations.
    const before = snapshot(repo);
    const second = recordingPrompts();
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: second.prompts })).toBe(0);
    expect(second.selects.some((m) => m.startsWith(LINTER_PROMPT))).toBe(false);
    expect(snapshot(repo)).toEqual(before);

    // Explicitly reconfiguring components re-offers the choice, defaulting to the recorded adoption, still zero writes.
    const reconfigure = recordingPrompts({
      select: (msg, initial) => (msg === "What do you want to do?" ? "components" : initial ?? ""),
    });
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: reconfigure.prompts })).toBe(0);
    expect(reconfigure.selects.some((m) => m.startsWith(LINTER_PROMPT))).toBe(true);
    expect(snapshot(repo)).toEqual(before);
  });

  it("Backup & replace moves alternate ESLint configs to unignored *.kanon.bak files and reminds the user", async () => {
    const legacy = '{ "extends": "eslint:recommended" }\n';
    const flatJs = "export default [];\n";
    const repo = createRepo(
      { ".eslintrc.json": legacy, "eslint.config.js": flatJs, ".gitignore": "node_modules\n" },
      { devDependencies: { eslint: "^10.1.0" } },
    );

    const dry = recordingPrompts({
      select: (msg, initial) => (msg.startsWith(LINTER_PROMPT) ? "replace" : initial ?? ""),
    });
    expect(await runCli(["--cwd", repo, "--dry-run", ...ARGS], { prompts: dry.prompts })).toBe(0);
    expect(dry.notes.join("\n")).toContain("REPLACE");
    expect(dry.notes.join("\n")).toContain(".eslintrc.json -> .eslintrc.json.kanon.bak");
    expect(existsSync(join(repo, ".eslintrc.json"))).toBe(true);

    const run = recordingPrompts({
      select: (msg, initial) => (msg.startsWith(LINTER_PROMPT) ? "replace" : initial ?? ""),
    });
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: run.prompts })).toBe(0);

    // Moved, not copied: originals are gone and backups hold the exact old content.
    expect(existsSync(join(repo, ".eslintrc.json"))).toBe(false);
    expect(existsSync(join(repo, "eslint.config.js"))).toBe(false);
    expect(readFileSync(join(repo, ".eslintrc.json.kanon.bak"), "utf8")).toBe(legacy);
    expect(readFileSync(join(repo, "eslint.config.js.kanon.bak"), "utf8")).toBe(flatJs);
    expect(readFileSync(join(repo, "eslint.config.mjs"), "utf8")).toContain("createKanonEslintConfig");
    expect(existsSync(join(repo, ".kanon/eslint.base.mjs"))).toBe(true);

    // Backups stay visible to git (never ignored) so they are reviewed and removed deliberately.
    for (const backup of [".eslintrc.json.kanon.bak", "eslint.config.js.kanon.bak"]) {
      expect(() =>
        execFileSync("git", ["check-ignore", "-q", backup], { cwd: repo, stdio: "ignore" }),
      ).toThrow();
    }
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).not.toContain("kanon.bak");

    const outro = run.outros.join("\n");
    expect(outro).toContain(".eslintrc.json.kanon.bak");
    expect(outro).toContain("eslint.config.js.kanon.bak");
    expect(outro).toMatch(/Review and remove/);

    expect(loadManifest(repo)?.components["lint-rules"]?.brownfield).toEqual({
      resolution: "replace",
      tool: "eslint-flat+eslint-legacy",
      paths: ["eslint.config.js", ".eslintrc.json"],
      backups: ["eslint.config.js.kanon.bak", ".eslintrc.json.kanon.bak"],
    });

    // Re-run: the kanon wrapper is not mistaken for a foreign config; nothing is moved or re-prompted.
    const before = snapshot(repo);
    const again = recordingPrompts();
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: again.prompts })).toBe(0);
    expect(again.selects.some((m) => m.startsWith(LINTER_PROMPT))).toBe(false);
    expect(snapshot(repo)).toEqual(before);
  });

  it("warns on an older ESLint major and requires an explicit upgrade or falls back to Adopt as-is", async () => {
    const flat = "export default [];\n";
    const pkg = { devDependencies: { eslint: "^9.25.0", "@eslint/js": "^9.25.0" }, scripts: { lint: "eslint src" } };

    // Merge chosen, guard left at its safe default -> Adopt as-is.
    const fallbackRepo = createRepo({ "eslint.config.mjs": flat }, pkg);
    const fallback = recordingPrompts({
      select: (msg, initial) => (msg.startsWith(LINTER_PROMPT) ? "merge" : initial ?? ""),
    });
    expect(await runCli(["--cwd", fallbackRepo, ...ARGS], { prompts: fallback.prompts })).toBe(0);
    expect(fallback.notes.some((n) => n.includes("Major version mismatch") && n.includes("eslint v9"))).toBe(true);
    expect(fallback.selects.some((m) => m.startsWith("Upgrade eslint from v9 to v10"))).toBe(true);
    expect(existsSync(join(fallbackRepo, ".kanon/eslint.base.mjs"))).toBe(false);
    expect(readFileSync(join(fallbackRepo, "eslint.config.mjs"), "utf8")).toBe(flat);
    expect(JSON.parse(readFileSync(join(fallbackRepo, "package.json"), "utf8"))).toMatchObject({
      scripts: { lint: "eslint src" },
    });
    expect(loadManifest(fallbackRepo)?.components["lint-rules"]?.brownfield?.resolution).toBe("adopt");

    // Merge chosen with explicit upgrade -> presets written, eslint@10 queued despite already being declared.
    const upgradeRepo = createRepo({ "eslint.config.mjs": flat }, pkg);
    const upgrade = recordingPrompts({
      select: (msg, initial) => {
        if (msg.startsWith(LINTER_PROMPT)) return "merge";
        if (msg.startsWith("Upgrade eslint from v9")) return "upgrade";
        return initial ?? "";
      },
    });
    expect(await runCli(["--cwd", upgradeRepo, "--dry-run", ...ARGS], { prompts: upgrade.prompts })).toBe(0);
    expect(upgrade.notes.join("\n")).toMatch(/DEVDEP\s+eslint@\^10/);

    const upgradeApply = recordingPrompts({
      select: (msg, initial) => {
        if (msg.startsWith(LINTER_PROMPT)) return "merge";
        if (msg.startsWith("Upgrade eslint from v9")) return "upgrade";
        return initial ?? "";
      },
    });
    expect(await runCli(["--cwd", upgradeRepo, ...ARGS], { prompts: upgradeApply.prompts })).toBe(0);
    expect(existsSync(join(upgradeRepo, ".kanon/eslint.base.mjs"))).toBe(true);
    expect(readFileSync(join(upgradeRepo, "eslint.config.mjs"), "utf8")).toBe(flat);
    expect(loadManifest(upgradeRepo)?.components["lint-rules"]?.brownfield).toEqual({
      resolution: "merge",
      tool: "eslint-flat",
      paths: ["eslint.config.mjs"],
      upgradeMajor: true,
    });
  });
});
