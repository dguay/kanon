import { z } from "zod";
import type { ComponentDefinition } from "../../core/types.js";

const optionsSchema: z.ZodType<Record<string, never>> = z.record(z.string(), z.never());

export const prProofContractComponent: ComponentDefinition<Record<string, never>> = {
  id: "pr-proof-contract",
  layer: 5,
  mode: "cli",
  summary: "Proof-first GitHub PR template aligned with installed verification layers",
  stacks: ["*"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  defaultOptions() {
    return {};
  },
  planArtifacts(ctx) {
    const items: string[] = ["## Verification Proof", ""];
    if (ctx.selectedComponents.has("check-gate")) {
      items.push("- [ ] Canonical gate passed (`./check.sh`)");
    } else {
      items.push("- [ ] Static checks and tests passed");
    }
    if (ctx.selectedComponents.has("runtime-verification")) {
      items.push("- [ ] Runtime verification proof attached (screenshots, video, or transcript)");
    }
    if (ctx.selectedComponents.has("ui-fuzzing-bombadil")) {
      items.push("- [ ] UI fuzzing (`fuzz:ui`) clean or N/A for non-UI changes");
    }
    if (ctx.selectedComponents.has("formal-verification")) {
      items.push("- [ ] Formal check passed / statechart attached if covered code changed");
    }
    items.push("- [ ] Any repeated review correction encoded upward via `/correct` (or N/A)");

    const initialTemplate = `## Summary

Briefly state what changed and why.

{{kanonBlock}}
`;

    return {
      files: [],
      markerPatches: [
        {
          path: ".github/pull_request_template.md",
          markerId: "pr-proof",
          style: "html",
          position: "bottom",
          content: items.join("\n"),
          initialFileTemplate: initialTemplate,
        },
      ],
    };
  },
};
