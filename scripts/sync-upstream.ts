import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";

const skillEntrySchema = z.object({
  name: z.string().min(1),
  target: z.string().min(1),
});

const sourceSchema = z.object({
  name: z.string().min(1),
  repo: z.string().min(1),
  branch: z.string().min(1),
  pinnedCommit: z.string().min(7),
  basePath: z.string().min(1),
  skills: z.array(skillEntrySchema),
});

const upstreamSchema = z.object({
  sources: z.array(sourceSchema),
  lastSyncedAt: z.string().optional(),
});

const commitResponseSchema = z.object({
  sha: z.string().min(7),
});

const gitTreeEntrySchema = z.object({
  path: z.string().min(1),
  mode: z.string().min(1),
  type: z.string().min(1),
});

const gitTreeResponseSchema = z.object({
  tree: z.array(gitTreeEntrySchema),
});

const npmLatestSchema = z.object({
  version: z.string().min(1),
});

const versionsMapSchema = z.record(z.string().min(1), z.string().min(1));

const SKIPPED_COMPANION_PATTERN = /(^|\/)(test|agents)\//;

function transformUpstreamSkill(raw: string, repo: string, sha: string, upstreamPath: string): string {
  const tokenized = raw
    .replace(/\r\n/g, "\n")
    .replace(/\.cursor\/skills/g, "{{skillsDir}}")
    .replace(/ ?\u2014 ?/g, " - ")
    .replace(/\u00b7/g, ", ");

  const syncComment = `<!-- Synced from ${repo}@${sha.slice(0, 12)} (${upstreamPath}). Review diff before committing. -->`;

  const frontmatterMatch = /^(---\n[\s\S]*?\n---\n)/.exec(tokenized);
  if (frontmatterMatch?.[1] !== undefined) {
    const header = frontmatterMatch[1];
    const body = tokenized.slice(header.length).replace(/^\n+/, "");
    return `${header}\n${syncComment}\n\n${body.trimEnd()}\n`;
  }
  return `${syncComment}\n\n${tokenized.trimEnd()}\n`;
}

function transformCompanionMarkdown(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(/\.cursor\/skills/g, "{{skillsDir}}");
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "kanon-sync-upstream",
  };
  const token = process.env["GITHUB_TOKEN"] ?? process.env["GH_TOKEN"];
  if (token !== undefined && token.length > 0) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

async function fetchHeadSha(repo: string, branch: string): Promise<string> {
  const res = await fetch(`https://api.github.com/repos/${repo}/commits/${branch}`, {
    headers: githubHeaders(),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch HEAD for ${repo}@${branch}: HTTP ${res.status}`);
  }
  const json: unknown = await res.json();
  return commitResponseSchema.parse(json).sha;
}

async function fetchRepoTree(
  repo: string,
  sha: string,
): Promise<readonly z.infer<typeof gitTreeEntrySchema>[]> {
  const res = await fetch(`https://api.github.com/repos/${repo}/git/trees/${sha}?recursive=1`, {
    headers: githubHeaders(),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch git tree for ${repo}@${sha}: HTTP ${res.status}`);
  }
  const json: unknown = await res.json();
  return gitTreeResponseSchema.parse(json).tree;
}

async function fetchNpmLatest(pkgName: string): Promise<string | undefined> {
  const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(pkgName)}/latest`, {
    headers: { Accept: "application/json", "User-Agent": "kanon-sync-upstream" },
  });
  if (!res.ok) {
    return undefined;
  }
  const json: unknown = await res.json();
  const parsed = npmLatestSchema.safeParse(json);
  return parsed.success ? parsed.data.version : undefined;
}

function majorOf(range: string): number | undefined {
  const match = /(\d+)\./.exec(range);
  return match?.[1] !== undefined ? Number.parseInt(match[1], 10) : undefined;
}

async function syncSkills(writeMode: boolean): Promise<number> {
  const skillsRoot = resolve("src/templates/skills");
  const upstreamPath = resolve(skillsRoot, "UPSTREAM.json");
  const raw: unknown = JSON.parse(readFileSync(upstreamPath, "utf8"));
  const config = upstreamSchema.parse(raw);

  const updatedSources: z.infer<typeof sourceSchema>[] = [];
  let updatesAvailable = 0;

  console.log("=== Upstream skill sources ===");
  for (const source of config.sources) {
    const headSha = await fetchHeadSha(source.repo, source.branch);
    const tree = await fetchRepoTree(source.repo, headSha);
    const changed = headSha !== source.pinnedCommit;
    if (changed) {
      updatesAvailable += 1;
    }

    console.log(
      `[${source.name}] ${source.repo}@${source.branch}: pinned=${source.pinnedCommit.slice(0, 7)} latest=${headSha.slice(0, 7)} (${changed ? "UPDATE AVAILABLE" : "IN SYNC"})`,
    );

    for (const skill of source.skills) {
      const upstreamPrefix = `${source.basePath}/${skill.name}/`;
      const targetDirRel = dirname(skill.target);
      const targetDirAbs = resolve(skillsRoot, targetDirRel);
      const skillEntries = tree.filter(
        (entry) =>
          entry.type === "blob" &&
          entry.path.startsWith(upstreamPrefix) &&
          !SKIPPED_COMPANION_PATTERN.test(entry.path.slice(upstreamPrefix.length)),
      );

      if (skillEntries.length === 0) {
        console.error(`  [FAIL] ${skill.name}: no files found under ${upstreamPrefix}`);
        continue;
      }

      if (!writeMode) {
        const skillMdUrl = `https://raw.githubusercontent.com/${source.repo}/${headSha}/${upstreamPrefix}SKILL.md`;
        const res = await fetch(skillMdUrl);
        if (!res.ok) {
          console.error(`  [FAIL] ${skill.name}: HTTP ${res.status}`);
          continue;
        }
        const upstreamText = await res.text();
        const cursorRefs = (upstreamText.match(/\.cursor\/skills/g) ?? []).length;
        const companionCount = skillEntries.length - 1;
        console.log(
          `  [CHECK]  ${skill.name} -> ${targetDirRel}/ (${upstreamText.split("\n").length} lines, ${companionCount} companion file(s), ${cursorRefs} .cursor/skills ref(s))`,
        );
        continue;
      }

      const fetched = await Promise.all(
        skillEntries.map(async (entry) => {
          const relInsideSkill = entry.path.slice(upstreamPrefix.length);
          const rawUrl = `https://raw.githubusercontent.com/${source.repo}/${headSha}/${entry.path}`;
          const res = await fetch(rawUrl);
          if (!res.ok) {
            throw new Error(`Failed to fetch ${entry.path}: HTTP ${res.status}`);
          }
          const content = await res.text();
          return { entry, relInsideSkill, content };
        }),
      );

      if (existsSync(targetDirAbs)) {
        rmSync(targetDirAbs, { recursive: true, force: true });
      }

      let cursorRefs = 0;
      for (const { entry, relInsideSkill, content } of fetched) {
        const destAbs = resolve(targetDirAbs, relInsideSkill);
        mkdirSync(dirname(destAbs), { recursive: true });
        if (relInsideSkill === "SKILL.md") {
          cursorRefs += (content.match(/\.cursor\/skills/g) ?? []).length;
          const transformed = transformUpstreamSkill(content, source.repo, headSha, entry.path);
          writeFileSync(destAbs, transformed, "utf8");
        } else if (relInsideSkill.endsWith(".md")) {
          cursorRefs += (content.match(/\.cursor\/skills/g) ?? []).length;
          writeFileSync(destAbs, transformCompanionMarkdown(content), "utf8");
        } else {
          writeFileSync(destAbs, content, "utf8");
          if (entry.mode === "100755") {
            chmodSync(destAbs, 0o755);
          }
        }
      }

      const companionCount = fetched.length - 1;
      console.log(
        `  [SYNCED] ${skill.name} -> src/templates/skills/${targetDirRel}/ (${fetched.length} file(s), ${companionCount} companion, tokenized ${cursorRefs} .cursor/skills ref(s))`,
      );
    }

    updatedSources.push({
      ...source,
      pinnedCommit: writeMode ? headSha : source.pinnedCommit,
    });
  }

  if (writeMode) {
    writeFileSync(
      upstreamPath,
      `${JSON.stringify({ sources: updatedSources, lastSyncedAt: new Date().toISOString() }, null, 2)}\n`,
      "utf8",
    );
  }

  return updatesAvailable;
}

async function syncPresetVersions(writeMode: boolean): Promise<number> {
  const versionsPath = resolve("src/templates/presets/versions.json");
  const raw: unknown = JSON.parse(readFileSync(versionsPath, "utf8"));
  const current = versionsMapSchema.parse(raw);

  const next: Record<string, string> = { ...current };
  let outdatedCount = 0;

  console.log("\n=== Curated npm preset versions (src/templates/presets/versions.json) ===");
  const entries = Object.entries(current).sort(([a], [b]) => a.localeCompare(b));
  const results = await Promise.all(
    entries.map(async ([name, pinned]) => ({
      name,
      pinned,
      latest: pinned === "latest" ? "latest" : await fetchNpmLatest(name),
    })),
  );

  for (const { name, pinned, latest } of results) {
    if (pinned === "latest") {
      console.log(`  [PIN]    ${name}: latest (rolling)`);
      continue;
    }
    if (latest === undefined) {
      console.log(`  [WARN]   ${name}: ${pinned} (npm lookup failed)`);
      continue;
    }
    const desired = `^${latest}`;
    if (pinned === desired) {
      console.log(`  [OK]     ${name}: ${pinned}`);
      continue;
    }
    outdatedCount += 1;
    const pinnedMajor = majorOf(pinned);
    const latestMajor = majorOf(latest);
    const bumpKind =
      pinnedMajor !== undefined && latestMajor !== undefined && latestMajor > pinnedMajor
        ? "MAJOR"
        : "MINOR/PATCH";

    if (writeMode) {
      next[name] = desired;
      console.log(`  [BUMP]   ${name}: ${pinned} -> ${desired} (${bumpKind})`);
    } else {
      console.log(`  [UPDATE] ${name}: ${pinned} -> ${desired} (${bumpKind})`);
    }
  }

  if (writeMode && outdatedCount > 0) {
    const sorted = Object.fromEntries(
      Object.entries(next).sort(([a], [b]) => a.localeCompare(b)),
    );
    writeFileSync(versionsPath, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
  }

  return outdatedCount;
}

async function main(): Promise<void> {
  const writeMode = process.argv.includes("--write");
  const skillsOnly = process.argv.includes("--skills-only");
  const versionsOnly = process.argv.includes("--versions-only");
  const runSkills = !versionsOnly;
  const runVersions = !skillsOnly;

  const skillUpdates = runSkills ? await syncSkills(writeMode) : 0;
  const versionUpdates = runVersions ? await syncPresetVersions(writeMode) : 0;

  if (writeMode) {
    console.log(
      "\nSync complete. Review with `git diff src/templates/`, run `./check.sh`, and commit.",
    );
  } else if (skillUpdates > 0 || versionUpdates > 0) {
    console.log(
      `\nFound ${skillUpdates} upstream skill update(s) and ${versionUpdates} npm preset update(s). Run \`pnpm run sync-upstream -- --write\` to update and audit.`,
    );
  } else {
    console.log("\nAll upstream skills and npm preset versions are up to date.");
  }
}

void main();
