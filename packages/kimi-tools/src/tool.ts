import { ToolDefinition, type ToolExecutionContext, type ToolOutput } from "@harness/tool-call";
import { FunctionToolDeclaration, ToolCallBlock } from "@harness/llm";
import { z, type ZodType } from "zod";

/** Same JSON Schema generation rules as Kimi Code. */
export function toInputJsonSchema(schema: ZodType): Record<string, unknown> {
  const jsonSchema = z.toJSONSchema(schema, { target: "draft-7", io: "input" }) as Record<
    string,
    unknown
  >;
  closeObjectNodes(jsonSchema);
  stripSafeIntegerBounds(jsonSchema);
  if (
    jsonSchema["type"] === undefined &&
    (jsonSchema["anyOf"] !== undefined || jsonSchema["oneOf"] !== undefined)
  ) {
    jsonSchema["type"] = "object";
  }
  return jsonSchema;
}

const SAFE_INTEGER_MAX = 9007199254740991;

/** Strip int32 bounds added by zod 4.6 for `.int()`, which are not part of Kimi Code's declarations. */
function stripSafeIntegerBounds(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) stripSafeIntegerBounds(item);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const node = value as Record<string, unknown>;
  if (node["maximum"] === SAFE_INTEGER_MAX) delete node["maximum"];
  if (node["minimum"] === -SAFE_INTEGER_MAX) delete node["minimum"];
  for (const child of Object.values(node)) stripSafeIntegerBounds(child);
}

function closeObjectNodes(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) closeObjectNodes(item);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const node = value as Record<string, unknown>;
  if (node["type"] === "object" && node["additionalProperties"] === undefined) {
    node["additionalProperties"] = false;
  }
  for (const child of Object.values(node)) closeObjectNodes(child);
}

function issuePath(path: readonly PropertyKey[]): string {
  return path.length === 0 ? "" : `/${path.map((segment) => String(segment)).join("/")}`;
}

export function formatInvalidArgs(toolName: string, error: z.ZodError): string {
  const issues = error.issues.map((issue) => `${issuePath(issue.path)} ${issue.message}`.trim());
  return `Invalid args for tool "${toolName}": ${issues.join("; ")}`;
}

function parseArguments(call: ToolCallBlock): unknown {
  if (call.arguments.trim() === "") return {};
  return JSON.parse(call.arguments);
}

/** Parameter declarations match Kimi Code; `declaration()` is the single source of truth exposed to the model. */
class KimiToolDefinition<TParameters extends ZodType> extends ToolDefinition.withFields({
  description: z.string(),
  parameters: z.custom<ZodType>((v) => v instanceof z.ZodType),
  execute: z.custom<(input: any, ctx: ToolExecutionContext) => ToolOutput>(
    (v) => typeof v === "function",
  ),
}) {
  declare readonly parameters: TParameters;
  declare readonly execute: (
    input: z.infer<TParameters>,
    ctx: ToolExecutionContext,
  ) => ToolOutput;

  declaration(): FunctionToolDeclaration {
    return FunctionToolDeclaration.create({
      name: this.name,
      description: this.description,
      parameters: toInputJsonSchema(this.parameters),
    });
  }

  invoke(call: ToolCallBlock, ctx: ToolExecutionContext): ToolOutput {
    const parsed = this.parameters.safeParse(parseArguments(call));
    if (!parsed.success) throw new Error(formatInvalidArgs(this.name, parsed.error));
    return this.execute(parsed.data as z.infer<TParameters>, ctx);
  }
}

export function kimiTool<TParameters extends ZodType>(options: {
  readonly name: string;
  readonly description: string;
  readonly parameters: TParameters;
  execute(input: z.infer<TParameters>, ctx: ToolExecutionContext): ToolOutput;
}): ToolDefinition {
  return KimiToolDefinition.create<KimiToolDefinition<TParameters>>(options);
}

const PROMPT_VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function renderPrompt(template: string, vars: Record<string, unknown>): string {
  return template.replace(PROMPT_VARIABLE, (match: string, name: string) => {
    const value = vars[name];
    if (typeof value === "string") return value;
    if (typeof value === "number") return String(value);
    return match;
  });
}
