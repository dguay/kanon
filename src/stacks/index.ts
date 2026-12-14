import type { StackAdapter, StackId } from "../core/types.js";
import { typescriptAdapter } from "./typescript.js";

const ADAPTERS: Readonly<Partial<Record<StackId, StackAdapter>>> = {
  typescript: typescriptAdapter,
};

export function getStackAdapter(stack: StackId): StackAdapter | undefined {
  return ADAPTERS[stack];
}
