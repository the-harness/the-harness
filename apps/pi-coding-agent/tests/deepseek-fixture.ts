import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export function deepSeekFixtureEnv(origin: string) {
  const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
  const dispatcher = new URL("core/http-dispatcher.js", sdk);
  const source = `
    import ${JSON.stringify(dispatcher.href)};
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (typeof input !== "string" && !(input instanceof URL)) {
        return originalFetch(input, init);
      }
      const url = new URL(input);
      if (url.origin !== "https://api.deepseek.com") return originalFetch(input, init);
      return originalFetch(new URL(url.pathname + url.search, ${JSON.stringify(origin)}), init);
    };
  `;
  return {
    DEEPSEEK_API_KEY: "local-only",
    PI_OFFLINE: "1",
    no_proxy: [process.env.no_proxy ?? process.env.NO_PROXY, "127.0.0.1"].filter(Boolean).join(","),
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=data:text/javascript,${encodeURIComponent(source)}`]
      .filter(Boolean)
      .join(" "),
  };
}

export interface DeepSeekSseReply {
  readonly id?: string;
  readonly model?: string;
  readonly text?: string;
  readonly toolUse?: {
    readonly id: string;
    readonly name: string;
    readonly input: Record<string, unknown>;
  };
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadInputTokens?: number;
}

export function formatDeepSeekSse(reply: DeepSeekSseReply = {}): string {
  const block = reply.toolUse
    ? { type: "tool_use", id: reply.toolUse.id, name: reply.toolUse.name, input: {} }
    : { type: "text", text: "" };
  const delta = reply.toolUse
    ? { type: "input_json_delta", partial_json: JSON.stringify(reply.toolUse.input) }
    : { type: "text_delta", text: reply.text ?? "Done" };
  const usage = {
    input_tokens: reply.inputTokens ?? 20,
    output_tokens: 0,
    ...(reply.cacheReadInputTokens !== undefined
      ? { cache_read_input_tokens: reply.cacheReadInputTokens }
      : {}),
  };
  const events = [
    [
      "message_start",
      {
        message: {
          id: reply.id ?? "msg_fixture",
          type: "message",
          role: "assistant",
          model: reply.model ?? "deepseek-flash",
          content: [],
          usage,
        },
      },
    ],
    ["content_block_start", { index: 0, content_block: block }],
    ["content_block_delta", { index: 0, delta }],
    ["content_block_stop", { index: 0 }],
    [
      "message_delta",
      {
        delta: { stop_reason: reply.toolUse ? "tool_use" : "end_turn" },
        usage: { output_tokens: reply.outputTokens ?? 1 },
      },
    ],
    ["message_stop", {}],
  ] as const;
  return events
    .map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    .join("");
}

export interface DeepSeekSseRequest {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly rawBody: string;
  readonly body: unknown;
}

export interface DeepSeekSseServer {
  readonly server: Server;
  readonly port: number;
  readonly origin: string;
  close(): Promise<void>;
}

export async function startDeepSeekSseServer(
  handler: (
    ctx: DeepSeekSseRequest,
  ) => DeepSeekSseReply | void | Promise<DeepSeekSseReply | void>,
): Promise<DeepSeekSseServer> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString();
    let body: unknown;
    if (rawBody.length > 0) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = undefined;
      }
    }
    const reply = await handler({ request, response, rawBody, body });
    if (response.writableEnded) return;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(formatDeepSeekSse(reply ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Expected a local TCP listener");
  }
  return {
    server,
    port: address.port,
    origin: `http://127.0.0.1:${address.port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
