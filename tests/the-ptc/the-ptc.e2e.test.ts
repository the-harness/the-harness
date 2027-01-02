import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type AgentPresetModule = typeof import("../../packages/agent-preset/src/index.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type LlmToolUpdateModule = typeof import("../../packages/llm-tool-update/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type ScratchWorkspaceModule = typeof import("../../packages/scratch-workspace/src/index.ts");
type SessionDigestModule = typeof import("../../packages/session-digest/src/index.ts");
type SessionManagerModule = typeof import("../../packages/session-manager/src/index.ts");
type SessionRuntimeModule = typeof import("../../packages/session-runtime/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type PtcNamespacesSetupsModule = typeof import("../../packages/ptc-namespaces/src/setups.ts");
type ThePtcModule = typeof import("../../packages/the-ptc/src/index.ts");
type ThePtcSetupsModule = typeof import("../../packages/the-ptc/src/setups.ts");
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");
type WebScopeModule = typeof import("../../apps/web/src/server/scope.ts");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let agentPreset: AgentPresetModule;
let contextMod: ContextModule;
let di: DiModule;
let llm: LlmModule;
let llmToolUpdate: LlmToolUpdateModule;
let mockLlm: MockLlmModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let scratchMod: ScratchWorkspaceModule;
let digestMod: SessionDigestModule;
let sessionsMod: SessionManagerModule;
let sessionRuntimeMod: SessionRuntimeModule;
let sqliteMod: SqliteModule;
let ptcNamespacesSetups: PtcNamespacesSetupsModule;
let thePtc: ThePtcModule;
let thePtcSetups: ThePtcSetupsModule;
let toolCallMod: ToolCallModule;
let webMod: WebScopeModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    agentLoop,
    agentPreset,
    contextMod,
    di,
    llm,
    llmToolUpdate,
    mockLlm,
    modelProvider,
    modelSelection,
    scratchMod,
    digestMod,
    sessionsMod,
    sessionRuntimeMod,
    sqliteMod,
    ptcNamespacesSetups,
    thePtc,
    thePtcSetups,
    toolCallMod,
    webMod,
  ] = await Promise.all([
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<AgentPresetModule>("/packages/agent-preset/src/index.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<LlmToolUpdateModule>("/packages/llm-tool-update/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
    harness.load<ScratchWorkspaceModule>("/packages/scratch-workspace/src/index.ts"),
    harness.load<SessionDigestModule>("/packages/session-digest/src/index.ts"),
    harness.load<SessionManagerModule>("/packages/session-manager/src/index.ts"),
    harness.load<SessionRuntimeModule>("/packages/session-runtime/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    harness.load<PtcNamespacesSetupsModule>("/packages/ptc-namespaces/src/setups.ts"),
    harness.load<ThePtcModule>("/packages/the-ptc/src/index.ts"),
    harness.load<ThePtcSetupsModule>("/packages/the-ptc/src/setups.ts"),
    harness.load<ToolCallModule>("/packages/tool-call/src/index.ts"),
    harness.load<WebScopeModule>("/apps/web/src/server/scope.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

function extractText(msg: InstanceType<LlmModule["ToolResultMessage"]>): string {
  return msg.content
    .filter((b): b is InstanceType<LlmModule["TextBlock"]> => b instanceof llm.TextBlock)
    .map((b) => b.text)
    .join("\n");
}

function formatRunCode(code: string, description = "test", timeout?: number): string {
  const pragma = timeout !== undefined ? { description, timeout } : { description };
  return `// @run_code: ${JSON.stringify(pragma)}\n${code}`;
}

describe("the-ptc e2e", () => {
  it("runs stateless JS with pragma format, blocks eval/globalThis overwrites, cleans Function.toString, and exposes safe Web globals", async () => {
    const scope = di.Scope.createRoot({ id: "the-ptc-basic" });
    scope.provideAll([toolCallMod.ToolCallService]);
    scope.setup(() => {
      thePtcSetups.usePtcServices();
      ptcNamespacesSetups.usePtcNamespace({
        name: "Demo",
        declarations: "declare const Demo: { ping(x: string): Promise<string>; };",
        create: () => ({
          async ping(x: string) {
            return `pong:${x}`;
          },
        }),
      });
      ptcNamespacesSetups.usePtcNamespace({
        name: "Dynamic",
        declarations: "declare const Dynamic: Record<string, (x: string) => string>;",
        create: () =>
          new Proxy(
            {},
            {
              get(_target, prop) {
                return (x: string) => `${String(prop)}:${x}`;
              },
            },
          ),
      });
      thePtcSetups.useRunCodeTool();
    });
    await scope.ready();

    try {
      const toolCall = scope.get(toolCallMod.ToolCallService);
      const invoke = async (code: string, description = "test") => {
        const [res] = await toolCall.execute([
          llm.ToolCallBlock.create({
            id: "c1" as any,
            name: "run_code",
            arguments: formatRunCode(code, description),
          }),
        ]);
        return res!;
      };

      // 1. Basic top-level await + inspect()
      const r1 = await invoke(
        `const val = await Demo.ping("hi");\nconst x = 42;\ninspect(val, { x });`,
        "Ping demo",
      );
      expect(r1.isError).toBe(false);
      expect(extractText(r1)).toContain("pong:hi { x: 42 }");

      // 2. Also accepts { input: "..." } wrapper (non-OpenAI compatibility)
      const [rWrapped] = await toolCall.execute([
        llm.ToolCallBlock.create({
          id: "c-wrap" as any,
          name: "run_code",
          arguments: JSON.stringify({ input: formatRunCode(`inspect("wrapped-ok");`, "Wrapped") }),
        }),
      ]);
      expect(rWrapped!.isError).toBe(false);
      expect(extractText(rWrapped!)).toContain("wrapped-ok");

      // 3. Stateless across calls (x does not leak)
      const r2 = await invoke(`inspect(typeof x);`, "Check statelessness");
      expect(r2.isError).toBe(false);
      expect(extractText(r2)).toContain("undefined");

      // 4. Rejects top-level return, import, direct & globalThis.<reserved> overwrite
      const r3 = await invoke(`return 123;`, "Top-level return");
      expect(r3.isError).toBe(true);
      expect(extractText(r3)).toMatch(/Illegal return statement|Top-level return is not allowed/);

      const r4 = await invoke(`import fs from "node:fs";`, "Import statement");
      expect(r4.isError).toBe(true);
      expect(extractText(r4)).toContain("import/export");

      const r5 = await invoke(`Demo = {};`, "Overwrite namespace");
      expect(r5.isError).toBe(true);
      expect(extractText(r5)).toContain("reserved global 'Demo'");

      const rGlobalDot = await invoke(`globalThis.Demo = {};`, "Overwrite globalThis.Demo");
      expect(rGlobalDot.isError).toBe(true);
      expect(extractText(rGlobalDot)).toContain("globalThis.Demo");

      const rGlobalBracket = await invoke(
        `globalThis["inspect"] = () => {};`,
        "Overwrite globalThis['inspect']",
      );
      expect(rGlobalBracket.isError).toBe(true);
      expect(extractText(rGlobalBracket)).toContain("globalThis.inspect");

      // 5. Blocks eval / new Function and supports Proxy-backed namespaces
      const r6 = await invoke(
        `let evalBlocked = false, fnBlocked = false;\ntry { eval("1+1"); } catch { evalBlocked = true; }\ntry { new Function("return 1")(); } catch { fnBlocked = true; }\ninspect({ evalBlocked, fnBlocked, dyn: Dynamic.hello("world") });`,
        "Codegen & Proxy namespace check",
      );
      expect(r6.isError).toBe(false);
      expect(extractText(r6)).toContain('evalBlocked: true, fnBlocked: true, dyn: \'hello:world\'');

      // 6. Function.prototype.toString strips __ptcStep();
      const r7 = await invoke(
        `function sample() { while (false) {} }\ninspect(sample.toString());`,
        "Function toString check",
      );
      expect(r7.isError).toBe(false);
      const fnText = extractText(r7);
      expect(fnText).toContain("function sample()");
      expect(fnText).not.toContain("__ptcStep");

      // 7. Web/JS standard globals work
      const r8 = await invoke(
        `const u = new URL("https://example.com/a?x=1");\nu.searchParams.set("y", "2");\nconst enc = new TextEncoder().encode("hi");\nconst dec = new TextDecoder().decode(enc);\nconst b = btoa("abc");\nconst a = atob(b);\nconst cloned = structuredClone({ k: 1 });\nconst ac = new AbortController();\nac.abort("stop");\nconst uuid = crypto.randomUUID();\ninspect({ href: u.href, dec, a, k: cloned.k, aborted: ac.signal.aborted, hasUuid: uuid.length > 10 });`,
        "Web globals check",
      );
      expect(r8.isError).toBe(false);
      const r8Text = extractText(r8);
      expect(r8Text).toContain("https://example.com/a?x=1&y=2");
      expect(r8Text).toContain("dec: 'hi'");
      expect(r8Text).toContain("a: 'abc'");
      expect(r8Text).toContain("k: 1");
      expect(r8Text).toContain("aborted: true");
      expect(r8Text).toContain("hasUuid: true");
    } finally {
      scope.dispose();
    }
  });

  it("terminates sync infinite loops, invalidates async continuations on timeout, and aborts orphan async subtools on normal exit", async () => {
    const scope = di.Scope.createRoot({ id: "the-ptc-timeout" });
    let hostAborted = false;
    let orphanAborted = false;
    let resolvePendingHost!: (v: string) => void;

    scope.provideAll([toolCallMod.ToolCallService]);
    scope.setup(() => {
      thePtcSetups.usePtcServices();
      ptcNamespacesSetups.usePtcNamespace({
        name: "Slow",
        declarations:
          "declare const Slow: { hang(): Promise<string>; orphan(): Promise<string>; };",
        create: (ctx) => ({
          hang() {
            return new Promise<string>((resolve) => {
              resolvePendingHost = resolve;
              ctx.signal.addEventListener("abort", () => {
                hostAborted = true;
              });
            });
          },
          orphan() {
            return new Promise<string>(() => {
              ctx.signal.addEventListener("abort", () => {
                orphanAborted = true;
              });
            });
          },
        }),
      });
      thePtcSetups.useRunCodeTool();
    });
    await scope.ready();

    try {
      const toolCall = scope.get(toolCallMod.ToolCallService);

      // 1. Sync infinite loop terminated by __ptcStep
      const [syncRes] = await toolCall.execute([
        llm.ToolCallBlock.create({
          id: "c-sync" as any,
          name: "run_code",
          arguments: formatRunCode(`inspect("before");\nwhile (true) {}`, "Sync loop timeout", 150),
        }),
      ]);
      expect(syncRes!.isError).toBe(true);
      expect(extractText(syncRes!)).toContain("timed out");
      expect(extractText(syncRes!)).toContain("before");

      // 2. Async invalidation on timeout
      let lateRan = false;
      const [asyncRes] = await toolCall.execute([
        llm.ToolCallBlock.create({
          id: "c-async" as any,
          name: "run_code",
          arguments: formatRunCode(
            `await Slow.hang();\ninspect("after-timeout");`,
            "Async timeout",
            100,
          ),
        }),
      ]);
      expect(asyncRes!.isError).toBe(true);
      expect(extractText(asyncRes!)).toContain("timed out");
      expect(hostAborted).toBe(true);

      resolvePendingHost("late");
      await new Promise((r) => setTimeout(r, 20));
      expect(lateRan).toBe(false);

      // 3. Orphan unawaited async subtool is aborted on normal exit
      const [orphanRes] = await toolCall.execute([
        llm.ToolCallBlock.create({
          id: "c-orphan" as any,
          name: "run_code",
          arguments: formatRunCode(`void Slow.orphan();\ninspect("exiting");`, "Orphan abort"),
        }),
      ]);
      expect(orphanRes!.isError).toBe(false);
      expect(orphanAborted).toBe(true);
    } finally {
      scope.dispose();
    }
  });

  it("supports usePtcNamespace with arbitrary fields/callbacks, serializes concurrent run_code calls, and handles multimodal inspect + spill", async () => {
    const scope = di.Scope.createRoot({ id: "the-ptc-ns-and-queue" });
    const events: string[] = [];
    scope.provideAll([toolCallMod.ToolCallService]);
    scope.setup(() => {
      thePtcSetups.usePtcServices();
      ptcNamespacesSetups.usePtcNamespace({
        name: "Ops",
        description: "Namespace with functions, nested objects, callbacks, and constants",
        declarations: [
          "declare const Ops: {",
          "  readonly version: number;",
          "  readonly math: { add(a: number, b: number): number };",
          "  mapValues(items: number[], cb: (n: number) => number): number[];",
          "  recordStep(label: string, delayMs?: number): Promise<string>;",
          "};",
        ].join("\n"),
        create: () => ({
          version: 2,
          math: {
            add: (a: number, b: number) => a + b,
          },
          mapValues: (items: number[], cb: (n: number) => number) => items.map(cb),
          recordStep: async (label: string, delayMs?: number) => {
            events.push(`start:${label}`);
            if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
            events.push(`end:${label}`);
            return label;
          },
        }),
      });
      thePtcSetups.useRunCodeTool();
    });
    await scope.ready();

    try {
      const ptcService = scope.get(thePtc.ThePtcService);
      expect(ptcService.renderDescription()).not.toContain("declare const Ops:");

      const toolCall = scope.get(toolCallMod.ToolCallService);

      // 1. Namespace arbitrary fields, nested objects, and callbacks
      const [nsRes] = await toolCall.execute([
        llm.ToolCallBlock.create({
          id: "m1" as any,
          name: "run_code",
          arguments: formatRunCode(
            `inspect({ version: Ops.version, sum: Ops.math.add(2, 3), mapped: Ops.mapValues([1, 2, 3], (n) => n * 10) });`,
            "Namespace fields and callbacks",
          ),
        }),
      ]);
      expect(nsRes!.isError).toBe(false);
      expect(extractText(nsRes!)).toContain("version: 2, sum: 5, mapped: [ 10, 20, 30 ]");

      // 2. Concurrent run_code calls are serialized, while Promise.all inside a script runs concurrently
      const acAborted = new AbortController();
      const p1 = toolCall.execute([
        llm.ToolCallBlock.create({
          id: "q1" as any,
          name: "run_code",
          arguments: formatRunCode(
            `await Promise.all([Ops.recordStep("A1", 40), Ops.recordStep("A2", 40)]);`,
            "First queued call",
          ),
        }),
      ]);
      const p2 = toolCall.execute(
        [
          llm.ToolCallBlock.create({
            id: "q2" as any,
            name: "run_code",
            arguments: formatRunCode(`await Ops.recordStep("CANCELLED");`, "Aborted queued call"),
          }),
        ],
        { abortSignal: acAborted.signal },
      );
      const p3 = toolCall.execute([
        llm.ToolCallBlock.create({
          id: "q3" as any,
          name: "run_code",
          arguments: formatRunCode(`await Ops.recordStep("B1");`, "Third queued call"),
        }),
      ]);
      acAborted.abort();

      const [[r1], [r2], [r3]] = await Promise.all([p1, p2, p3]);
      expect(r1!.isError).toBe(false);
      expect(r2!.isError).toBe(true);
      expect(r3!.isError).toBe(false);
      expect(events).not.toContain("start:CANCELLED");
      expect(events.slice(0, 2)).toEqual(["start:A1", "start:A2"]);
      expect(events.indexOf("start:B1")).toBeGreaterThan(events.indexOf("end:A1"));
      expect(events.indexOf("start:B1")).toBeGreaterThan(events.indexOf("end:A2"));

      // 3. Multimodal inspect + image spill (> 8 images) + text spill
      const [imgRes] = await toolCall.execute([
        llm.ToolCallBlock.create({
          id: "img-call" as any,
          name: "run_code",
          arguments: formatRunCode(
            `for (let i = 0; i < 10; i++) {\n  inspect("img-" + i, { type: "image", data: "AAAA", mimeType: "image/png" });\n}`,
            "Multimodal inspect",
          ),
        }),
      ]);
      expect(imgRes!.isError).toBe(false);
      const imgBlocks = imgRes!.content.filter((b) => b instanceof llm.ImageBlock);
      expect(imgBlocks).toHaveLength(8);
      expect(extractText(imgRes!)).toContain("2 additional image(s) omitted");

      const [spillRes] = await toolCall.execute([
        llm.ToolCallBlock.create({
          id: "spill-call-1" as any,
          name: "run_code",
          arguments: formatRunCode(
            `for (let i = 0; i < 600; i++) {\n  inspect("line-" + i + "-" + "x".repeat(80));\n}`,
            "Spill large output",
          ),
        }),
      ]);
      expect(spillRes!.isError).toBe(false);
      const text = extractText(spillRes!);
      expect(text).toContain("Full output saved to:");
      const match = text.match(/Full output saved to: ([^\]]+)\]/);
      expect(match).toBeTruthy();
      const fullContent = readFileSync(match![1]!, "utf8");
      expect(fullContent).toContain("line-0-");
      expect(fullContent).toContain("line-599-");
    } finally {
      scope.dispose();
    }
  });

  it("runs TheAgentPreset with freeform run_code, PTC system prompt, and structured Local namespace", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "harness-the-agent-data-"));
    vi.stubEnv("HARNESS_DATA_DIR", dataDir);
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("HARNESS_MOCK_LLM", "1");

    const root = webMod.createServerScope({ mockLlm: true });
    const db = root.get(sqliteMod.SqliteService);
    try {
      await root.ready();
      const scratch = root.get(scratchMod.ScratchWorkspaceService).ensure();
      const digestStore = root.get(digestMod.SessionDigestStore);
      const sessionManager = root.get(sessionsMod.SessionManager);
      const runtimeManager = root.get(sessionRuntimeMod.SessionRuntimeManager);
      const presetRegistry = root.get(agentPreset.AgentPresetRegistry);
      const thePreset = presetRegistry.presets.get("the-agent-preset" as any)!;
      expect(thePreset).toBeDefined();

      const mockModel = root.get(modelProvider.ModelProviderManager).models[0]!;
      const mockProv = root
        .get(modelProvider.ModelProviderManager)
        .providers.get("mock" as any)
        ?.get(modelProvider.ModelProvider) as InstanceType<
        MockLlmModule["ScriptedMockLlmProvider"]
      >;

      let capturedRequest: any;
      let agentTurn = 0;
      const stopScope = root.createChild({ id: "mock-middleware" });
      stopScope.setup(() => {
        mockProv.use(async (mockCtx) => {
          const hasTools = mockCtx.request.messages.some(
            (m) => m instanceof llmToolUpdate.AddToolMessage,
          );
          if (!hasTools) {
            mockCtx.text("Test Title");
            return;
          }
          agentTurn++;
          if (agentTurn === 1) {
            capturedRequest = mockCtx.request;
            mockCtx.toolCall(
              "run_code",
              formatRunCode(
                `await Local.writeFile("ptc-hello.txt", "world");\nawait Local.editFile("ptc-hello.txt", "world", "hello-ptc");\nconst file = await Local.readFile("ptc-hello.txt", "utf8");\nawait Local.inspectFile("ptc-hello.txt");\nconst sh = await Local.bash("echo hi-ptc");\ninspect({ file, sh });`,
                "Write, edit, read, inspect, and run bash",
              ),
              { id: "ptc-1" },
            );
            return;
          }
          mockCtx.text("Done!");
        });
      });
      await stopScope.ready();

      const sessionId = "the-agent-preset-e2e" as any;
      digestStore.initSession(sessionId, scratch.id);
      digestStore.get(sessionId).set(agentPreset.sessionPresetField, thePreset);
      digestStore.get(sessionId).set(modelSelection.sessionModelIdField, mockModel.id);
      await sessionManager.create({ id: sessionId });
      using lease = await runtimeManager.acquire(sessionId);
      const sessionScope = lease.scope;

      await vi.waitFor(() => {
        const registeredTools = sessionScope
          .get(toolCallMod.ToolCallService)
          .tools.map((t) => t.name);
        expect(registeredTools).toContain("run_code");
        for (const name of ["read", "write", "edit", "bash", "subagent", "skill"]) {
          expect(registeredTools).not.toContain(name);
        }
      });

      const ctx = sessionScope.get(contextMod.Context);
      const loop = sessionScope.get(agentLoop.AgentLoop);
      ctx.pending.push(
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "Create ptc-hello.txt" })],
        }),
      );
      await loop.run();
      await vi.waitFor(() => {
        expect(agentTurn).toBeGreaterThanOrEqual(2);
        expect(loop.isRunning.value).toBe(false);
      });

      const committed: any[] = [];
      for await (const entry of ctx.readBackward()) {
        committed.unshift(entry.message);
      }

      const addedTools = (capturedRequest.messages as any[])
        .filter((m) => m instanceof llmToolUpdate.AddToolMessage)
        .map((m) => m.tool);
      expect(addedTools.map((t) => t.name)).toEqual(["run_code"]);
      expect(addedTools[0]).toBeInstanceOf(llm.FreeformToolDeclaration);

      // Verify system prompt does NOT contradict PTC (no direct read/bash/edit/write tool prompts)
      const systemText = (capturedRequest.messages as any[])
        .filter((m) => m instanceof llm.SystemMessage)
        .map((m) => m.content.map((b: any) => b.text).join("\n"))
        .join("\n");
      expect(systemText).toContain("run_code");
      expect(systemText).toContain("inspect(");
      expect(systemText).toContain("Promise.all");
      expect(systemText).toContain("declare const Local:");
      expect(systemText).toContain("interface FsReadCapabilities");
      expect(systemText).toContain("interface BashCapabilities");
      expect(systemText).not.toContain("Use read to examine files instead of cat or sed");

      const toolResults = committed.filter(
        (m): m is InstanceType<LlmModule["ToolResultMessage"]> =>
          m instanceof llm.ToolResultMessage,
      );
      const resultText = toolResults.map((r) => extractText(r)).join("\n");
      expect(resultText).toContain("hello-ptc");
      expect(resultText).toContain("exitCode: 0");
      expect(resultText).toContain("hi-ptc");
      expect(resultText).toContain("[info] Local.writeFile ptc-hello.txt");
      expect(resultText).toContain("[info] Local.editFile ptc-hello.txt");
      expect(resultText).toContain("[inspect] Local.inspectFile");
      expect(resultText).toContain("ptc-hello.txt");
      await new Promise((r) => setTimeout(r, 200));
      await db.flush();
    } finally {
      vi.unstubAllEnvs();
      await new Promise((r) => setTimeout(r, 100));
      root.dispose();
      await db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("instruments parenthesized and nested concise arrow expressions without syntax errors", async () => {
    const scope = di.Scope.createRoot({ id: "the-ptc-arrow-parens" });
    scope.provideAll([toolCallMod.ToolCallService]);
    scope.setup(() => {
      thePtcSetups.usePtcServices();
      thePtcSetups.useRunCodeTool();
    });
    await scope.ready();

    try {
      const toolCalls = scope.get(toolCallMod.ToolCallService);
      const code = [
        "const rows = [{ dir: 'a', deps: ['@harness/x', 'zod'] }];",
        "const mapped = rows.map((r) => ({",
        "  dir: r.dir,",
        "  internal: r.deps.filter((x) => x.startsWith('@harness/')).length,",
        "  external: r.deps.filter((x) => !x.startsWith('@harness/')).length,",
        "}));",
        "const doubleParen = ((x) => ((x + 1)))(4);",
        "const seq = ((x) => (x, x * 2))(3);",
        "const nested = ((a) => ((b) => ({ a, b })))(1)(2);",
        "const asyncConcise = await (async (x) => ({ val: await Promise.resolve(x) }))(7);",
        "const withDefault = ((x = (() => ({ d: 9 }))()) => ({ x }))();",
        "inspect({ mapped, doubleParen, seq, nested, asyncConcise, withDefault });",
      ].join("\n");

      const [res] = await toolCalls.execute([
        llm.ToolCallBlock.create({
          id: "call_arrow_parens",
          name: "run_code",
          arguments: formatRunCode(code, "arrow parens"),
        }),
      ]);
      expect(res.isError).toBe(false);
      const text = extractText(res);
      expect(text).toContain("internal: 1");
      expect(text).toContain("external: 1");
      expect(text).toContain("doubleParen: 5");
      expect(text).toContain("seq: 6");
      expect(text).toContain("nested: { a: 1, b: 2 }");
      expect(text).toContain("asyncConcise: { val: 7 }");
      expect(text).toContain("withDefault: { x: { d: 9 } }");
    } finally {
      scope.dispose();
    }
  });
});
