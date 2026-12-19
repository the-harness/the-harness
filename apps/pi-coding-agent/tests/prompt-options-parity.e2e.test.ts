import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

let temp: string;
let cli: string;

beforeAll(() => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  temp = mkdtempSync(join(artifacts, "pi-prompt-parity-"));
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
  cli = process.env.HARNESS_PI_TEST_CLI ?? join(temp, "dist", "cli.js");
  if (!process.env.HARNESS_PI_TEST_CLI) {
    execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", join(temp, "dist")]);
  }
}, 60_000);

afterAll(() => rmSync(temp, { recursive: true, force: true }));

async function fixture(run: (client: RpcClient, records: () => any[]) => Promise<void>) {
  const cwd = mkdtempSync(join(temp, "case-"));
  const agentDir = join(cwd, "agent");
  const log = join(cwd, "records.jsonl");
  const extension = join(cwd, "fixture.mjs");
  const template = join(cwd, "skill:missing.md");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    retry: { enabled: false }, compaction: { enabled: false },
  }));
  writeFileSync(template, "TEMPLATE:$1");
  writeFileSync(extension, `
    import { appendFileSync } from "node:fs";
    import { createAssistantMessageEventStream, getCurrentSystemMessage,
      getSystemMessageText, getCurrentTools } from "@earendil-works/pi-ai";
    export default function(pi) {
      const record = (value) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + "\\n");
      let baseline;
      pi.registerCommand("mutate", { handler(_args, ctx) {
        baseline = ctx.getSystemPromptOptions();
        baseline.sections.audit_rule = "MUTATED_BASELINE_MARKER";
        record({ kind: "mutation", same: baseline === ctx.getSystemPromptOptions(),
          seen: ctx.getSystemPrompt().includes("MUTATED_BASELINE_MARKER") });
      } });
      pi.registerCommand("inspect-options", { handler(_args, ctx) {
        record({ kind: "options", same: baseline === ctx.getSystemPromptOptions(),
          rule: ctx.getSystemPromptOptions().sections.audit_rule });
      } });
      pi.registerTool({
        name: "metadata_tool", label: "Metadata", description: "Metadata fixture",
        promptSnippet: "CUSTOM_TOOL_SNIPPET", promptGuidelines: ["CUSTOM_TOOL_GUIDELINE"],
        parameters: { type: "object", properties: {} },
        async execute() { return { content: [{ type: "text", text: "ok" }], details: {} }; },
      });
      pi.on("session_start", () => pi.setActiveTools(["read"]));
      pi.on("before_agent_start", (event) => {
        if (event.prompt === "ACTIVATE") event.systemPromptOptions.selectedTools = ["write", "metadata_tool"];
      });
      pi.registerProvider("prompt-fixture", {
        baseUrl: "http://127.0.0.1:1", api: "prompt-fixture-api", apiKey: "fixture-only",
        models: [{ id: "fixture", name: "Fixture", input: ["text"], reasoning: false,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 100000, maxTokens: 1000 }],
        streamSimple(model, context) {
          record({ kind: "request", system: context.systemPrompt ??
            getSystemMessageText(getCurrentSystemMessage(context.messages)),
            tools: (context.tools ?? getCurrentTools(context.messages)).map(({ name }) => name),
            active: pi.getActiveTools(),
            user: context.messages.filter(({ role }) => role === "user").at(-1) });
          const stream = createAssistantMessageEventStream();
          const message = { role: "assistant", content: [{ type: "text", text: "ok" }],
            api: model.api, provider: model.provider, model: model.id, stopReason: "stop",
            timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0,
              totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
          stream.push({ type: "done", reason: "stop", message });
          stream.end(); return stream;
        },
      });
    }
  `);
  const client = new RpcClient({
    cliPath: cli,
    cwd,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
    args: ["--no-session", "--no-approve", "--no-mcp", "--no-context-files", "--no-skills",
      "--no-prompt-templates", "--no-themes", "-e", extension, "--prompt-template", template,
      "--provider", "prompt-fixture", "--model", "fixture"],
  });
  try {
    await client.start();
    await run(client, () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)));
  } finally {
    await client.stop();
  }
}

it("PI-003 preserves mutable base prompt options across commands and requests", { timeout: 30_000 }, async () => {
  await fixture(async (client, records) => {
    expect(await client.prompt("/mutate")).toBe("handled");
    expect(records()).toContainEqual({ kind: "mutation", same: true, seen: true });
    await Promise.all([client.waitForIdle(15_000), client.prompt("INSPECT")]);
    expect(records().find(({ kind }) => kind === "request").system).toContain("MUTATED_BASELINE_MARKER");
    expect(await client.prompt("/inspect-options")).toBe("handled");
    expect(records()).toContainEqual({ kind: "options", same: true, rule: "MUTATED_BASELINE_MARKER" });
  });
});

it("PI-004 includes newly activated builtin and extension tool metadata in the first request", { timeout: 30_000 }, async () => {
  await fixture(async (client, records) => {
    await Promise.all([client.waitForIdle(15_000), client.prompt("ACTIVATE")]);
    const request = records().find(({ kind }) => kind === "request");
    expect(request.active).toEqual(["write", "metadata_tool"]);
    expect(request.system).toContain("write: Create or overwrite files");
    expect(request.system).toContain("Use write only for new files or complete rewrites.");
    expect(request.system).toContain("CUSTOM_TOOL_SNIPPET");
    expect(request.system).toContain("CUSTOM_TOOL_GUIDELINE");
  });
});

it("PI-005 expands a prompt template when the matching skill is unknown", { timeout: 30_000 }, async () => {
  await fixture(async (client, records) => {
    await Promise.all([client.waitForIdle(15_000), client.prompt("/skill:missing value")]);
    const request = records().find(({ kind }) => kind === "request");
    expect(request.user.content).toContainEqual({ type: "text", text: "TEMPLATE:value" });
  });
});
