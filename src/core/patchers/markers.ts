import type { MarkerPatchSpec, MarkerStyle } from "../types.js";

export interface MarkerPatchResult {
  readonly nextContent: string;
  readonly changed: boolean;
}

function buildMarkers(style: MarkerStyle, markerId: string): { begin: string; end: string } {
  if (style === "hash") {
    return {
      begin: `# kanon:begin id=${markerId}`,
      end: `# kanon:end id=${markerId}`,
    };
  }
  return {
    begin: `<!-- kanon:begin id=${markerId} -->`,
    end: `<!-- kanon:end id=${markerId} -->`,
  };
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildManagedBlock(style: MarkerStyle, markerId: string, body: string): string {
  const { begin, end } = buildMarkers(style, markerId);
  const trimmedBody = body.replace(/^\n+|\n+$/g, "");
  return `${begin}\n${trimmedBody}\n${end}`;
}

export function applyMarkerPatch(
  existingContent: string | undefined,
  spec: MarkerPatchSpec,
): MarkerPatchResult {
  const block = buildManagedBlock(spec.style, spec.markerId, spec.content);

  if (existingContent === undefined) {
    const template = spec.initialFileTemplate;
    let initial: string;
    if (template !== undefined && template.includes("{{kanonBlock}}")) {
      initial = template.replace("{{kanonBlock}}", block);
    } else if (template !== undefined) {
      initial =
        spec.position === "top"
          ? `${block}\n\n${template.replace(/^\n+/, "")}`
          : `${template.replace(/\n+$/, "")}\n\n${block}`;
    } else {
      initial = block;
    }
    const normalized = initial.endsWith("\n") ? initial : `${initial}\n`;
    return { nextContent: normalized, changed: true };
  }

  const { begin, end } = buildMarkers(spec.style, spec.markerId);
  const pattern = new RegExp(`${escapeRegExp(begin)}[\\s\\S]*?${escapeRegExp(end)}`, "m");

  let updated: string;
  if (pattern.test(existingContent)) {
    updated = existingContent.replace(pattern, () => block);
  } else if (spec.position === "top") {
    updated = `${block}\n\n${existingContent.replace(/^\n+/, "")}`;
  } else {
    const trimmedEnd = existingContent.replace(/\n+$/, "");
    updated = trimmedEnd.length === 0 ? block : `${trimmedEnd}\n\n${block}`;
  }

  const normalized = updated.endsWith("\n") ? updated : `${updated}\n`;
  return {
    nextContent: normalized,
    changed: normalized !== existingContent,
  };
}
