import {
  FreeformToolDeclaration,
  FunctionToolDeclaration,
  type ToolDeclaration,
} from "@harness/llm";

const MAX_TS_DEPTH = 4;

export function normalizeJsToolName(name: string): string {
  const sanitized = name.replace(/[^A-Za-z0-9_$]/g, "_");
  return /^[0-9]/.test(sanitized) ? `_${sanitized}` : sanitized;
}

export function renderJsonSchemaToTs(schema: Record<string, unknown>, depth = 0): string {
  if (depth >= MAX_TS_DEPTH) return "unknown";
  if ("const" in schema) return JSON.stringify(schema["const"]) ?? "unknown";
  if (Array.isArray(schema["enum"]) && schema["enum"].length > 0) {
    return schema["enum"].map((v) => JSON.stringify(v) ?? "unknown").join(" | ");
  }
  const union = schema["anyOf"] ?? schema["oneOf"];
  if (Array.isArray(union) && union.length > 0) {
    return union
      .map((item) =>
        typeof item === "object" && item !== null
          ? renderJsonSchemaToTs(item as Record<string, unknown>, depth + 1)
          : "unknown",
      )
      .join(" | ");
  }
  const rawType = schema["type"];
  if (Array.isArray(rawType)) {
    return rawType
      .map((t) => renderJsonSchemaToTs({ ...schema, type: t }, depth))
      .join(" | ");
  }
  switch (rawType) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array": {
      const items = schema["items"];
      if (typeof items === "object" && items !== null && !Array.isArray(items)) {
        const inner = renderJsonSchemaToTs(items as Record<string, unknown>, depth + 1);
        return inner.includes(" | ") ? `(${inner})[]` : `${inner}[]`;
      }
      return "unknown[]";
    }
    case "object":
    default: {
      const props = schema["properties"];
      if (typeof props === "object" && props !== null && !Array.isArray(props)) {
        const required = new Set(
          Array.isArray(schema["required"])
            ? schema["required"].filter((k): k is string => typeof k === "string")
            : [],
        );
        const entries = Object.entries(props as Record<string, unknown>).map(([key, propSchema]) => {
          const opt = required.has(key) ? "" : "?";
          const propKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
          const propType =
            typeof propSchema === "object" && propSchema !== null
              ? renderJsonSchemaToTs(propSchema as Record<string, unknown>, depth + 1)
              : "unknown";
          return `${propKey}${opt}: ${propType}`;
        });
        return `{ ${entries.join("; ")} }`;
      }
      if (rawType === "object") return "Record<string, unknown>";
      return "unknown";
    }
  }
}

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
