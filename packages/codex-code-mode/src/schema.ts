import {
  FreeformToolDeclaration,
  FunctionToolDeclaration,
  type ToolDeclaration,
} from "@harness/llm";
import { normalizeJsIdentifier, renderJsonSchemaToTs } from "@harness/ptc-namespaces/schema";

export const normalizeJsToolName = normalizeJsIdentifier;
export { renderJsonSchemaToTs };

export function renderToolSignature(declaration: ToolDeclaration): string {
  const jsName = normalizeJsToolName(declaration.name);
  if (declaration instanceof FreeformToolDeclaration) {
    return `declare function ${jsName}(input: string): Promise<unknown>;`;
  }
  if (declaration instanceof FunctionToolDeclaration) {
    const paramType = renderJsonSchemaToTs(declaration.parameters);
    return `declare function ${jsName}(args: ${paramType}): Promise<unknown>;`;
  }
  return `declare function ${jsName}(args?: unknown): Promise<unknown>;`;
}
