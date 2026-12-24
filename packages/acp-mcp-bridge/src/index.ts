import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { McpCapabilities, McpServer } from "@agentclientprotocol/sdk";
import { brand } from "@harness/brand";
import { inject } from "@harness/di";
import {
  extractText,
  FreeformToolDeclaration,
  FunctionToolDeclaration,
  ImageBlock,
  TextBlock,
  ToolCallBlock,
  type ContentBlock,
  type ToolCallId,
} from "@harness/llm";
import { ToolCallService, type ToolDefinition } from "@harness/tool-call";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { onScopeDispose } from "reactivity";

const STDIO_BRIDGE_PATH = fileURLToPath(new URL("./mcp-stdio-bridge.mjs", import.meta.url));
const MCP_PATH = "/mcp";

export interface AcpMcpBridgeOptions {
  readonly name?: string;
  readonly filter?: (tool: ToolDefinition) => boolean;
}

function isAuthorized(req: IncomingMessage, expectedToken: string): boolean {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return false;
  const provided = Buffer.from(header.slice("Bearer ".length));
  const expected = Buffer.from(expectedToken);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function toMcpInputSchema(tool: ToolDefinition): Record<string, unknown> {
  const decl = tool.declaration();
  if (decl instanceof FunctionToolDeclaration) {
    return decl.parameters;
  }
  if (decl instanceof FreeformToolDeclaration) {
    return {
      type: "object",
      properties: { input: { type: "string", description: decl.description } },
      required: ["input"],
    };
  }
  return { type: "object", properties: {} };
}

function toMcpContent(blocks: readonly ContentBlock[]) {
  const out: Array<
    | { readonly type: "text"; readonly text: string }
    | { readonly type: "image"; readonly data: string; readonly mimeType: string }
  > = [];
  for (const block of blocks) {
    if (block instanceof TextBlock) {
      out.push({ type: "text", text: block.text });
    } else if (block instanceof ImageBlock && block.data) {
      out.push({ type: "image", data: block.data, mimeType: block.mimeType });
    }
  }
  if (out.length === 0) {
    const text = extractText(blocks);
    if (text) out.push({ type: "text", text });
  }
  return out;
}

/**
 * DI service exposing `ToolCallService` tools to an ACP agent over a local Streamable HTTP MCP server,
 * falling back to a lightweight `stdio` bridge when the agent does not support HTTP MCP.
 */
export class AcpMcpBridgeService {
  readonly name: string;
  readonly #tools = inject(ToolCallService);
  readonly #filter: (tool: ToolDefinition) => boolean;
  readonly #token = randomBytes(24).toString("hex");
  #server: HttpServer | undefined;
  #startPromise: Promise<string> | undefined;
  #url: string | undefined;
  #disposed = false;

  constructor(options: AcpMcpBridgeOptions = {}) {
    this.name = options.name ?? "harness";
    this.#filter = options.filter ?? (() => true);
    onScopeDispose(() => {
      void this.dispose();
    });
  }

  get url(): string | undefined {
    return this.#url;
  }

  async ensureStarted(): Promise<string> {
    if (this.#disposed) {
      throw new Error("AcpMcpBridgeService is disposed");
    }
    if (this.#url) return this.#url;
    if (this.#startPromise) return this.#startPromise;

    this.#startPromise = new Promise<string>((resolve, reject) => {
      const server = createServer((req, res) => {
        void this.#handleHttpRequest(req, res);
      });
      server.once("error", (error) => {
        this.#startPromise = undefined;
        reject(error);
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address() as AddressInfo | null;
        if (!address) {
          server.close();
          this.#startPromise = undefined;
          reject(new Error("Failed to bind AcpMcpBridgeService HTTP server"));
          return;
        }
        this.#server = server;
        this.#url = `http://127.0.0.1:${address.port}${MCP_PATH}`;
        resolve(this.#url);
      });
    });

    return this.#startPromise;
  }

  async toMcpServer(capabilities?: McpCapabilities): Promise<McpServer> {
    const url = await this.ensureStarted();
    if (capabilities?.http === true) {
      return {
        type: "http",
        name: this.name,
        url,
        headers: [{ name: "Authorization", value: `Bearer ${this.#token}` }],
      };
    }
    return {
      name: this.name,
      command: process.execPath,
      args: [STDIO_BRIDGE_PATH],
      env: [
        { name: "HARNESS_MCP_URL", value: url },
        { name: "HARNESS_MCP_TOKEN", value: this.#token },
      ],
    };
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    const server = this.#server;
    this.#server = undefined;
    this.#url = undefined;
    this.#startPromise = undefined;
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  async #handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (requestUrl.pathname !== MCP_PATH) {
      res.statusCode = 404;
      res.end("Not Found");
      return;
    }
    if (!isAuthorized(req, this.#token)) {
      res.statusCode = 401;
      res.end("Unauthorized");
      return;
    }

    const mcpServer = this.#createMcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void mcpServer.close();
    });
    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(error instanceof Error ? error.message : String(error));
      }
    }
  }

  #createMcpServer(): Server {
    const server = new Server(
      { name: this.name, version: "1.0.0" },
      { capabilities: { tools: {} } },
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => {
      const visible = this.#tools.tools.filter((tool) => this.#filter(tool));
      return {
        tools: visible.map((tool) => {
          const decl = tool.declaration();
          return {
            name: decl.name,
            description: decl.description,
            inputSchema: toMcpInputSchema(tool),
          };
        }),
      };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const toolName = request.params.name;
      const visible = this.#tools.tools.find(
        (tool) => tool.name === toolName && this.#filter(tool),
      );
      if (!visible) {
        return {
          content: [{ type: "text", text: `Unknown tool: ${toolName}` }],
          isError: true,
        };
      }

      const rawArgs = request.params.arguments ?? {};
      const decl = visible.declaration();
      const serializedArgs =
        decl instanceof FreeformToolDeclaration && typeof rawArgs.input === "string"
          ? rawArgs.input
          : JSON.stringify(rawArgs);

      const call = ToolCallBlock.create({
        id: brand<ToolCallId>(randomUUID()),
        name: toolName,
        arguments: serializedArgs,
      });
      const [result] = await this.#tools.execute([call]);
      if (!result) {
        return {
          content: [{ type: "text", text: `Tool returned no result: ${toolName}` }],
          isError: true,
        };
      }
      return {
        content: toMcpContent(result.content),
        isError: result.isError === true,
      };
    });

    return server;
  }
}
