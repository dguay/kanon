import type { PackageManager, PackageSpec, RepoFacts, StackAdapter } from "../core/types.js";

export const typescriptAdapter: StackAdapter = {
  id: "typescript",
  displayName: "TypeScript / Node / React",
  detect(facts: RepoFacts): boolean {
    return facts.stacks.includes("typescript");
  },
  buildInstallCommand(
    packageManager: PackageManager,
    packages: readonly PackageSpec[],
  ): { readonly command: string; readonly args: readonly string[] } | undefined {
    if (packages.length === 0) {
      return undefined;
    }
    const specs = packages.map((p) => (p.version.length > 0 ? `${p.name}@${p.version}` : p.name));
    switch (packageManager) {
      case "pnpm":
        return { command: "pnpm", args: ["add", "-D", ...specs] };
      case "npm":
        return { command: "npm", args: ["install", "--save-dev", ...specs] };
      case "yarn":
        return { command: "yarn", args: ["add", "--dev", ...specs] };
      case "bun":
        return { command: "bun", args: ["add", "-d", ...specs] };
      default: {
        const _exhaustive: never = packageManager;
        return _exhaustive;
      }
    }
  },
};
