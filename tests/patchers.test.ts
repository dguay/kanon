import { describe, expect, it } from "vitest";
import { applyJsonPatch } from "../src/core/patchers/json.js";
import { applyMarkerPatch } from "../src/core/patchers/markers.js";

describe("applyJsonPatch", () => {
  it("merges owned keys without clobbering existing user keys or set-if-absent scripts", () => {
    const existing = `{
  "name": "acme-web",
  "scripts": {
    "dev": "vite",
    "lint": "eslint src --max-warnings=0"
  }
}
`;

    const first = applyJsonPatch(existing, {
      path: "package.json",
      edits: [
        { path: ["scripts", "lint"], value: "eslint .", strategy: "set-if-absent" },
        { path: ["scripts", "check"], value: "./check.sh", strategy: "set-if-absent" },
      ],
    });

    expect(first.changed).toBe(true);
    expect(first.changedKeys).toEqual(["scripts.check"]);
    expect(first.nextContent).toContain('"dev": "vite"');
    expect(first.nextContent).toContain('"lint": "eslint src --max-warnings=0"');
    expect(first.nextContent).toContain('"check": "./check.sh"');

    const second = applyJsonPatch(first.nextContent, {
      path: "package.json",
      edits: [
        { path: ["scripts", "lint"], value: "eslint .", strategy: "set-if-absent" },
        { path: ["scripts", "check"], value: "./check.sh", strategy: "set-if-absent" },
      ],
    });

    expect(second.changed).toBe(false);
    expect(second.changedKeys).toEqual([]);
  });
});

describe("applyMarkerPatch", () => {
  it("updates only inside HTML markers while preserving repo-owned sections", () => {
    const initial = applyMarkerPatch(undefined, {
      path: "AGENTS.md",
      markerId: "agents-index",
      style: "html",
      position: "top",
      content: "- Gate: `./check.sh`",
      initialFileTemplate: "# Repo\n\n{{kanonBlock}}\n\n## Rule to Enforcer\n\nCustom user note.\n",
    });

    expect(initial.changed).toBe(true);
    expect(initial.nextContent).toContain("Custom user note.");

    const same = applyMarkerPatch(initial.nextContent, {
      path: "AGENTS.md",
      markerId: "agents-index",
      style: "html",
      position: "top",
      content: "- Gate: `./check.sh`",
    });
    expect(same.changed).toBe(false);

    const updated = applyMarkerPatch(initial.nextContent, {
      path: "AGENTS.md",
      markerId: "agents-index",
      style: "html",
      position: "top",
      content: "- Gate: `./check.sh`\n- Fuzz: `fuzz:ui`",
    });
    expect(updated.changed).toBe(true);
    expect(updated.nextContent).toContain("- Fuzz: `fuzz:ui`");
    expect(updated.nextContent).toContain("Custom user note.");
  });

  it("supports hash comment markers for .gitignore without duplicating entries", () => {
    const first = applyMarkerPatch("node_modules/\n", {
      path: ".gitignore",
      markerId: "kanon-scratch",
      style: "hash",
      position: "bottom",
      content: ".kanon-scratch/",
    });
    expect(first.changed).toBe(true);
    expect(first.nextContent).toContain("node_modules/");
    expect(first.nextContent).toContain("# kanon:begin id=kanon-scratch");

    const second = applyMarkerPatch(first.nextContent, {
      path: ".gitignore",
      markerId: "kanon-scratch",
      style: "hash",
      position: "bottom",
      content: ".kanon-scratch/",
    });
    expect(second.changed).toBe(false);
  });
});
