import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RpcClient, type JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

let temp: string;
let cliPath: string;
let extension: string;

beforeAll(() => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  temp = mkdtempSync(join(artifacts, "pi-startup-readiness-"));
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
  const build = join(temp, "dist");
  cliPath = process.env.HARNESS_PI_CLI_PATH ?? join(build, "cli.js");
  extension = join(temp, "provider.ts");
  writeFileSync(extension, `
    import { appendFileSync } from "node:fs";
    import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
    export default function(pi) {
      pi.registerCommand("ready-go", { handler: (args, ctx) => ctx.navigateTree(args.trim()) });
      pi.registerCommand("ready-summary", {
        handler: (args, ctx) => ctx.navigateTree(args.trim(), { summarize: true }),
      });
      pi.on("session_before_tree", (event) => event.preparation.userWantsSummary
        ? { summary: { summary: "READINESS-SUMMARY", details: {} } } : undefined);
      const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      pi.registerProvider("readiness", {
        api: "readiness", baseUrl: "http://127.0.0.1:1", apiKey: "fixture-only",
        models: [{ id: "local", name: "Local", input: ["text"], reasoning: false,
          contextWindow: 100000, maxTokens: 1000, cost }],
        streamSimple(model, context) {
          appendFileSync(process.env.READINESS_WIRE, JSON.stringify(context.messages) + "\\n");
          const user = context.messages.findLast((message) => message.role === "user");
          const text = typeof user?.content === "string" ? user.content
            : user?.content.filter((block) => block.type === "text").map((block) => block.text).join("") ?? "";
          const stream = createAssistantMessageEventStream();
          const message = { role: "assistant", provider: model.provider, api: model.api,
            model: model.id, content: [{ type: "text", text }], timestamp: Date.now(),
            stopReason: "stop", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0,
              totalTokens: 2, cost: { ...cost, total: 0 } } };
          stream.push({ type: "done", reason: "stop", message });
          stream.end();
          return stream;
        },
      });
    }
  `);
  if (!process.env.HARNESS_PI_CLI_PATH) {
    execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", build]);
  }
}, 60_000);

afterAll(() => rmSync(temp, { recursive: true, force: true }));

function fixture() {
  const cwd = mkdtempSync(join(temp, "case-"));
  const agent = join(cwd, "agent");
  const wire = join(cwd, "requests.jsonl");
  mkdirSync(agent);
  writeFileSync(join(agent, "settings.json"), JSON.stringify({
    compaction: { enabled: false }, retry: { enabled: false },
  }));
  const env = { ...process.env, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_TELEMETRY: "0", READINESS_WIRE: wire };
  const args = ["--offline", "--approve", "--no-mcp", "--no-tools", "--no-context-files",
    "--no-skills", "--no-prompt-templates", "--session-dir", join(cwd, "sessions"),
    "-e", extension, "--model", "readiness/local"];
  const client = new RpcClient({ cliPath, cwd, env, args });
  const errors: JsonAgentSessionEvent[] = [];
  client.onEvent((event) => { if (event.type === "extension_error") errors.push(event); });
  return {
    cwd, env, args, client, errors,
    lastRequest: () => readFileSync(wire, "utf8").trimEnd().split("\n").at(-1)!,
  };
}

async function turn(client: RpcClient, message: string) {
  await client.promptAndWait(message, undefined, 15_000);
  expect(await client.getLastAssistantText()).toBe(message);
}

it("PI-089/PI-091 builds and runs a normal CLI request through the session model provider", { timeout: 20_000 }, () => {
  const { cwd, env, args } = fixture();
  const result = spawnSync(process.execPath, [cliPath, ...args, "--no-session", "--print", "HELLO"], {
    cwd, env, encoding: "utf8", timeout: 15_000,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("HELLO");
});

it("PI-090 initializes tree cuts, checkpoint branches, and message forks before using their history", { timeout: 45_000 }, async () => {
  const { client, errors, lastRequest } = fixture();
  try {
    await client.start();
    await turn(client, "FIRST");
    await turn(client, "SECOND");
    const { entries } = await client.getEntries();
    const second = entries.findLast((entry) => entry.type === "message" && entry.message.role === "user");
    const previousLeaf = entries.findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
    if (!second || !previousLeaf) throw new Error("Expected two completed turns");
    expect(await client.prompt(`/ready-go ${second.id}`)).toBe("handled");
    await turn(client, "THIRD");
    expect(lastRequest()).toContain("FIRST");
    expect(lastRequest()).not.toContain("SECOND");
    expect(await client.prompt(`/ready-go ${previousLeaf.id}`)).toBe("handled");
    await turn(client, "FOURTH");
    expect(lastRequest()).toContain("SECOND");
    expect(lastRequest()).not.toContain("THIRD");
    expect(await client.fork(second.id)).toMatchObject({ cancelled: false, text: "SECOND" });
    await turn(client, "FIFTH");
    expect(lastRequest()).toContain("FIRST");
    expect(lastRequest()).not.toContain("SECOND");
    expect(lastRequest()).not.toContain("FOURTH");
    expect(errors).toEqual([]);
  } finally {
    await client.stop();
  }
});

it("PI-090 initializes summary branches before writing their pending state and switching context", { timeout: 30_000 }, async () => {
  const { client, errors, lastRequest } = fixture();
  try {
    await client.start();
    await turn(client, "FIRST");
    const { entries } = await client.getEntries();
    const target = entries.findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
    if (!target) throw new Error("Expected a completed first turn");
    await turn(client, "SECOND");
    expect(await client.prompt(`/ready-summary ${target.id}`)).toBe("handled");
    await turn(client, "AFTER");
    expect(lastRequest()).toContain("READINESS-SUMMARY");
    expect(lastRequest()).not.toContain("SECOND");
    expect((await client.getEntries()).entries).toContainEqual(expect.objectContaining({
      type: "branch_summary", summary: "READINESS-SUMMARY",
    }));
    expect(errors).toEqual([]);
  } finally {
    await client.stop();
  }
});
