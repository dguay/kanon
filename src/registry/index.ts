import type {
  BrownfieldDetectContext,
  ComponentDefinition,
  ComponentId,
  RepoFacts,
} from "../core/types.js";
import { codemodsComponent } from "./layer1-codebase/codemods.js";
import { domainModelComponent } from "./layer1-codebase/domain-model.js";
import { strictTypesComponent } from "./layer1-codebase/strict-types.js";
import { checkGateComponent } from "./layer2-static/check-gate.js";
import { deadCodeComponent } from "./layer2-static/dead-code.js";
import { importBoundariesComponent } from "./layer2-static/import-boundaries.js";
import { lintRulesComponent } from "./layer2-static/lint-rules.js";
import { debugSkillComponent } from "./layer3-verification/debug-skill.js";
import { formalVerificationComponent } from "./layer3-verification/formal-verification.js";
import { runtimeVerificationComponent } from "./layer3-verification/runtime-verification.js";
import { testHarnessComponent } from "./layer3-verification/test-harness.js";
import { uiFuzzingBombadilComponent } from "./layer3-verification/ui-fuzzing-bombadil.js";
import { agentsMdMinimalComponent } from "./layer4-prose/agents-md-minimal.js";
import { maintenanceSkillsComponent } from "./layer4-prose/maintenance-skills.js";
import { prProofContractComponent } from "./layer5-review/pr-proof-contract.js";

// Note: TypeScript widens generic options to Record<string, unknown> cleanly via a tiny wrapper helper without casts.
function widen<TOptions extends Record<string, unknown>>(
  def: ComponentDefinition<TOptions>,
): ComponentDefinition {
  return {
    id: def.id,
    layer: def.layer,
    mode: def.mode,
    summary: def.summary,
    stacks: def.stacks,
    ...(def.requires !== undefined ? { requires: def.requires } : {}),
    ...(def.defaultSelected !== undefined ? { defaultSelected: def.defaultSelected } : {}),
    templateVersion: def.templateVersion,
    optionsSchema: def.optionsSchema,
    defaultOptions: (facts) => def.defaultOptions(facts),
    ...(def.detectBrownfield !== undefined ? { detectBrownfield: (ctx: BrownfieldDetectContext) => def.detectBrownfield?.(ctx) } : {}),
    planArtifacts: (ctx) => {
      const parsed = def.optionsSchema.parse(ctx.options);
      return def.planArtifacts({
        ...ctx,
        options: parsed,
      });
    },
  };
}

export const COMPONENT_REGISTRY: readonly ComponentDefinition[] = [
  // Layer 1: Codebase Shape
  widen(strictTypesComponent),
  widen(domainModelComponent),
  widen(codemodsComponent),
  // Layer 2: Static Analysis & Gates
  widen(lintRulesComponent),
  widen(importBoundariesComponent),
  widen(deadCodeComponent),
  widen(checkGateComponent),
  // Layer 3: Testing & Verification
  widen(testHarnessComponent),
  widen(runtimeVerificationComponent),
  widen(debugSkillComponent),
  widen(uiFuzzingBombadilComponent),
  widen(formalVerificationComponent),
  // Layer 4: Prose
  widen(agentsMdMinimalComponent),
  widen(maintenanceSkillsComponent),
  // Layer 5: Human Review
  widen(prProofContractComponent),
];

export function findComponent(id: ComponentId): ComponentDefinition | undefined {
  return COMPONENT_REGISTRY.find((def) => def.id === id);
}

export function getComponentsForFacts(facts: RepoFacts): readonly ComponentDefinition[] {
  return COMPONENT_REGISTRY.filter(
    (def) => def.stacks.includes("*") || def.stacks.some((s) => s !== "*" && facts.stacks.includes(s)),
  );
}
