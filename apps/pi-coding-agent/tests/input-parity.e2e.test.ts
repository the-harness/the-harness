import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

let temp: string;
let cliPath: string;
let extension: string;
let tuiLauncher: string;
const image = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQawzFihiGlgQAyGE9AedF4PwAAAAASUVORK5CYII=";

beforeAll(() => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  temp = mkdtempSync(join(artifacts, "pi-input-parity-"));
  cliPath = process.env.HARNESS_PI_TEST_CLI ?? join(temp, "dist", "cli.js");
  extension = join(temp, "provider.ts");
  tuiLauncher = join(temp, "tui.mjs");
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
  writeFileSync(tuiLauncher, `
    import { pathToFileURL } from "node:url";
    const cli = process.argv[2];
    process.argv = [process.execPath, cli, ...process.argv.slice(3)];
    Object.defineProperty(process.stdin, "isTTY", { value: true });
    Object.defineProperty(process.stdout, "isTTY", { value: true });
    await import(pathToFileURL(cli).href);
  `);
  writeFileSync(extension, `
    import { appendFileSync, existsSync } from "node:fs";
    import { join } from "node:path";
    import { setTimeout } from "node:timers/promises";
    import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
    export default function(pi) {
      const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      pi.registerProvider("input-fixture", {
        api: "input-fixture", baseUrl: "http://127.0.0.1:1", apiKey: "fixture-only",
        models: [["plain", 8], ["small", 4], ["large", 8], ["one-level", 8]].map(([id, size]) => ({
          id, name: id, input: ["text", "image"], reasoning: id === "one-level", cost,
          ...(id === "one-level" ? { thinkingLevelMap: {
            off: null, minimal: null, low: null, medium: null, high: "high", xhigh: null, max: null,
          } } : {}),
          contextWindow: 200000, maxTokens: 4096,
          inputLimits: { images: { resize: { maxWidth: size, maxHeight: size } } },
        })),
        streamSimple(model, context) {
          const user = context.messages.findLast(m => m.role === "user");
          appendFileSync(join(process.cwd(), "requests.jsonl"), JSON.stringify({ model: model.id, user }) + "\\n");
          const text = typeof user?.content === "string" ? user.content
            : (user?.content ?? []).filter(b => b.type === "text").map(b => b.text).join("");
          const stream = createAssistantMessageEventStream();
          void (async () => {
            while (text === "HOLD" && !existsSync(join(process.cwd(), "release"))) await setTimeout(10);
            const content = text === "BLOCKS"
              ? [{ type: "text", text: "  Alpha" }, { type: "text", text: "Beta  " }]
              : [{ type: "text", text: text === "BLANK" ? " \\n " : text }];
            const message = { role: "assistant", content, api: model.api,
              provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: "stop",
              usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0,
                totalTokens: 2, cost: { ...cost, total: 0 } } };
            stream.push({ type: "done", reason: "stop", message });
            stream.end();
          })();
          return stream;
        },
      });
    }
  `);
  if (!process.env.HARNESS_PI_TEST_CLI) {
    execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", join(temp, "dist")]);
  }
}, 60_000);

afterAll(() => rmSync(temp, { recursive: true, force: true }));

function fixture(model = "plain") {
  const cwd = mkdtempSync(join(temp, "case-"));
  const agentDir = join(cwd, "agent");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    quietStartup: true, compaction: { enabled: false }, retry: { enabled: false },
  }));
  const env = { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", PI_TELEMETRY: "0" };
  const args = ["--offline", "--approve", "--no-session", "--no-tools", "--no-mcp", "--no-extensions",
    "--no-context-files", "--no-skills", "--no-prompt-templates", "-e", extension,
    "--model", `input-fixture/${model}`];
  return { cwd, env, args, client: new RpcClient({ cliPath, cwd, env, args }) };
}

async function waitUntil(predicate: () => boolean, description: string) {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

it.each(["--print", "-p"])("accepts frontmatter immediately after %s while still parsing later options", { timeout: 20_000 }, (flag) => {
  const { cwd, env, args } = fixture();
  const prompt = "---\ntitle: fixture\n---\nSummarize this document.";
  const result = spawnSync(process.execPath, [cliPath, flag, prompt, ...args], {
    cwd, env, encoding: "utf8", timeout: 15_000,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe(prompt);
});

it("copies adjacent assistant blocks without added separators and stops at a blank completed reply", { timeout: 20_000 }, async () => {
  const { client } = fixture();
  try {
    await client.start();
    await client.promptAndWait("BLOCKS", undefined, 10_000);
    expect(await client.getLastAssistantText()).toBe("AlphaBeta");
    await client.promptAndWait("BLANK", undefined, 10_000);
    expect(await client.getLastAssistantText()).toBeUndefined();
  } finally {
    await client.stop();
  }
});

it.each([
  ["steer", "small", "large", 8],
  ["followUp", "small", "large", 8],
  ["steer", "large", "small", 4],
  ["followUp", "large", "small", 4],
] as const)("normalizes %s images at delivery after switching %s to %s", { timeout: 20_000 }, async (queue, from, to, width) => {
  const { client, cwd } = fixture(from);
  try {
    await client.start();
    expect(await client.prompt("HOLD")).toBe("started");
    await waitUntil(() => existsSync(join(cwd, "requests.jsonl")), "the first provider request");
    const queuedAt = Date.now();
    expect(await client[queue]("queued-image", [{ type: "image", mimeType: "image/png", data: image }])).toBe("queued");
    const enqueuedBy = Date.now();
    await client.setModel("input-fixture", to);
    const idle = client.waitForIdle(10_000);
    writeFileSync(join(cwd, "release"), "");
    await idle;
    const requests = readFileSync(join(cwd, "requests.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(requests).toHaveLength(2);
    expect(requests[1].model).toBe(to);
    const user = requests[1].user;
    expect(user.timestamp).toBeGreaterThanOrEqual(queuedAt);
    expect(user.timestamp).toBeLessThanOrEqual(enqueuedBy);
    const received = user.content.find((block: { type: string }) => block.type === "image");
    expect(Buffer.from(received.data, "base64").readUInt32BE(16)).toBe(width);
    if (width === 8) {
      expect(received.data).toBe(image);
      expect(user.content[0].text).toBe("queued-image");
    } else {
      expect(user.content[0].text).toContain("original 8x8, displayed at 4x4");
    }
  } finally {
    writeFileSync(join(cwd, "release"), "");
    await client.stop();
  }
});

it("shows the unsupported-thinking status when Shift+Tab is pressed for a non-reasoning model", { timeout: 20_000 }, async () => {
  const { cwd, env, args } = fixture();
  const child = spawn(process.execPath, [tuiLauncher, cliPath, ...args, "--tui-mode", "regular"], {
    cwd, env, stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  let stderr = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.once("exit", resolve));
  try {
    await waitUntil(() => output.includes("(input-fixture) plain"), `interactive startup: ${stderr}`);
    child.stdin.write("\x1b[Z");
    await waitUntil(() => output.includes("Current model does not support thinking"), `thinking status: ${stderr}`);
    expect(output).not.toContain("Thinking level: null");
    child.stdin.write("\x04");
    await exited;
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await exited;
  }
});

it("cycles the sole supported thinking level for a reasoning model", { timeout: 20_000 }, async () => {
  const { client } = fixture("one-level");
  try {
    await client.start();
    expect(await client.getAvailableThinkingLevels()).toEqual(["high"]);
    expect(await client.cycleThinkingLevel()).toEqual({ level: "high" });
  } finally {
    await client.stop();
  }
});
