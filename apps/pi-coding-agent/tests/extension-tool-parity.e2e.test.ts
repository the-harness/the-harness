import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

const root = fileURLToPath(new URL("../../../", import.meta.url));
let temp: string;
let cli: string;

beforeAll(() => {
  const artifacts = join(root, "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  temp = mkdtempSync(join(artifacts, "pi-extension-tool-parity-"));
  symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(temp, "node_modules"));
  cli = process.env.HARNESS_PI_TEST_CLI ?? join(temp, "dist", "cli.js");
  if (!process.env.HARNESS_PI_TEST_CLI) {
    execFileSync("pnpm", ["--filter", "@harness/pi-coding-agent-cli", "exec", "vp", "build", "--outDir", join(temp, "dist")], { cwd: root });
  }
  writeFileSync(join(temp, "extension.ts"), extension);
  writeFileSync(join(temp, "input.txt"), "CANCELLED_READ_MARKER");
}, 60_000);

afterAll(() => {
  if (temp) rmSync(temp, { recursive: true, force: true });
});

function run(scenario: string, prompt = "go"): Record<string, unknown>[] {
  const dir = mkdtempSync(join(temp, scenario + "-"));
  const agentDir = join(dir, "agent");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    retry: { enabled: false }, compaction: { enabled: false },
  }));
  const log = join(dir, "probe.jsonl");
  const edit = join(dir, "edit.txt");
  writeFileSync(edit, scenario === "edit-fuzzy" ? "\uFEFFconst greeting = “hello”;  \r\nkeep\n" : scenario === "edit-ambiguous" ? "before before" : scenario.startsWith("edit-") || scenario === "cancel-edit" ? "before\nother\n" : "before");
  execFileSync(process.execPath, [
    cli, "--offline", "--no-session", "--no-mcp", "--no-context-files", "--no-skills",
    "--no-themes", "--approve", "--provider", "extension-parity", "--model", "fixture",
    "-e", join(temp, "extension.ts"), "-p", prompt,
  ], { cwd: temp, timeout: 15_000, env: {
    ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agentDir,
    PI_PARITY_CASE: scenario, PI_PARITY_LOG: log, PI_PARITY_READ: join(temp, "input.txt"), PI_PARITY_EDIT: edit,
  } });
  return readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
}

it("forwards signals to extension tools and cancels both nested tool entry points", () => {
  expect(run("signals")).toContainEqual({ parameterSignal: true, contextSignal: true });
  const rows = run("nested");
  expect(rows).toContainEqual({ nestedError: true, directError: true });
  expect(rows.some(row => JSON.stringify(row).includes("CANCELLED_READ_MARKER"))).toBe(false);
});

it("prepares extension arguments once before validating and coercing the schema", () => {
  expect(run("prepare")).toContainEqual({ value: 42, preparations: 1 });
  expect(run("coerce")).toContainEqual({ value: 42, preparations: 0 });
});

it("prepares native edit compatibility arguments before tool_call validation", () => {
  expect(run("native-edit")).toContainEqual({ nativeError: false, nativeText: "after" });
});

it("uses Pi fuzzy matching and returns the diff needed by its single-edit renderer", () => {
  const rows = run("edit-fuzzy");
  expect(rows).toContainEqual({ previewAgrees: true });
  expect(rows).toContainEqual({ editError: false, text: "\uFEFFconst greeting = 'hi';\r\nkeep\n", hasDiff: true, hasPatch: true });
});

it("preserves Pi multiple-edit results and rejects ambiguous, overlapping, and missing edits once", () => {
  const multiple = run("edit-multiple");
  expect(multiple).toContainEqual({ previewAgrees: true });
  expect(multiple).toContainEqual({ editError: false, text: "after\nOTHER\n", hasDiff: true, hasPatch: true });
  for (const scenario of ["edit-ambiguous", "edit-overlap", "edit-missing"]) {
    const rows = run(scenario);
    expect(rows).toContainEqual({ previewAgrees: true });
    expect(rows.filter(row => "editError" in row)).toEqual([{
      editError: true,
      text: scenario === "edit-ambiguous" ? "before before" : "before\nother\n",
      hasDiff: false,
      hasPatch: false,
    }]);
  }
});

it("cancels CLI edit before it can change the configured workspace file", () => {
  expect(run("cancel-edit")).toContainEqual({ cancelledEdit: true, text: "before\nother\n" });
});

it("rejects an extension model without configured authentication", () => {
  expect(run("auth", "/probe")).toContainEqual({ accepted: false, provider: "extension-parity" });
});

it("reloads an extension with tools without registering the old loadout again", () => {
  expect(run("reload", "/probe")).toContainEqual({ reloaded: true });
});

it("removes stale structured output when a tool_result hook replaces its text", () => {
  expect(run("structured")).toContainEqual({ content: "NEW", structuredContent: null });
});

const extension = String.raw`
import { appendFileSync, readFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { relative } from "node:path";
const { computeEditsDiff } = await import(new URL("core/tools/edit-diff.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href);
const scenario = process.env.PI_PARITY_CASE;
const log = value => appendFileSync(process.env.PI_PARITY_LOG, JSON.stringify(value) + "\n");
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
export default function(pi) {
  let preparations = 0;
  let preview;
  pi.on("tool_call", async event => {
    if (scenario.startsWith("edit-") && event.toolName === "edit") {
      preview = await computeEditsDiff(event.input.path, event.input.edits, process.cwd());
    }
  });
  pi.on("tool_result", event => {
    if (scenario.startsWith("edit-") && event.toolName === "edit") {
      log({ previewAgrees: event.isError ? preview?.error === event.content[0]?.text : preview?.diff === event.details?.diff });
    }
  });
  pi.registerProvider("extension-parity", {
    api: "extension-parity-stream", baseUrl: "http://127.0.0.1:1", apiKey: "fixture-only",
    models: [{ id: "fixture", name: "Fixture", input: ["text"], reasoning: false,
      contextWindow: 20000, maxTokens: 1000, cost }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const last = context.messages.at(-1);
      if (scenario.startsWith("edit-") && last?.role === "toolResult") {
        log({ editError: last.isError, text: readFileSync(process.env.PI_PARITY_EDIT, "utf8"), hasDiff: typeof last.details?.diff === "string", hasPatch: typeof last.details?.patch === "string" });
      }
      if (scenario === "native-edit" && last?.role === "toolResult") {
        log({ nativeError: last.isError, nativeText: readFileSync(process.env.PI_PARITY_EDIT, "utf8") });
      }
      const message = { role: "assistant", content: [{ type: "text", text: "DONE" }],
        api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost } };
      if (last?.role === "user") {
        const edits = scenario === "edit-fuzzy" ? { oldText: 'const greeting = "hello";', newText: "const greeting = 'hi';" }
          : scenario === "edit-multiple" ? [{ oldText: "before", newText: "after" }, { oldText: "other", newText: "OTHER" }]
          : scenario === "edit-overlap" ? [{ oldText: "before", newText: "after" }, { oldText: "fore", newText: "FORE" }]
          : [{ oldText: scenario === "edit-missing" ? "missing" : "before", newText: "after" }];
        const calls = scenario.startsWith("edit-") ? [{ id: scenario, name: "edit", arguments: { path: relative(process.cwd(), process.env.PI_PARITY_EDIT), edits } }]
          : scenario === "native-edit" ? [{ id: "native-edit", name: "edit", arguments: { path: process.env.PI_PARITY_EDIT, oldText: "before", newText: "after" } }]
          : [{ id: "probe", name: "parity_probe", arguments: scenario === "prepare" ? { raw: "42" } : scenario === "coerce" ? { value: "42" } : {} }];
        message.content = calls.map(call => ({ type: "toolCall", ...call }));
        message.stopReason = "toolUse";
      }
      stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
      return stream;
    },
  });
  pi.registerTool({ name: "parity_probe", label: "Parity probe", description: "Parity probe",
    parameters: ["prepare", "coerce"].includes(scenario)
      ? { type: "object", properties: { value: { type: "number" } }, required: ["value"] }
      : { type: "object", properties: {} },
    prepareArguments: scenario === "prepare" ? raw => { preparations++; return { value: Number(raw.raw) }; } : undefined,
    async execute(_id, args, signal, _update, ctx) {
      if (scenario === "cancel-edit") {
        const result = await ctx.executeTool("edit", { path: relative(process.cwd(), process.env.PI_PARITY_EDIT), oldText: "before", newText: "after" }, { signal: AbortSignal.abort() });
        log({ cancelledEdit: result.isError, text: readFileSync(process.env.PI_PARITY_EDIT, "utf8") });
      }
      if (scenario === "signals") log({ parameterSignal: signal instanceof AbortSignal, contextSignal: ctx.signal instanceof AbortSignal });
      if (["prepare", "coerce"].includes(scenario)) log({ value: args.value, preparations });
      if (scenario === "nested") {
        const cancelled = AbortSignal.abort();
        const nested = await ctx.executeTool("read", { path: process.env.PI_PARITY_READ }, { signal: cancelled });
        const direct = await ctx.tools.find(tool => tool.name === "read").execute("direct", { path: process.env.PI_PARITY_READ }, cancelled);
        log({ nestedError: nested.isError, directError: direct.isError });
        log({ nestedText: nested.result.content[0]?.text, directText: direct.content[0]?.text });
      }
      return { content: [{ type: "text", text: "OLD" }], details: {}, structuredContent: { old: true } };
    },
  });
  pi.on("tool_result", () => scenario === "structured" ? { content: [{ type: "text", text: "NEW" }] } : undefined);
  pi.on("tool_execution_end", event => {
    if (scenario === "structured") log({ content: event.result.content[0]?.text, structuredContent: event.result.structuredContent ?? null });
  });
  pi.registerCommand("probe", { handler: async (_args, ctx) => {
    if (scenario === "reload") { await ctx.reload(); log({ reloaded: true }); }
    if (scenario === "auth") {
      pi.registerProvider("extension-parity-no-auth", { api: "openai-completions", baseUrl: "http://127.0.0.1:1", models: [
        { id: "no-auth", name: "No auth", input: ["text"], reasoning: false, contextWindow: 20000, maxTokens: 1000, cost },
      ] });
      const accepted = await pi.setModel(ctx.modelRegistry.find("extension-parity-no-auth", "no-auth"));
      log({ accepted, provider: ctx.model?.provider });
    }
  } });
}
`;
