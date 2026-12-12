import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

let temp: string;
let cli: string;
let extension: string;
const baseArgs = ["--offline", "--approve", "--no-session", "--no-mcp", "--no-tools", "--no-context-files", "--no-skills", "--no-prompt-templates", "--no-themes"];

beforeAll(() => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  temp = mkdtempSync(join(artifacts, "pi-cli-prompt-settings-"));
  cli = process.env.HARNESS_PI_TEST_CLI ?? join(temp, "dist", "cli.js");
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"), "junction");
  extension = join(temp, "probe.ts");
  writeFileSync(extension, `
    import { writeFileSync } from "node:fs";
    import { createAssistantMessageEventStream, getCurrentSystemMessage, getSystemMessageText } from "@earendil-works/pi-ai";
    export default function(pi) {
      if (process.env.RAW_LOGS) {
        process.stdout.write("RAW-STARTUP-LOG\\n");
        console.log("CONSOLE-STARTUP-LOG");
      }
      pi.registerCommand("inspect", { handler(_args, ctx) {
        if (process.env.RAW_LOGS) {
          process.stdout.write("RAW-RUNTIME-LOG\\n");
          console.log("CONSOLE-RUNTIME-LOG");
        }
        console.error("PROMPT:" + JSON.stringify(ctx.getSystemPrompt()));
      } });
      pi.registerCommand("reload-file", { async handler(_args, ctx) {
        writeFileSync(process.env.PROMPT_FILE, "AFTER_RELOAD");
        await ctx.reload();
      } });
      pi.on("session_start", (event, ctx) => {
        if (event.reason === "reload") console.error("PROMPT:" + JSON.stringify(ctx.getSystemPrompt()));
      });
      pi.registerProvider("cli-probe", {
        api: "cli-probe", baseUrl: "http://127.0.0.1:1", apiKey: "fixture-only",
        models: [{ id: "fixture", name: "Fixture", input: ["text"], reasoning: false,
          contextWindow: 200000, maxTokens: 1000,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
        streamSimple(model, context) {
          console.error("MODEL-PROMPT:" + JSON.stringify(context.systemPrompt ?? getSystemMessageText(getCurrentSystemMessage(context.messages))));
          const stream = createAssistantMessageEventStream();
          const message = { role: "assistant", content: [{ type: "text", text: "OK" }],
            api: model.api, provider: model.provider, model: model.id, stopReason: "stop",
            timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0,
              totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
          stream.push({ type: "done", reason: "stop", message });
          stream.end(); return stream;
        },
      });
    }
  `);
  if (!process.env.HARNESS_PI_TEST_CLI)
    execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "build", "--outDir", join(temp, "dist")]);
}, 60_000);

afterAll(() => rmSync(temp, { recursive: true, force: true }));

function fixture() {
  const cwd = mkdtempSync(join(temp, "case-"));
  const agent = join(cwd, "agent");
  mkdirSync(agent);
  return { cwd, agent };
}

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}, input = "") {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd, env: { ...process.env, HOME: cwd, PI_CODING_AGENT_DIR: join(cwd, "agent"), PI_OFFLINE: "1", ...env },
    input, encoding: "utf8", timeout: 15_000,
  });
}

function printArgs(...args: string[]) {
  return [...baseArgs, "--print", "-e", extension, "--model", "cli-probe/fixture", ...args];
}

function inspectedPrompt(stderr: string): string {
  const line = stderr.split("\n").find((line) => line.startsWith("PROMPT:"));
  expect(line).toBeDefined();
  return JSON.parse(line!.slice("PROMPT:".length));
}

for (const flag of ["--system-prompt", "--append-system-prompt"]) {
  it(`PI-001 warns and retains the input when ${flag} is unreadable`, () => {
    const { cwd } = fixture();
    const unreadable = join(cwd, "unreadable");
    mkdirSync(unreadable);
    const result = run(cwd, printArgs(flag, unreadable, "/inspect"));
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Warning: Could not read");
    expect(result.stderr).toContain(unreadable);
    expect(inspectedPrompt(result.stderr)).toContain(unreadable);
  });

  it(`PI-006 strips the UTF-8 BOM from ${flag} before sending it to the model`, () => {
    const { cwd } = fixture();
    const prompt = join(cwd, "prompt.txt");
    writeFileSync(prompt, "\ufeffBOM_MARKER");
    const result = run(cwd, printArgs(flag, prompt, "HELLO"));
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("OK");
    const modelPrompt = result.stderr.split("\n").find((line) => line.startsWith("MODEL-PROMPT:"));
    expect(modelPrompt).toContain("BOM_MARKER");
    expect(JSON.parse(modelPrompt!.slice("MODEL-PROMPT:".length))).not.toContain("\ufeff");
  });

  it(`PI-002 reads updated ${flag} files during reload`, () => {
    const { cwd } = fixture();
    const prompt = join(cwd, "prompt.txt");
    writeFileSync(prompt, "BEFORE_RELOAD");
    const result = run(cwd, printArgs(flag, prompt, "/reload-file"), { PROMPT_FILE: prompt });
    expect(result.status).toBe(0);
    expect(inspectedPrompt(result.stderr)).toContain("AFTER_RELOAD");
    expect(inspectedPrompt(result.stderr)).not.toContain("BEFORE_RELOAD");
  });
}

for (const mode of ["json", "rpc"]) {
  it(`PI-095 keeps startup and runtime extension output out of ${mode} stdout`, () => {
    const { cwd } = fixture();
    const input = mode === "rpc"
      ? '{"id":"inspect","type":"prompt","message":"/inspect"}\n{"id":"state","type":"get_state"}\n'
      : "";
    const result = run(cwd, [...baseArgs, "--mode", mode, "-e", extension, "--model", "cli-probe/fixture", ...(mode === "json" ? ["/inspect"] : [])], { RAW_LOGS: "1" }, input);
    expect(result.status).toBe(0);
    for (const marker of ["RAW-STARTUP-LOG", "RAW-RUNTIME-LOG", "CONSOLE-STARTUP-LOG", "CONSOLE-RUNTIME-LOG"])
      expect(result.stderr).toContain(marker);
    const lines = result.stdout.trim().split("\n");
    expect(lines.length).toBeGreaterThan(0);
    const records = lines.map((line) => JSON.parse(line));
    expect(records).toContainEqual(expect.objectContaining(mode === "rpc" ? { type: "response", command: "get_state", success: true } : { type: "session" }));
  });
}

for (const scope of ["global", "project"]) {
  it(`PI-099 reports the path and parse error for invalid ${scope} settings during help`, () => {
    const { cwd, agent } = fixture();
    const directory = scope === "global" ? agent : join(cwd, ".pi");
    mkdirSync(directory, { recursive: true });
    const path = join(directory, "settings.json");
    writeFileSync(path, '{"packages":]');
    const result = run(cwd, [...baseArgs, "--no-extensions", "--help"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("harness-pi [options]");
    expect(result.stderr).toContain(`Warning: Invalid settings file ${path}:`);
    expect(result.stderr).toMatch(/Unexpected token|not valid JSON/);
    expect(result.stderr.split("\n").filter((line) => line.includes(`Invalid settings file ${path}:`))).toHaveLength(1);
  });
}

it("PI-099 emits settings diagnostics on stderr during a JSON session", () => {
  const { cwd, agent } = fixture();
  const path = join(agent, "settings.json");
  writeFileSync(path, '{"packages":]');
  const result = run(cwd, [...printArgs("/inspect"), "--mode", "json"]);
  expect(result.status).toBe(0);
  expect(result.stderr).toContain(`Warning: Invalid settings file ${path}:`);
  expect(result.stderr.split("\n").filter((line) => line.includes(`Invalid settings file ${path}:`))).toHaveLength(1);
  expect(result.stdout.trim().split("\n").map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({ type: "session" }));
});

it("PI-100 applies the global HTTP proxy to package commands while retaining explicit environment values", () => {
  const { cwd, agent } = fixture();
  const npm = join(cwd, "fake-npm.mjs");
  const output = join(cwd, "proxy.json");
  writeFileSync(npm, `
    import { mkdirSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    const args = process.argv.slice(2);
    const target = join(args[args.indexOf("--prefix") + 1], "node_modules", "proxy-fixture");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "package.json"), JSON.stringify({ name: "proxy-fixture", version: "1.0.0", pi: { extensions: [] } }));
    writeFileSync(process.env.PROXY_OUTPUT, JSON.stringify({ HTTP_PROXY: process.env.HTTP_PROXY, HTTPS_PROXY: process.env.HTTPS_PROXY }));
  `);
  const proxy = "http://127.0.0.1:19381";
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ httpProxy: proxy, npmCommand: [process.execPath, npm] }));
  const cleanEnv = Object.fromEntries(["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"].map((key) => [key, undefined]));
  const args = ["install", "npm:proxy-fixture", "--approve", "--offline"];
  const result = run(cwd, args, { ...cleanEnv, PROXY_OUTPUT: output });
  expect(result.status).toBe(0);
  expect(JSON.parse(readFileSync(output, "utf8"))).toEqual({ HTTP_PROXY: proxy, HTTPS_PROXY: proxy });
  const explicit = "http://127.0.0.1:19382";
  const overridden = run(cwd, args, { ...cleanEnv, PROXY_OUTPUT: output, HTTP_PROXY: explicit });
  expect(overridden.status).toBe(0);
  expect(JSON.parse(readFileSync(output, "utf8"))).toEqual({ HTTP_PROXY: explicit, HTTPS_PROXY: proxy });
});
