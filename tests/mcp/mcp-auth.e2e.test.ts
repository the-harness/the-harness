import { brand } from "@harness/brand";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { McpServer } from "../../packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js";
import { StreamableHTTPServerTransport } from "../../packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type ToolCallId = import("../../packages/llm/src/index.ts").ToolCallId;
type McpModule = typeof import("../../packages/mcp/src/setups.ts");
type SecretModule = typeof import("../../packages/secret-storage/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let llm: LlmModule;
let mcp: McpModule;
let secret: SecretModule;
let sqlite: SqliteModule;
let toolCall: ToolCallModule;

const serversToClose: Server[] = [];

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, llm, mcp, secret, sqlite, toolCall] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<McpModule>("/packages/mcp/src/setups.ts"),
    harness.load<SecretModule>("/packages/secret-storage/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    harness.load<ToolCallModule>("/packages/tool-call/src/index.ts"),
  ]);
});

afterAll(async () => {
  for (const srv of serversToClose) {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  await harness.close();
});

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function createPingServer() {
  const server = new McpServer({ name: "auth-e2e", version: "1.0.0" });
  server.registerTool(
    "ping",
    { description: "Ping tool", inputSchema: { msg: z.string() } },
    async ({ msg }) => ({ content: [{ type: "text", text: `pong:${msg}` }] }),
  );
  return server;
}

describe("mcp auth e2e", () => {
  it("supports HTTP bearer token authentication and transitions 401 -> needs_auth -> connected", async () => {
    const port = await new Promise<number>((resolve) => {
      const srv = createServer(async (req, res) => {
        if (req.headers.authorization !== "Bearer secret-123") {
          res.writeHead(401).end("Unauthorized");
          return;
        }
        const raw = await readBody(req);
        const body = raw ? (JSON.parse(raw) as unknown) : undefined;
        const server = createPingServer();
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
      });
      serversToClose.push(srv);
      srv.listen(0, "127.0.0.1", () => resolve((srv.address() as { port: number }).port));
    });

    const scope = di.Scope.createRoot({ id: "mcp-bearer-e2e" });
    scope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      di.createDescriptor(secret.SecretStorageService, {
        profileId: "e2e",
        key: randomBytes(32),
      }),
      mcp.McpService,
      toolCall.ToolCallService,
    ]);
    scope.setup(() => {
      mcp.useMcp();
    });

    const service = scope.get(mcp.McpService);
    const tc = scope.get(toolCall.ToolCallService);

    const created = service.saveServer({
      id: "bearer-e2e",
      name: "Bearer E2E",
      transport: "http",
      url: `http://127.0.0.1:${port}/mcp`,
      authMode: "none",
    });

    await waitFor(() => service.getStatus("bearer-e2e") === "needs_auth", "needs_auth");

    service.saveServer({
      id: "bearer-e2e",
      name: "Bearer E2E",
      transport: "http",
      url: `http://127.0.0.1:${port}/mcp`,
      authMode: "bearer",
      bearerToken: "secret-123",
      revision: created.revision,
    });

    await waitFor(() => service.getStatus("bearer-e2e") === "connected", "connected");
    await waitFor(() => tc.tools.some((tool) => tool.name === "mcp__bearer-e2e__ping"), "ping tool registration");
    const [result] = await tc.execute([
      llm.ToolCallBlock.create({
        id: brand<ToolCallId>("call-1"),
        name: "mcp__bearer-e2e__ping",
        arguments: JSON.stringify({ msg: "ok" }),
      }),
    ]);
    expect(JSON.parse((result!.content[0] as InstanceType<typeof llm.TextBlock>).text)).toEqual({
      content: [{ type: "text", text: "pong:ok" }],
    });
    await service.dispose();
    scope.dispose();
  });

  it("supports OAuth 2.1 + PKCE + DCR end-to-end without hanging passive connect", async () => {
    const codes = new Map<string, { challenge: string }>();
    const accessToken = `oauth-token-${randomBytes(6).toString("hex")}`;

    const port = await new Promise<number>((resolve) => {
      const srv = createServer(async (req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

        if (
          url.pathname === "/.well-known/oauth-protected-resource" ||
          url.pathname === "/.well-known/oauth-protected-resource/mcp"
        ) {
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({ resource: `${base}/mcp`, authorization_servers: [base] }),
          );
          return;
        }
        if (url.pathname === "/.well-known/oauth-authorization-server") {
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({
              issuer: base,
              authorization_endpoint: `${base}/authorize`,
              token_endpoint: `${base}/token`,
              registration_endpoint: `${base}/register`,
              response_types_supported: ["code"],
              grant_types_supported: ["authorization_code", "refresh_token"],
              code_challenge_methods_supported: ["S256"],
              token_endpoint_auth_methods_supported: ["none"],
            }),
          );
          return;
        }
        if (url.pathname === "/register" && req.method === "POST") {
          const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
          res.writeHead(201, { "content-type": "application/json" }).end(
            JSON.stringify({
              client_id: "dcr-client-e2e",
              redirect_uris: body["redirect_uris"],
              token_endpoint_auth_method: "none",
            }),
          );
          return;
        }
        if (url.pathname === "/authorize") {
          const redirectUri = url.searchParams.get("redirect_uri")!;
          const state = url.searchParams.get("state")!;
          const challenge = url.searchParams.get("code_challenge")!;
          const code = `code-${randomBytes(6).toString("hex")}`;
          codes.set(code, { challenge });
          const target = new URL(redirectUri);
          target.searchParams.set("code", code);
          target.searchParams.set("state", state);
          res.writeHead(302, { location: target.toString() }).end();
          return;
        }
        if (url.pathname === "/token" && req.method === "POST") {
          const params = new URLSearchParams(await readBody(req));
          const code = params.get("code") ?? "";
          const verifier = params.get("code_verifier") ?? "";
          const entry = codes.get(code);
          if (!entry) {
            res.writeHead(400).end();
            return;
          }
          const challenge = createHash("sha256").update(verifier).digest("base64url");
          if (challenge !== entry.challenge) {
            res.writeHead(400).end();
            return;
          }
          codes.delete(code);
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({
              access_token: accessToken,
              refresh_token: "refresh-e2e",
              token_type: "Bearer",
              expires_in: 3600,
            }),
          );
          return;
        }
        if (url.pathname === "/mcp") {
          if (req.headers.authorization !== `Bearer ${accessToken}`) {
            res
              .writeHead(401, {
                "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
              })
              .end();
            return;
          }
          const raw = await readBody(req);
          const body = raw ? (JSON.parse(raw) as unknown) : undefined;
          const server = createPingServer();
          const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
          await server.connect(transport);
          await transport.handleRequest(req, res, body);
          return;
        }
        res.writeHead(404).end();
      });
      serversToClose.push(srv);
      srv.listen(0, "127.0.0.1", () => resolve((srv.address() as { port: number }).port));
    });

    const scope = di.Scope.createRoot({ id: "mcp-oauth-e2e" });
    scope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
      di.createDescriptor(secret.SecretStorageService, {
        profileId: "e2e",
        key: randomBytes(32),
      }),
      mcp.McpService,
      toolCall.ToolCallService,
    ]);
    scope.setup(() => {
      mcp.useMcp();
    });

    const service = scope.get(mcp.McpService);
    const tc = scope.get(toolCall.ToolCallService);

    service.saveServer({
      id: "oauth-e2e",
      name: "OAuth E2E",
      transport: "http",
      url: `http://127.0.0.1:${port}/mcp`,
      authMode: "oauth",
    });

    await waitFor(() => service.getStatus("oauth-e2e") === "needs_auth", "needs_auth");

    const { authUrl } = await service.beginOAuth("oauth-e2e");
    expect(authUrl).toBeTruthy();
    const callbackRes = await fetch(authUrl!);
    expect(callbackRes.status).toBe(200);

    await waitFor(() => service.getStatus("oauth-e2e") === "connected", "connected");
    await waitFor(() => tc.tools.some((tool) => tool.name === "mcp__oauth-e2e__ping"), "ping tool registration");
    expect(service.getSnapshot("oauth-e2e")?.authStatus).toBe("oauth_connected");

    const [result] = await tc.execute([
      llm.ToolCallBlock.create({
        id: brand<ToolCallId>("call-2"),
        name: "mcp__oauth-e2e__ping",
        arguments: JSON.stringify({ msg: "oauth" }),
      }),
    ]);
    expect(JSON.parse((result!.content[0] as InstanceType<typeof llm.TextBlock>).text)).toEqual({
      content: [{ type: "text", text: "pong:oauth" }],
    });
    await service.dispose();
    scope.dispose();
  });
});
