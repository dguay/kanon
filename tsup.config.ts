import { defineConfig } from "tsup";
import { chmodSync, cpSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

export default defineConfig({
  entry: {
    cli: "src/cli/index.ts",
    index: "src/index.ts",
  },
  format: ["esm"],
  target: "node22",
  clean: true,
  sourcemap: true,
  dts: false,
  splitting: false,
  banner: {
    js: "#!/usr/bin/env node",
  },
  onSuccess: async () => {
    const srcTemplates = resolve("src/templates");
    const distTemplates = resolve("dist/templates");
    if (existsSync(srcTemplates)) {
      mkdirSync(distTemplates, { recursive: true });
      cpSync(srcTemplates, distTemplates, { recursive: true });
    }
    const distCli = resolve("dist/cli.js");
    if (existsSync(distCli)) {
      chmodSync(distCli, 0o755);
    }
  },
});
