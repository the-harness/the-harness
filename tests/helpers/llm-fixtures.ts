import type { DeepSeekModelConfig } from "../../packages/deepseek/src/catalog.ts";

export const fixtureModels: readonly DeepSeekModelConfig[] = [
  { id: "chat", name: "Chat", contextWindow: 2_000, maxTokens: 200, reasoning: false },
  { id: "small" },
];

export interface ToolCallFixture {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export interface UsageFixture {
  readonly input_tokens: number;
  readonly output_tokens: number;
}

export function sseResponse(events: readonly unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function messageEvents(
  blocks: readonly unknown[][],
  stopReason: string,
  usage: UsageFixture,
): unknown[] {
  return [
    { type: "message_start", message: { usage: { input_tokens: usage.input_tokens } } },
    ...blocks.flat(),
    {
      type: "message_delta",
      delta: { stop_reason: stopReason },
      usage: { output_tokens: usage.output_tokens },
    },
    { type: "message_stop" },
  ];
}

export function textResponse(
  text: string | readonly string[],
  usage: UsageFixture = { input_tokens: 1, output_tokens: 1 },
): Response {
  const deltas = typeof text === "string" ? [text] : text;
  return sseResponse(
    messageEvents(
      [
        [
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          ...deltas.map((delta) => ({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: delta },
          })),
          { type: "content_block_stop", index: 0 },
        ],
      ],
      "end_turn",
      usage,
    ),
  );
}

export function toolCallResponse(
  calls: readonly ToolCallFixture[],
  usage: UsageFixture = { input_tokens: 1, output_tokens: 1 },
): Response {
  return sseResponse(
    messageEvents(
      calls.map((call, index) => [
        {
          type: "content_block_start",
          index,
          content_block: { type: "tool_use", id: call.id, name: call.name },
        },
        {
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(call.arguments) },
        },
        { type: "content_block_stop", index },
      ]),
      "tool_use",
      usage,
    ),
  );
}

export function errorResponse(message: string, status = 400): Response {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}
