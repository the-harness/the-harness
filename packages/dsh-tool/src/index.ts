import { optionalInject } from "@harness/di";
import { ToolResultErrorMessage, ToolResultMessage } from "@harness/llm";
import {
  ZodToolDefinition,
  ToolDefinition,
  type ToolExecutionContext,
  type ToolOutput,
} from "@harness/tool-call";
import { z, type ZodType } from "zod";
import { DshSpillService } from "@harness/dsh-spill";

const SAFE_INTEGER_MAX = 9007199254740991;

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

export function dshTool<TArgs>(options: {
  readonly name: string;
  readonly description: string;
  readonly parameters: ZodType<TArgs>;
  readonly skipSpill?: boolean;
  readonly spill?: DshSpillService;
  readonly execute: (args: TArgs, context: ToolExecutionContext) => Promise<ToolOutput> | ToolOutput;
}): ToolDefinition {
  const spill = options.skipSpill ? undefined : (options.spill ?? optionalInject(DshSpillService));
  return ZodToolDefinition.create({
    name: options.name,
    description: options.description,
    parameters: options.parameters,
    async execute(rawArgs: TArgs, context: ToolExecutionContext): Promise<ToolResultMessage> {
      const result = await options.execute(rawArgs, context);
      if (spill === undefined) return result;
      const content = spill.apply(options.name, result.content);
      return result instanceof ToolResultErrorMessage
        ? ToolResultErrorMessage.create({
            id: result.id,
            toolCallId: result.toolCallId,
            toolName: result.toolName,
            meta: result.meta,
            content,
          })
        : ToolResultMessage.create({
            id: result.id,
            toolCallId: result.toolCallId,
            toolName: result.toolName,
            isError: result.isError,
            meta: result.meta,
            content,
          });
    },
  });
}
