import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const upstreamSchema = z.object({
  sources: z.array(
    z.object({
      name: z.string(),
      repo: z.string(),
      basePath: z.string(),
      skills: z.array(z.string()),
    }),
  ),
});

async function main(): Promise<void> {
  const upstreamPath = resolve("src/templates/skills/UPSTREAM.json");
  const raw: unknown = JSON.parse(readFileSync(upstreamPath, "utf8"));
  const config = upstreamSchema.parse(raw);

  for (const source of config.sources) {
    console.log(`Checking upstream source: ${source.name} (${source.repo}/${source.basePath})`);
    for (const skill of source.skills) {
      const url = `https://raw.githubusercontent.com/${source.repo}/main/${source.basePath}/${skill}/SKILL.md`;
      const res = await fetch(url);
      if (!res.ok) {
        console.error(`  [FAIL] ${skill}: HTTP ${res.status}`);
        continue;
      }
      const text = await res.text();
      const lines = text.split("\n").length;
      const cursorRefs = (text.match(/\.cursor\/skills/g) ?? []).length;
      console.log(`  [OK] ${skill}: ${lines} lines (upstream .cursor/skills refs to tokenize: ${cursorRefs})`);
    }
  }
}

void main();
