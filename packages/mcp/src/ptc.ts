import { defineSetup, inject } from "@harness/di";
import { ImageBlock, TextBlock, type ContentBlock } from "@harness/llm";
import { type PtcExecutionContext } from "@harness/ptc-namespaces";
import { normalizeJsIdentifier, renderJsonSchemaToTs } from "@harness/ptc-namespaces/schema";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";
import { McpService } from "./index.ts";

const MCP_INLINE_BUDGET_CHARS = 8_000;

function extractText(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is TextBlock => b instanceof TextBlock)
    .map((b) => b.text)
    .join("\n");
}

function formatMcpBlocks(blocks: readonly ContentBlock[]): unknown {
  const images = blocks.filter(
    (b): b is ImageBlock => b instanceof ImageBlock && typeof b.data === "string",
  );
  const text = extractText(blocks);
  if (images.length > 0) {
    const imgBlocks = images.map((img) => ({
      type: "image" as const,
      data: img.data!,
      mimeType: img.mimeType,
    }));
    if (imgBlocks.length === 1 && text.trim().length === 0) {
      return imgBlocks[0]!;
    }
    return { text, images: imgBlocks };
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function renderMcpDeclarations(tools: McpService["tools"]["value"]): string {
  if (tools.length === 0) {
    return "declare namespace Mcp {}";
  }
  const byServer = new Map<string, (typeof tools)[number][]>();
  for (const t of tools) {
    const list = byServer.get(t.serverId) ?? [];
    list.push(t);
    byServer.set(t.serverId, list);
  }

  const serverBlocks: string[] = [];
  for (const [serverId, serverTools] of byServer) {
    const serverKey = normalizeJsIdentifier(serverId);
    const fnLines = serverTools.map((t) => {
      const toolKey = normalizeJsIdentifier(t.rawName);
      const schema = (t.inputSchema ?? {}) as Record<string, unknown>;
      const opt = !Array.isArray(schema.required) || schema.required.length === 0 ? "?" : "";
      const doc = t.description ? `    /** ${t.description.replace(/\*\//g, "* /")} */\n` : "";
      return `${doc}    function ${toolKey}(args${opt}: ${renderJsonSchemaToTs(schema)}): Promise<unknown>;`;
    });
    serverBlocks.push(`  namespace ${serverKey} {\n${fnLines.join("\n")}\n  }`);
  }

  const full = `declare namespace Mcp {\n${serverBlocks.join("\n")}\n}`;
  if (full.length <= MCP_INLINE_BUDGET_CHARS) {
    return full;
  }

  const serverNames = [...byServer.keys()].map((s) => normalizeJsIdentifier(s)).join(", ");
  return [
    "declare namespace Mcp {",
    `  // Connected servers (${tools.length} tools total): ${serverNames}`,
    "  function searchTools(query: string, limit?: number): { server: string; tool: string; description: string }[];",
    "  function describeTool(server: string, tool: string): string;",
    "}",
  ].join("\n");
}

export const useMcpPtcNamespace = defineSetup(() => {
  const mcp = inject(McpService);

  usePtcNamespace({
    name: "Mcp",
    description: "Invoke connected MCP server tools",
    declarations: () => renderMcpDeclarations(mcp.tools.value),
    create: (ctx: PtcExecutionContext) => {
      const invokeMcp = async (
        serverId: string,
        rawName: string,
        qualifiedName: string,
        args?: Record<string, unknown>,
      ) => {
        try {
          const blocks = await mcp.hooks.beforeToolCall.run(
            {
              serverId,
              rawName,
              qualifiedName,
              args: args ?? {},
              signal: ctx.signal,
            },
            (input) => mcp.callTool(input.serverId, input.rawName, input.args, input.signal),
          );
          ctx.log({ type: "info", op: `${serverId}.${rawName}`, blocks: [] });
          return formatMcpBlocks(blocks as readonly ContentBlock[]);
        } catch (err) {
          ctx.log({
            type: "error",
            op: `${serverId}.${rawName}`,
            blocks: [TextBlock.create({ text: err instanceof Error ? err.message : String(err) })],
          });
          throw err;
        }
      };

      const api: Record<string, unknown> = {
        searchTools(query: string, limit = 10) {
          const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
          const scored = mcp.tools.value
            .map((t) => {
              const hay = `${t.serverId} ${t.rawName} ${t.description ?? ""}`.toLowerCase();
              const score = terms.reduce((acc, term) => acc + (hay.includes(term) ? 1 : 0), 0);
              return { t, score };
            })
            .filter((x) => terms.length === 0 || x.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);
          return scored.map(({ t }) => ({
            server: t.serverId,
            tool: t.rawName,
            description: t.description ?? "",
          }));
        },
        describeTool(server: string, tool: string) {
          const found = mcp.tools.value.find(
            (t) =>
              (t.serverId === server || normalizeJsIdentifier(t.serverId) === server) &&
              (t.rawName === tool || normalizeJsIdentifier(t.rawName) === tool),
          );
          if (!found) {
            throw new Error(`Unknown MCP tool: ${server}.${tool}`);
          }
          const schema = (found.inputSchema ?? {}) as Record<string, unknown>;
          const opt = !Array.isArray(schema.required) || schema.required.length === 0 ? "?" : "";
          const doc = found.description ? `// ${found.description}\n` : "";
          return `${doc}Mcp.${normalizeJsIdentifier(found.serverId)}.${normalizeJsIdentifier(found.rawName)}(args${opt}: ${renderJsonSchemaToTs(schema)}): Promise<unknown>`;
        },
      };

      for (const t of mcp.tools.value) {
        const serverKey = normalizeJsIdentifier(t.serverId);
        const toolKey = normalizeJsIdentifier(t.rawName);
        if (!api[serverKey] || typeof api[serverKey] !== "object") {
          api[serverKey] = {};
        }
        (api[serverKey] as Record<string, unknown>)[toolKey] = (args?: Record<string, unknown>) =>
          invokeMcp(t.serverId, t.rawName, t.qualifiedName, args);
      }
      return api;
    },
  });
});
