import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli/index.js";
import type { SelectOption, WizardPrompts } from "../../src/cli/wizard.js";
import { loadManifest } from "../../src/core/manifest.js";
import { createScriptedPrompts } from "../helpers/scripted-prompts.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function createRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "kanon-mirror-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@kanon.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Kanon Test"], { cwd: dir, stdio: "ignore" });
  const all: Record<string, string> = {
    "package.json": `${JSON.stringify({ name: "mirror-app", version: "1.0.0" }, null, 2)}\n`,
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "src/index.ts": "export const x = 1;\n",
    ".gitignore": "node_modules\n",
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" });
  return dir;
}

/** Content + mtime snapshot of every non-.git entry (symlinks by target), to prove a run performed zero mutations. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const abs = join(current, entry.name);
      const rel = relative(dir, abs);
      if (entry.isSymbolicLink()) {
        out.set(rel, `link:${readlinkSync(abs)}:${lstatSync(abs).mtimeMs}`);
      } else if (entry.isDirectory()) {
        out.set(rel, "dir");
        walk(abs);
      } else if (entry.isFile()) {
        out.set(rel, `${statSync(abs).mtimeMs}:${readFileSync(abs, "utf8")}`);
      }
    }
  };
  walk(dir);
  return out;
}

function subtree(snap: ReadonlyMap<string, string>, prefix: string): [string, string][] {
  return [...snap.entries()].filter(([path]) => path === prefix || path.startsWith(`${prefix}/`));
}

interface Recorder {
  readonly prompts: WizardPrompts;
  readonly selects: string[];
  readonly notes: string[];
  readonly outros: string[];
}

type SelectAnswer = (message: string, initial: string | undefined, options: readonly SelectOption<string>[]) => string | undefined;

function recordingPrompts(mirrors: readonly string[], strategy: "symlink" | "copy", answer: SelectAnswer = () => undefined): Recorder {
  const selects: string[] = [];
  const notes: string[] = [];
  const outros: string[] = [];
  const base = createScriptedPrompts({
    select: (message, initial, options) => {
      const picked = answer(message, initial, options);
      if (picked !== undefined) return picked;
      if (message.startsWith("How should those folders stay in sync")) return strategy;
      return initial ?? "";
    },
    multiselect: (message, initial) => (message.startsWith("Skills install to") ? mirrors : initial ?? []),
  });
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

const ARGS = ["--skip-install", "--no-agent", "--skip-check"];
const MIRROR_PROMPT = "Skill mirror ";

function isGitIgnored(repo: string, path: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "-q", path], { cwd: repo, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("skill mirror conflicts end-to-end", () => {
  it("symlink strategy: dry run exits 3, Promote to canonical & link back keeps every file, re-run is a no-op", async () => {
    const userSkill = "---\nname: correct\n---\nmy own correct skill\n";
    const repo = createRepo({
      ".claude/skills/correct/SKILL.md": userSkill,
      ".claude/skills/correct/references/notes.md": "team notes\n",
      ".claude/skills/my-own/SKILL.md": "unrelated skill\n",
    });
    const before = snapshot(repo);

    // Dry run: the collision is reported, never prompted, nothing is written, exit code 3.
    const dry = recordingPrompts([".claude/skills"], "symlink");
    expect(await runCli(["--cwd", repo, "--dry-run", ...ARGS], { prompts: dry.prompts })).toBe(3);
    expect(dry.selects.some((m) => m.startsWith(MIRROR_PROMPT))).toBe(false);
    expect(dry.notes.join("\n")).toMatch(/CONFLICT.*\.claude\/skills\/correct .*existing directory/);
    expect(dry.notes.join("\n")).toContain("mirror conflict");
    expect(snapshot(repo)).toEqual(before);

    // Real run: promote is the default; kanon's differing SKILL.md is then a regular file conflict (backup & apply).
    const offered: string[][] = [];
    const run = recordingPrompts([".claude/skills"], "symlink", (message, _initial, options) => {
      if (message.startsWith(MIRROR_PROMPT)) offered.push(options.map((o) => o.value));
      if (message.startsWith("Conflict on managed file .agents/skills/correct/SKILL.md")) return "backup-overwrite";
      return undefined;
    });
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: run.prompts })).toBe(0);
    expect(run.selects.filter((m) => m.startsWith(MIRROR_PROMPT))).toEqual([
      expect.stringContaining(".claude/skills/correct is an existing directory"),
    ]);
    expect(offered).toEqual([["promote", "adopt", "replace"]]);

    // No data loss: the user's directory now lives in the canonical folder, and the mirror links back to it.
    expect(readFileSync(join(repo, ".agents/skills/correct/references/notes.md"), "utf8")).toBe("team notes\n");
    expect(readFileSync(join(repo, ".agents/skills/correct/SKILL.md.kanon.bak"), "utf8")).toBe(userSkill);
    expect(readFileSync(join(repo, ".agents/skills/correct/SKILL.md"), "utf8")).not.toBe(userSkill);
    expect(lstatSync(join(repo, ".claude/skills/correct")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(repo, ".claude/skills/correct"))).toBe("../../.agents/skills/correct");
    expect(readFileSync(join(repo, ".claude/skills/correct/references/notes.md"), "utf8")).toBe("team notes\n");
    expect(readlinkSync(join(repo, ".claude/skills/no-prose"))).toBe("../../.agents/skills/no-prose");
    // Unrelated skills in the mirror folder are untouched.
    expect(subtree(snapshot(repo), ".claude/skills/my-own")).toEqual(subtree(before, ".claude/skills/my-own"));
    expect(loadManifest(repo)?.mirrorConflicts).toEqual({ ".claude/skills/correct": { resolution: "promote" } });
    expect(run.outros.join("\n")).toContain("Promoted .claude/skills/correct -> .agents/skills/correct");

    // Re-run: zero prompts about mirrors and zero mutations.
    const afterRun = snapshot(repo);
    const again = recordingPrompts([".claude/skills"], "symlink");
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: again.prompts })).toBe(0);
    expect(again.selects.some((m) => m.startsWith(MIRROR_PROMPT))).toBe(false);
    expect(snapshot(repo)).toEqual(afterRun);

    const dryAgain = recordingPrompts([".claude/skills"], "symlink");
    expect(await runCli(["--cwd", repo, "--dry-run", ...ARGS], { prompts: dryAgain.prompts })).toBe(0);
  });

  it("copy strategy: Keep mirror local and Backup & replace (directory and foreign symlink), re-run is a no-op", async () => {
    const keptSkill = "---\nname: correct\n---\nlocal correct\n";
    const replacedSkill = "---\nname: no-prose\n---\nlocal no-prose\n";
    const repo = createRepo({
      ".cursor/skills/correct/SKILL.md": keptSkill,
      ".cursor/skills/no-prose/SKILL.md": replacedSkill,
      ".cursor/skills/my-own/SKILL.md": "unrelated skill\n",
      "shared/no-comments/SKILL.md": "shared elsewhere\n",
    });
    symlinkSync("../../shared/no-comments", join(repo, ".cursor/skills/no-comments"));
    const before = snapshot(repo);

    const dry = recordingPrompts([".cursor/skills"], "copy");
    expect(await runCli(["--cwd", repo, "--dry-run", ...ARGS], { prompts: dry.prompts })).toBe(3);
    const dryNotes = dry.notes.join("\n");
    expect(dryNotes).toContain("3 mirror conflict");
    expect(dryNotes).toMatch(/CONFLICT.*\.cursor\/skills\/no-comments .*symlink to \.\.\/\.\.\/shared\/no-comments/);
    expect(snapshot(repo)).toEqual(before);

    const choices: Readonly<Record<string, string>> = {
      ".cursor/skills/correct": "adopt",
      ".cursor/skills/no-prose": "replace",
      ".cursor/skills/no-comments": "replace",
    };
    const run = recordingPrompts([".cursor/skills"], "copy", (message) => {
      if (!message.startsWith(MIRROR_PROMPT)) return undefined;
      const path = Object.keys(choices).find((p) => message.startsWith(`${MIRROR_PROMPT}${p} `));
      return path !== undefined ? choices[path] : undefined;
    });
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: run.prompts })).toBe(0);
    expect(run.selects.filter((m) => m.startsWith(MIRROR_PROMPT))).toHaveLength(3);

    const after = snapshot(repo);
    // Keep mirror local: byte-for-byte (and mtime) untouched.
    expect(subtree(after, ".cursor/skills/correct")).toEqual(subtree(before, ".cursor/skills/correct"));
    expect(subtree(after, ".cursor/skills/my-own")).toEqual(subtree(before, ".cursor/skills/my-own"));
    // Backup & replace: moved (not copied) to <name>.kanon.bak, then kanon's copy installed.
    expect(readFileSync(join(repo, ".cursor/skills/no-prose.kanon.bak/SKILL.md"), "utf8")).toBe(replacedSkill);
    expect(lstatSync(join(repo, ".cursor/skills/no-prose")).isDirectory()).toBe(true);
    expect(readFileSync(join(repo, ".cursor/skills/no-prose/SKILL.md"), "utf8")).toBe(
      readFileSync(join(repo, ".agents/skills/no-prose/SKILL.md"), "utf8"),
    );
    expect(readlinkSync(join(repo, ".cursor/skills/no-comments.kanon.bak"))).toBe("../../shared/no-comments");
    expect(readFileSync(join(repo, "shared/no-comments/SKILL.md"), "utf8")).toBe("shared elsewhere\n");
    expect(lstatSync(join(repo, ".cursor/skills/no-comments")).isDirectory()).toBe(true);
    expect(lstatSync(join(repo, ".cursor/skills/kanon-bootstrap")).isDirectory()).toBe(true);
    // Backups stay visible to git, and the outro asks for a review.
    for (const backup of [".cursor/skills/no-prose.kanon.bak/SKILL.md", ".cursor/skills/no-comments.kanon.bak"]) {
      expect(isGitIgnored(repo, backup)).toBe(false);
    }
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).not.toContain("kanon.bak");
    const outro = run.outros.join("\n");
    expect(outro).toContain(".cursor/skills/no-prose.kanon.bak");
    expect(outro).toContain(".cursor/skills/no-comments.kanon.bak");
    expect(outro).toMatch(/Review and remove/);

    expect(loadManifest(repo)?.mirrorConflicts).toEqual({
      ".cursor/skills/correct": { resolution: "adopt" },
      ".cursor/skills/no-comments": { resolution: "replace", backup: ".cursor/skills/no-comments.kanon.bak" },
      ".cursor/skills/no-prose": { resolution: "replace", backup: ".cursor/skills/no-prose.kanon.bak" },
    });

    // Re-run: the kept-local directory is not re-prompted, copies are not rewritten, nothing changes.
    const again = recordingPrompts([".cursor/skills"], "copy");
    expect(await runCli(["--cwd", repo, ...ARGS], { prompts: again.prompts })).toBe(0);
    expect(again.selects.some((m) => m.startsWith(MIRROR_PROMPT))).toBe(false);
    expect(snapshot(repo)).toEqual(after);
    expect(existsSync(join(repo, ".cursor/skills/no-prose.kanon.bak.kanon.bak"))).toBe(false);

    const dryAgain = recordingPrompts([".cursor/skills"], "copy");
    expect(await runCli(["--cwd", repo, "--dry-run", ...ARGS], { prompts: dryAgain.prompts })).toBe(0);
  });
});
