import { RequestError, type McpServer } from "@agentclientprotocol/sdk";
import type { McpServerConfig, McpService } from "@harness/mcp";
import type { SessionId } from "@harness/session-manager/types";

export function mountAcpMcpServers(
  mcpService: McpService,
  mcpServers: readonly McpServer[] | undefined,
  sessionId: SessionId,
): () => void {
  if (!mcpServers || mcpServers.length === 0) return () => {};

  const registrations: Array<() => void> = [];
  try {
    for (const server of mcpServers) {
      const id = `acp:${sessionId}:${server.name}`;
      let config: McpServerConfig;
      if ("type" in server && server.type === "sse") {
        throw RequestError.invalidParams(
          undefined,
          `Unsupported MCP server transport "sse" for "${server.name}"`,
        );
      } else if ("type" in server && server.type === "http") {
        const headers: Record<string, string> = {};
        for (const header of server.headers) {
          headers[header.name] = header.value;
        }
        config = {
          id,
          name: server.name,
          transport: "http",
          url: server.url,
          headers: Object.keys(headers).length > 0 ? headers : undefined,
        };
      } else {
        const stdio = server as Extract<McpServer, { command: string }>;
        const env: Record<string, string> = {};
        for (const entry of stdio.env) {
          env[entry.name] = entry.value;
        }
        config = {
          id,
          name: stdio.name,
          transport: "stdio",
          command: stdio.command,
          args: [...stdio.args],
          env: Object.keys(env).length > 0 ? env : undefined,
        };
      }
      registrations.push(mcpService.registerServer(config));
    }
  } catch (error) {
    for (const dispose of registrations) dispose();
    throw error;
  }

  return () => {
    for (const dispose of registrations) dispose();
  };
}
