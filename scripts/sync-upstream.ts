import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

function transformUpstreamSkill(raw: string, repo: string, sha: string, upstreamPath: string): string {
  const tokenized = raw
    .replace(/\r\n/g, "\n")
    .replace(/\.cursor\/skills/g, "{{skillsDir}}")
    .replace(/\u2014/g, " - ")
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

async function fetchHeadSha(repo: string, branch: string): Promise<string> {
  const res = await fetch(`https://api.github.com/repos/${repo}/commits/${branch}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "kanon-sync-upstream" },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch HEAD for ${repo}@${branch}: HTTP ${res.status}`);
  }
  const json: unknown = await res.json();
  return commitResponseSchema.parse(json).sha;
}

async function main(): Promise<void> {
  const writeMode = process.argv.includes("--write");
  const skillsRoot = resolve("src/templates/skills");
  const upstreamPath = resolve(skillsRoot, "UPSTREAM.json");
  const raw: unknown = JSON.parse(readFileSync(upstreamPath, "utf8"));
  const config = upstreamSchema.parse(raw);

  const updatedSources: z.infer<typeof sourceSchema>[] = [];
  let updatesAvailable = 0;

  for (const source of config.sources) {
    const headSha = await fetchHeadSha(source.repo, source.branch);
    const changed = headSha !== source.pinnedCommit;
    if (changed) {
      updatesAvailable += 1;
    }

    console.log(
      `[${source.name}] ${source.repo}@${source.branch}: pinned=${source.pinnedCommit.slice(0, 7)} latest=${headSha.slice(0, 7)} (${changed ? "UPDATE AVAILABLE" : "IN SYNC"})`,
    );

    for (const skill of source.skills) {
      const relUpstream = `${source.basePath}/${skill.name}/SKILL.md`;
      const rawUrl = `https://raw.githubusercontent.com/${source.repo}/${headSha}/${relUpstream}`;
      const res = await fetch(rawUrl);
      if (!res.ok) {
        console.error(`  [FAIL] ${skill.name}: HTTP ${res.status} (${rawUrl})`);
        continue;
      }
      const upstreamText = await res.text();
      const cursorRefs = (upstreamText.match(/\.cursor\/skills/g) ?? []).length;

      if (writeMode) {
        const transformed = transformUpstreamSkill(upstreamText, source.repo, headSha, relUpstream);
        const destAbs = resolve(skillsRoot, skill.target);
        mkdirSync(dirname(destAbs), { recursive: true });
        writeFileSync(destAbs, transformed, "utf8");
        console.log(
          `  [SYNCED] ${skill.name} -> src/templates/skills/${skill.target} (tokenized ${cursorRefs} .cursor/skills ref(s))`,
        );
      } else {
        console.log(
          `  [CHECK]  ${skill.name} -> ${skill.target} (${upstreamText.split("\n").length} lines, ${cursorRefs} .cursor/skills ref(s))`,
        );
      }
    }

    updatedSources.push({
      ...source,
      pinnedCommit: writeMode ? headSha : source.pinnedCommit,
    });
  }

  if (writeMode) {
    const nextConfig = {
      sources: updatedSources,
      lastSyncedAt: new Date().toISOString(),
    };
    writeFileSync(upstreamPath, `${JSON.stringify(nextConfig, null, 2)}\n`, "utf8");
    console.log(
      "\nUpdated templates and UPSTREAM.json. Review with `git diff src/templates/skills/`, run `./check.sh`, and commit.",
    );
  } else {
    console.log(
      updatesAvailable > 0
        ? `\n${updatesAvailable} upstream source(s) have newer commits. Run \`pnpm run sync-upstream -- --write\` to pull and audit.`
        : "\nAll pinned upstream commits match upstream HEAD. Pass `-- --write` to force re-sync.",
    );
  }
}

void main();
