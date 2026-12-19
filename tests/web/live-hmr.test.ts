import { brand } from "@harness/brand";
import type { ModelProviderId } from "@harness/model";
import { openTestGateway } from "../../apps/web/tests/gateway-client.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// Use the app's Vite copy for environment identity checks.
import {
  isRunnableDevEnvironment,
  type HotPayload,
} from "../../apps/web/node_modules/vite-plus/dist/index.js";
import { createWebServer } from "../../apps/web/server.ts";
import { createServerModuleLoader } from "../../apps/web/server-modules.ts";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { Message } from "@harness/llm";
import { effectScope } from "reactivity";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { serverCalls } from "../helpers/server-calls.ts";

type DevModule = typeof import("../../apps/web/src/server/dev.ts");

const repo = fileURLToPath(new URL("../../", import.meta.url));
const webRoot = join(repo, "apps/web/");
const tempDir = mkdtempSync(join(tmpdir(), "harness-live-hmr-"));

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// Edited sources are served by a plugin instead of being written to disk, so test files running
// in parallel against the same repo never see them.
async function startApp() {
  const overrides = new Map<string, string>();
  const hmrErrors: string[] = [];
  const fullReloads: unknown[] = [];
  const originalError = console.error;
  const consoleError = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    hmrErrors.push(args.map(String).join(" "));
    originalError(...args);
  });
  vi.stubEnv("HARNESS_DATA_DIR", mkdtempSync(join(tempDir, "app-")));
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_TOKEN", "live-hmr-test-token");

  const web = await createWebServer({
    root: webRoot,
    configFile: join(webRoot, "vite.config.ts"),
    logLevel: "silent",
    server: { watch: null, port: 0 },
    plugins: [
      {
        name: "test:source-overrides",
        enforce: "pre",
        load(id: string) {
          return overrides.get(id.split("?")[0]!) ?? null;
        },
      },
    ],
  });
  const server = web.vite;
  cleanups.push(async () => {
    await web.close();
    consoleError.mockRestore();
    vi.unstubAllEnvs();
  });
  await web.listen();
  const ssr = server.environments.ssr;
  if (!ssr || !isRunnableDevEnvironment(ssr)) throw new Error("ssr runner unavailable");
  const send = ssr.hot.send.bind(ssr.hot);
  ssr.hot.send = ((...args: Parameters<typeof send>) => {
    // Parameters<> only sees send's last overload, which takes a custom event name.
    const payload = args[0] as HotPayload | string;
    if (typeof payload === "object" && payload.type === "full-reload") fullReloads.push(payload);
    return send(...args);
  }) as typeof send;

  const appLoad = createServerModuleLoader(server);
  const loadDev = async () => {
    const dev = await appLoad<DevModule>("/src/server/dev.ts");
    dev.getServerScope(web.database, web.accessToken);
    return dev;
  };
  const load = <T>(id: string) => ssr.runner.import(id) as Promise<T>;

  function edit(rel: string, from: string, to: string, emit = true) {
    const file = join(repo, rel);
    const source = overrides.get(file) ?? readFileSync(file, "utf8");
    if (!source.includes(from)) throw new Error(`anchor not found in ${rel}: ${from}`);
    overrides.set(file, source.replace(from, to));
    if (emit) server.watcher.emit("change", file);
  }

  const dev = await loadDev();
  return {
    server,
    httpServer: web.httpServer,
    ssr,
    scope: dev.getServerScope(web.database, web.accessToken),
    database: web.database,
    accessToken: web.accessToken,
    loadDev,
    load,
    edit,
    hmrErrors: () => hmrErrors.filter((message) => message.includes("[hmr]")),
    fullReloads,
  };
}

type App = Awaited<ReturnType<typeof startApp>>;

async function startChat(app: App) {
  type Di = typeof import("../../packages/di/src/index.ts");
  type Llm = typeof import("../../packages/llm/src/index.ts");
  type Providers = typeof import("../../packages/model-provider/src/index.ts");
  type MockLlm = typeof import("../../packages/mock-llm/src/index.ts");
  type MockStep = import("../../packages/mock-llm/src/index.ts").MockStep;
  type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
  type ChatControlServiceModule = typeof import("../../packages/chat-control/src/index.ts");
  type SessionManagerModule = typeof import("../../packages/session-manager/src/index.ts");
  const [di, llm, providers, mockLlm, chatSession, sessionManager, agentLoop] = await Promise.all([
    app.load<Di>("@harness/di"),
    app.load<Llm>("@harness/llm"),
    app.load<Providers>("@harness/model-provider"),
    app.load<MockLlm>(join(repo, "packages/mock-llm/src/index.ts")),
    app.load<ChatControlServiceModule>("@harness/chat-control"),
    app.load<SessionManagerModule>("@harness/session-manager"),
    app.load<AgentLoopModule>("@harness/agent-loop"),
  ]);
  const providerScope = app.scope
    .get(providers.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(
    (await app.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("mock"),
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
    }),
  );
  const mock = providerScope.get((await app.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider) as InstanceType<
    MockLlm["ScriptedMockLlmProvider"]
  >;
  const { Context } = await app.load<typeof import("../../packages/context/src/index.ts")>(
    "@harness/context",
  );
  const toolCall = await app.load<typeof import("../../packages/tool-call/src/index.ts")>(
    "@harness/tool-call",
  );
  const sessionId = brand<SessionId>("live-hmr");
  await app.scope.get(sessionManager.SessionManager).create({ id: sessionId, workspaceId: "default", modelId: "mock-model" });
  const sessionScope = app.scope.get(sessionManager.SessionManager).sessions.get(sessionId)?.scope!;
  const current = () =>
    app.scope.get(sessionManager.SessionManager).sessions.get(sessionId)?.scope!.get(chatSession.ChatControlService);
  const chat = current();
  const context = sessionScope.get(Context);

  const textOf = (message: Message): string =>
    message instanceof llm.ToolResultMessage || message instanceof llm.ContentMessage
      ? llm.extractText(message.content)
      : "";
  const toolResultOf = (message: Message) =>
    message instanceof llm.ToolResultMessage
      ? { isError: Boolean(message.isError), output: textOf(message) }
      : undefined;
  const replies = (messages: readonly Message[]): string =>
    messages
      .filter((message) => message instanceof llm.AssistantMessage)
      .map(textOf)
      .join("\n");
  const failure = (): unknown => {
    const stop = context.state.get(agentLoop.StopField);
    return stop !== undefined && !(stop instanceof llm.AbortedErrorInfo) ? stop.message : undefined;
  };
  type TurnMessage = Message;

  async function turn(
    steps: MockStep[],
    onOutput?: (callId: string, delta: string) => void,
  ): Promise<TurnMessage[]> {
    for (const step of steps) mock.enqueue(step);
    const ended = current().waitForIdle();
    const scope = effectScope();
    if (onOutput) {
      scope.run(() => {
        sessionScope
          .get(toolCall.ToolCallService)
          .hooks.streamOutput.use(({ callId, delta }, next) => {
            onOutput(callId, delta);
            next();
          });
      });
    }
    const before = context.length;
    context.pending.push(
      llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "go" })] }),
    );
    try {
      await ended;
    } finally {
      scope.stop();
    }
    const messages: TurnMessage[] = [];
    for await (const { index, message } of context.readBackward()) {
      if (index < before) break;
      messages.unshift(message);
    }
    return messages;
  }
  async function callTool(name: string, args: Record<string, unknown>) {
    const messages = await turn([
      { toolCalls: [{ id: `call-${Math.random()}`, name, arguments: args }] },
      { text: "done" },
    ]);
    const result = messages.map(toolResultOf).find((item) => item !== undefined);
    return result ? `${result.isError ? "error:" : ""}${result.output}` : undefined;
  }
  await turn([{ text: "ready" }]);
  return {
    chat,
    current,
    context,
    sessionScope,
    Context,
    turn,
    callTool,
    mock,
    textOf,
    toolResultOf,
    replies,
    failure,
  };
}

type Terminal = typeof import("../../packages/terminal/src/index.ts");
type ScopeInternals = {
  readonly _slots: Map<unknown, unknown>;
  readonly _nodes: Map<unknown, { readonly instance: { readonly value: unknown } }>;
};

const waitLong = { timeout: 10_000, interval: 100 };
const scopeRel = "apps/web/src/server/scope.ts";

const lsProbe = [
  "packages/pi-tools/src/ls.ts",
  "      signal.throwIfAborted();\n      const dirPath",
  '      if (path === "__hmr_probe__") return [TextBlock.create({ text: "probe:v2" })];\n      signal.throwIfAborted();\n      const dirPath',
] as const;

function presetProbe(key: string) {
  return [
    "packages/pi-coding-agent/src/index.ts",
    "  useToolCall();\n",
    `  useToolCall();\n  (globalThis as any)[${JSON.stringify(key)}] = ((globalThis as any)[${JSON.stringify(key)}] ?? 0) + 1;\n`,
  ] as const;
}

function counter(key: string) {
  const store = globalThis as unknown as Record<string, number | undefined>;
  delete store[key];
  cleanups.push(async () => {
    delete store[key];
  });
  return () => store[key] ?? 0;
}

async function expectSameApp(app: App) {
  expect((await app.loadDev()).getServerScope(app.database, app.accessToken)).toBe(app.scope);
  expect(app.scope.isDisposed).toBe(false);
  expect(app.fullReloads).toEqual([]);
  expect(app.hmrErrors()).toEqual([]);
}

describe("live HMR of the web dev server", { timeout: 30_000 }, () => {
  it("delivers an edited pi-tools tool to a live chat session", async () => {
    const app = await startApp();
    const live = await startChat(app);
    expect(await live.callTool("ls", { path: "__hmr_probe__" })).toMatch(/^error:/);

    app.edit(...lsProbe);
    await vi.waitFor(
      async () => expect(await live.callTool("ls", { path: "__hmr_probe__" })).toBe("probe:v2"),
      waitLong,
    );

    expect(live.current().context).toBe(live.context);
    await expectSameApp(app);
  });

  it("re-runs an edited preset setup in the live chat session", async () => {
    const runs = counter("__liveHmrPresetSetup");
    const app = await startApp();
    const live = await startChat(app);
    app.edit(...lsProbe);
    await vi.waitFor(
      async () => expect(await live.callTool("ls", { path: "__hmr_probe__" })).toBe("probe:v2"),
      waitLong,
    );

    app.edit(...presetProbe("__liveHmrPresetSetup"));
    await vi.waitFor(() => expect(runs()).toBeGreaterThan(0), waitLong);

    expect(await live.callTool("ls", { path: "__hmr_probe__" })).toBe("probe:v2");
    expect(live.sessionScope.get(live.Context)).toBe(live.context);
    await expectSameApp(app);
  });

  it("serves an edited RPC handler and keeps the chat session", async () => {
    type TransportClient = typeof import("../../packages/transport/src/index.ts");
    const app = await startApp();
    const live = await startChat(app);
    const { ServerTransport } = await app.load<TransportClient>("@harness/transport");
    const rpcServer = serverCalls(app.scope.get(ServerTransport));

    app.edit(
      "packages/agent-preset/src/index.ts",
      "return { id, name, description, icon, modelManaged, defaultModelId, modes, defaultModeId };",
      "return { id, name: `${name} v2`, description, icon, modelManaged, defaultModelId, modes, defaultModeId };",
    );
    await vi.waitFor(async () => {
      const iter = rpcServer.handleStream("/sync/agentPreset.presets", [], undefined)[Symbol.asyncIterator]();
      const first = await iter.next();
      await iter.return?.();
      const presets = (first.value as { value: { name: string }[] }).value;
      expect(presets.length).toBeGreaterThan(0);
      expect(presets.every((preset) => preset.name.endsWith(" v2"))).toBe(true);
    }, waitLong);

    expect(live.current()).toBe(live.chat);
    expect(live.sessionScope.get(live.Context)).toBe(live.context);
    await expectSameApp(app);
  });

  it("keeps the DeepSeek provider scope across an RPC handler edit", async () => {
    type Providers = typeof import("../../packages/model-provider/src/index.ts");
    type TransportClient = typeof import("../../packages/transport/src/index.ts");
    const app = await startApp();
    const live = await startChat(app);
    const { ModelProviderManager } = await app.load<Providers>("@harness/model-provider");
    const { ServerTransport } = await app.load<TransportClient>("@harness/transport");
    const { useDeepSeekProvider } = await app.load<typeof import("../../packages/deepseek/src/setups.ts")>("@harness/deepseek/setups");
    app.scope.run(() => useDeepSeekProvider({ id: "hmr-test", catalogRefreshIntervalMs: false }));
    const deepseek = app.scope.get(ModelProviderManager).providers.get("hmr-test")!;

    app.edit(
      "packages/agent-preset/src/index.ts",
      "return { id, name, description, icon, modelManaged, defaultModelId, modes, defaultModeId };",
      "return { id, name: `${name} v2`, description, icon, modelManaged, defaultModelId, modes, defaultModeId };",
    );
    const rpcServer = serverCalls(app.scope.get(ServerTransport));
    await vi.waitFor(async () => {
      const iter = rpcServer.handleStream("/sync/agentPreset.presets", [], undefined)[Symbol.asyncIterator]();
      const first = await iter.next();
      await iter.return?.();
      const presets = (first.value as { value: { name: string }[] }).value;
      expect(presets.some((preset) => preset.name.endsWith(" v2"))).toBe(true);
    }, waitLong);

    expect(app.scope.get(ModelProviderManager).providers.get("hmr-test")).toBe(deepseek);
    expect(deepseek!.isDisposed).toBe(false);
    expect(live.sessionScope.get(live.Context)).toBe(live.context);
    await expectSameApp(app);
  });

  it("provides a non-exported service added to the server composition and releases it when removed, rebuilding nothing else", async () => {
    const probeKey = "__liveHmrProbeService";
    const store = globalThis as unknown as Record<string, (new () => object) | undefined>;
    delete store[probeKey];
    cleanups.push(async () => {
      delete store[probeKey];
    });
    const app = await startApp();
    const live = await startChat(app);
    app.edit(...lsProbe);
    await vi.waitFor(
      async () => expect(await live.callTool("ls", { path: "__hmr_probe__" })).toBe("probe:v2"),
      waitLong,
    );
    const internals = app.scope as unknown as ScopeInternals;
    const instances = new Map(
      [...internals._slots.keys()].map((id) => [id, internals._nodes.get(id)?.instance.value]),
    );
    const rebuilt = () =>
      [...instances]
        .filter(
          ([id, before]) =>
            before !== undefined && internals._nodes.get(id)?.instance.value !== before,
        )
        .map(([id]) => (id as { name?: string }).name ?? String(id));
    expect([...instances.values()].filter((value) => value !== undefined).length).toBeGreaterThan(5);

    app.edit(
      scopeRel,
      "export function createServerScope",
      `class HmrProbeService {}\n(globalThis as any).${probeKey} = HmrProbeService;\n\nexport function createServerScope`,
    );
    app.edit(scopeRel, "    TerminalService,\n  ]);", "    TerminalService,\n    HmrProbeService,\n  ]);");
    await vi.waitFor(() => {
      const Probe = store[probeKey];
      expect(Probe).toBeDefined();
      expect(app.scope.get(Probe!)).toBeInstanceOf(Probe!);
    }, waitLong);
    expect(rebuilt()).toEqual([]);
    expect(live.current()).toBe(live.chat);
    expect(live.current().context).toBe(live.context);
    expect(await live.callTool("ls", { path: "__hmr_probe__" })).toBe("probe:v2");
    await expectSameApp(app);

    app.edit(scopeRel, "    TerminalService,\n    HmrProbeService,\n  ]);", "    TerminalService,\n  ]);");
    await vi.waitFor(() => expect(() => app.scope.get(store[probeKey]!)).toThrow(), waitLong);
    expect(rebuilt()).toEqual([]);
    expect(live.current()).toBe(live.chat);
    expect(live.current().context).toBe(live.context);
    expect(await live.callTool("ls", { path: "__hmr_probe__" })).toBe("probe:v2");
    await expectSameApp(app);
  });

  it("recreates the server scope and disposes the old one when the composition gains an export", async () => {
    type ScopeModule = { readonly HmrProbeService: new () => object };
    const app = await startApp();

    app.edit(
      scopeRel,
      "export function createServerScope",
      "export class HmrProbeService {}\n\nexport function createServerScope",
    );
    app.edit(scopeRel, "    TerminalService,\n  ]);", "    TerminalService,\n    HmrProbeService,\n  ]);");
    let next: ReturnType<DevModule["getServerScope"]> | undefined;
    await vi.waitFor(async () => {
      next = (await app.loadDev()).getServerScope(app.database, app.accessToken);
      expect(next).not.toBe(app.scope);
    }, waitLong);

    expect(app.scope.isDisposed).toBe(true);
    expect(next!.isDisposed).toBe(false);
    const { HmrProbeService } = await app.load<ScopeModule>("/src/server/scope.ts");
    expect(next!.get(HmrProbeService)).toBeInstanceOf(HmrProbeService);
    expect(app.fullReloads).toEqual([]);
    expect(app.hmrErrors()).toEqual([]);
  });

  it("lands a tool edit made while the model request of a running turn is pending", async () => {
    const app = await startApp();
    const live = await startChat(app);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let requested!: () => void;
    const pending = new Promise<void>((resolve) => (requested = resolve));
    const running = live.turn([
      async () => {
        requested();
        await gate;
        return { toolCalls: [{ id: "pending", name: "ls", arguments: { path: "__hmr_probe__" } }] };
      },
      { text: "done" },
    ]);
    await pending;

    const evaluations = counter("__liveHmrLsEvaluated");
    app.edit(...lsProbe, false);
    app.edit(
      lsProbe[0],
      "export function useLsTool",
      "(globalThis as any).__liveHmrLsEvaluated = ((globalThis as any).__liveHmrLsEvaluated ?? 0) + 1;\n\nexport function useLsTool",
    );
    await vi.waitFor(() => expect(evaluations()).toBeGreaterThan(0), waitLong);
    // Let the runtime apply the evaluated module before the model answers.
    await new Promise((resolve) => setTimeout(resolve, 500));
    release();
    const messages = await running;

    expect(messages.map(live.toolResultOf)).toContainEqual({ isError: false, output: "probe:v2" });
    expect(live.replies(messages)).toContain("done");
    expect(live.failure()).toBeUndefined();
    expect(live.current().context).toBe(live.context);
    await expectSameApp(app);
  });

  it("re-runs the preset setup while a tool call of a running turn executes", async () => {
    const runs = counter("__liveHmrPresetDuringTool");
    const app = await startApp();
    const live = await startChat(app);
    let started = false;
    const running = live.turn([
      { toolCalls: [{ id: "slow", name: "bash", arguments: { command: "echo started; sleep 30" } }] },
      { text: "done" },
    ], (callId, delta) => {
      if (callId === "slow" && delta.includes("started")) started = true;
    });
    await vi.waitFor(() => expect(started).toBe(true), waitLong);

    app.edit(...presetProbe("__liveHmrPresetDuringTool"));
    await vi.waitFor(() => expect(runs()).toBeGreaterThan(0), waitLong);
    const messages = await running;

    expect(messages.map(live.toolResultOf)).toContainEqual({
      isError: true,
      output: expect.stringContaining("Command aborted"),
    });
    expect(live.replies(messages)).toContain("done");
    expect(live.failure()).toBeUndefined();
    expect(live.current().context).toBe(live.context);
    await expectSameApp(app);
  });

  it("disposes the previous server scope when dev.ts itself is edited", async () => {
    const app = await startApp();
    const first = await app.loadDev();
    app.edit("apps/web/src/server/dev.ts", "export function getServerScope", "// touched\nexport function getServerScope");
    let next: DevModule | undefined;
    await vi.waitFor(async () => {
      next = await app.loadDev();
      expect(next).not.toBe(first);
    }, waitLong);

    expect(first.getServerScope(app.database, app.accessToken).isDisposed).toBe(true);
    expect(next!.getServerScope(app.database, app.accessToken).isDisposed).toBe(false);
    expect(app.fullReloads).toEqual([]);
    expect(app.hmrErrors()).toEqual([]);
  });

  it("disposes the server scope and ends its terminals on a full reload", async () => {
    const app = await startApp();
    const { TerminalService } = await app.load<Terminal>("@harness/terminal");
    const terminals = app.scope.get(TerminalService);
    const base = `http://127.0.0.1:${(app.httpServer.address() as { port: number }).port}`;
    const gateway = await openTestGateway(base, { Authorization: "Bearer live-hmr-test-token" });
    try {
      const created = await gateway.call<{ id: string }>("terminal.create", {});
      expect(created.id).toBeDefined();
      expect(terminals.list()).toHaveLength(1);

      app.ssr.hot.send({ type: "full-reload" });
      let next: DevModule | undefined;
      await vi.waitFor(async () => {
        next = await app.loadDev();
        expect(next.getServerScope(app.database, app.accessToken)).not.toBe(app.scope);
      }, waitLong);

      expect(app.scope.isDisposed).toBe(true);
      expect(terminals.list()).toEqual([]);
      expect(next!.getServerScope(app.database, app.accessToken).isDisposed).toBe(false);
      expect(await gateway.call("terminal.list")).toEqual([]);
      expect(app.hmrErrors()).toEqual([]);
    } finally {
      gateway.close();
    }
  });
});
