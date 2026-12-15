import { z } from "zod";
import type { ComponentDefinition } from "../../core/types.js";
import { adoptionTask, boundDocs, detectExistingDocs } from "../brownfield-hybrid.js";

const optionsSchema = z.object({
  multiContext: z.boolean(),
});

type DomainModelOptions = z.infer<typeof optionsSchema>;

const GLOSSARY_STARTER = `# Glossary

Canonical domain terms for this repository. Keep this file free of implementation details.

<!-- Add terms as decisions crystallise using the domain-modeling discipline. -->
`;

const GLOSSARY_MAP_STARTER = `# Glossary Map

This repository contains multiple bounded contexts. Each context owns its local glossary and context-specific ADRs.

| Context | Glossary | ADRs |
| --- | --- | --- |
| Core | \`src/core/GLOSSARY.md\` | \`docs/adr/\` |
`;

const ADR_TEMPLATE = `# NNNN. Decision Title

## Status

Proposed | Accepted | Deprecated | Superseded by [NNNN](NNNN-title.md)

## Context

Why is this decision needed? Only record an ADR when the choice is hard to reverse, surprising without context, and involves a real trade-off.

## Decision

What did we choose and why?

## Consequences

What becomes easier, harder, or constrained as a result?
`;

export const domainModelComponent: ComponentDefinition<DomainModelOptions> = {
  id: "domain-model",
  layer: 1,
  mode: "hybrid",
  summary: "Matt Pocock style GLOSSARY.md and docs/adr/ structure with agent term-seeding pass",
  stacks: ["*"],
  defaultSelected: true,
  templateVersion: 1,
  optionsSchema,
  detectBrownfield(ctx) {
    return detectExistingDocs(
      ctx.facts,
      "glossary",
      [
        { path: "GLOSSARY.md", stub: GLOSSARY_STARTER },
        { path: "GLOSSARY-MAP.md", stub: GLOSSARY_MAP_STARTER },
      ],
      "domain-modeling",
    );
  },
  defaultOptions(facts) {
    return {
      multiContext: facts.existingFiles.has("GLOSSARY-MAP.md"),
    };
  },
  planArtifacts(ctx) {
    const docs = boundDocs(ctx.brownfield);
    if (docs !== undefined && ctx.brownfield !== undefined) {
      // Existing domain docs stay the source of truth: no stubs, no seeding pass over them.
      return {
        files: [],
        agentTask: adoptionTask({
          resolution: ctx.brownfield.resolution === "audit" ? "audit" : "adopt",
          names: docs,
          paths: docs,
          maintainSkill: "domain-modeling",
          label: "domain glossary",
          templateVersion: 1,
          defaultCoveredPaths: ["src/**"],
          proofStandard: `${docs.join(", ")} list real repo domain concepts devoid of implementation details, with zero unresolved term collisions; existing terms are kept.`,
        }),
      };
    }

    const glossaryPath = ctx.options.multiContext ? "GLOSSARY-MAP.md" : "GLOSSARY.md";
    return {
      files: [
        {
          path: glossaryPath,
          ownership: "scaffold-once",
          content: ctx.options.multiContext ? GLOSSARY_MAP_STARTER : GLOSSARY_STARTER,
        },
        {
          path: "docs/adr/TEMPLATE.md",
          ownership: "scaffold-once",
          content: ADR_TEMPLATE,
        },
      ],
      agentTask: {
        generatorSkill: "domain-modeling",
        maintainSkill: "domain-modeling",
        templateVersion: 1,
        expectedPaths: [glossaryPath],
        defaultCoveredPaths: ["src/**"],
        summary: `Inspect the codebase, resolve overloaded terms, and seed canonical domain entries in ${glossaryPath}.`,
        proofStandard: `${glossaryPath} lists real repo domain concepts devoid of implementation details, with zero unresolved term collisions.`,
      },
    };
  },
};
