import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function resolveTemplatesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../templates"),
    resolve(here, "templates"),
    resolve(here, "../../src/templates"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Could not locate kanon templates directory (searched: ${candidates.join(", ")})`);
}

export function renderTemplate(
  template: string,
  variables: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (match, key: string) => {
    const value = variables[key];
    if (value === undefined) {
      throw new Error(`Unresolved template variable ${match}`);
    }
    return value;
  });
}

export function loadTemplateFile(
  templatesDir: string,
  relativePath: string,
  variables?: Readonly<Record<string, string>>,
): string {
  const fullPath = resolve(templatesDir, relativePath);
  const raw = readFileSync(fullPath, "utf8");
  return variables === undefined ? raw : renderTemplate(raw, variables);
}

export interface DirectoryTemplateFile {
  readonly relativePath: string;
  readonly content: string;
  readonly executable: boolean;
}

export function loadTemplateDirectory(
  templatesDir: string,
  relativeDir: string,
  variables: Readonly<Record<string, string>>,
): readonly DirectoryTemplateFile[] {
  const root = resolve(templatesDir, relativeDir);
  const collected: DirectoryTemplateFile[] = [];

  function walk(currentAbs: string, currentRel: string): void {
    const entries = readdirSync(currentAbs).sort((a, b) => a.localeCompare(b));
    for (const entry of entries) {
      const nextAbs = join(currentAbs, entry);
      const nextRel = currentRel.length === 0 ? entry : `${currentRel}/${entry}`;
      const stat = statSync(nextAbs);
      if (stat.isDirectory()) {
        walk(nextAbs, nextRel);
      } else if (stat.isFile()) {
        const raw = readFileSync(nextAbs, "utf8");
        const isExec = (stat.mode & 0o111) !== 0;
        const shouldRender = entry.endsWith(".md") || entry.endsWith(".tmpl");
        collected.push({
          relativePath: nextRel,
          content: shouldRender ? renderTemplate(raw, variables) : raw,
          executable: isExec,
        });
      }
    }
  }

  walk(root, "");
  return collected;
}
