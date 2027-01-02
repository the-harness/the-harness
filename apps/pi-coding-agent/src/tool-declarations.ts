import type { Tool } from "@earendil-works/pi-ai";
import { FunctionToolDeclaration, type ToolDeclaration } from "@harness/llm";

/** pi's tool model only supports JSON Schema parameters, so only function declarations are accepted. */
export function toPiTool(declaration: FunctionToolDeclaration): Tool {
  return {
    name: declaration.name,
    description: declaration.description,
    parameters: declaration.parameters,
  };
}

export function fromPiTool(tool: Tool): ToolDeclaration {
  return FunctionToolDeclaration.create({
    name: tool.name,
    description: tool.description,
    parameters: { ...(tool.parameters as Record<string, unknown>) },
  });
}
