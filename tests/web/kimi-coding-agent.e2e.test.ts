import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

interface ProbeContext {
  readonly tools: readonly unknown[];
  readonly sessionCallIndex: number;
  toolCall(name: string, arguments_: Record<string, unknown>): void;
}

type ProbeHandler = (ctx: ProbeContext) => Promise<string>;

// create({ presetId }) is not part of CreateSessionInput; lock the preset into the digest while
// the session is still a draft so the preset setup runs on undraft.
async function createPresetSession(
  modules: Awaited<ReturnType<typeof createHarnessModules>>,
  root: ReturnType<typeof import("../../apps/web/src/server/scope.ts").createServerScope>,
  id: string,
  presetId: string,
) {
  const sessions = await modules.load<
    typeof import("../../packages/session-manager/src/index.ts")
  >("/packages/session-manager/src/index.ts");
  const manager = root.get(sessions.SessionManager);
  await manager.create({ id: id as never, draft: true });
  const [presetMod, modelTypes, digestMod] = await Promise.all([
    modules.load<typeof import("../../packages/agent-preset/src/index.ts")>(
      "/packages/agent-preset/src/index.ts",
    ),
    modules.load<typeof import("../../packages/model-selection/src/types.ts")>(
      "/packages/model-selection/src/types.ts",
    ),
    modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
      "/packages/session-digest/src/index.ts",
    ),
  ]);
  const digest = manager.sessions.get(id as never)!.scope.get(digestMod.SessionDigestService);
  digest.set(
    presetMod.sessionPresetField,
    root.get(presetMod.AgentPresetRegistry).presets.get(presetId as never)!,
  );
  digest.set(modelTypes.sessionModelIdField, "mock" as never);
  manager.undraft(id as never);
  await manager.sessions.get(id as never)!.scope.ready();
  return manager.sessions.get(id as never)!.scope;
}


// Tool declarations reach the model as AddToolMessage entries, not request.tools.
function declaresTools(request: { readonly messages: readonly object[] }): boolean {
  return request.messages.some((message) => message.constructor.name === "AddToolMessage");
}

async function boot(
  sessionName: string,
  handler: ProbeHandler,
  options: { readonly contextWindow?: number } = {},
) {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  const [web, chat, di, llm, models, mock, sessions] = await Promise.all([
    modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
      "/apps/web/src/server/scope.ts",
    ),
    modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
      "/packages/chat-control/src/index.ts",
    ),
    modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
    modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
      "/packages/model-provider/src/index.ts",
    ),
    modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
      "/packages/mock-llm/src/index.ts",
    ),
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
      "/packages/session-manager/src/index.ts",
    ),
  ]);
  const root = web.createServerScope();
  const sessionScope = await createPresetSession(modules, root, sessionName, "kimi-coding-agent");
  const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
  const context = sessionScope.get(Context);
  const provider = root.get(models.ModelProviderManager).createProviderScope("mock");
  provider.provide(
    (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      defaultContextWindow: options.contextWindow,
      handler,
    }),
  );
  const scripted = provider.get((await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider) as InstanceType<
    typeof mock.ScriptedMockLlmProvider
  >;
  // Tool declarations reach the model as AddToolMessage entries in the request messages.
  interface ToolDeclarationInfo {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  }
  const toolsOf = (request: { readonly messages: readonly object[] }) => {
    const tools = new Map<string, ToolDeclarationInfo>();
    for (const message of request.messages as readonly {
      readonly tool?: ToolDeclarationInfo;
      readonly toolName?: string;
    }[]) {
      const name = message.constructor.name;
      if (name === "AddToolMessage" && message.tool) tools.set(message.tool.name, message.tool);
      else if (name === "RemoveToolMessage" && message.toolName) tools.delete(message.toolName);
    }
    return [...tools.values()];
  };
  const mainRequests = () =>
    scripted.requests.filter((record) => toolsOf(record.request).length > 0);
  const run = async (text: string) => {
    const ended = sessionScope.get(chat.ChatControlService).waitForIdle();
    context.pending.push(
      llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
    );
    await ended;
  };
  const toolResults = () =>
    (mainRequests().at(-1)?.request.messages ?? [])
      .filter((message) => message instanceof llm.ToolResultMessage)
      .map((message) => ({
        tool: (message as InstanceType<typeof llm.ToolResultMessage>).toolName,
        text: llm.extractText((message as InstanceType<typeof llm.ToolResultMessage>).content),
      }));
  const texts = () =>
    scripted.requests.flatMap((record) =>
      record.request.messages.map((message) =>
        message instanceof llm.ContentMessage ? llm.extractText(message.content) : "",
      ),
    );
  return { root, llm, context, scripted, run, mainRequests, toolsOf, toolResults, texts };
}

type Probe = Awaited<ReturnType<typeof boot>>;

async function waitForNotification(probe: Probe, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pending = probe.context.pending
      .map((message) =>
        "content" in message && Array.isArray(message.content)
          ? probe.llm.extractText(message.content as never)
          : "",
      )
      .filter((text) => text.startsWith("<notification"));
    if (pending.length > 0) return pending[0]!;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("background task notification did not arrive");
}

it("renders the Kimi Code system prompt and tool declarations", async () => {
  let steps = 0;
  const probe = await boot("kimi-preset-prompt", async (ctx) => {
    if (!declaresTools(ctx.request)) return "Probe title";
    const step = steps++;
    if (step === 0) {
      ctx.toolCall("Read", { path: "package.json" });
      return "";
    }
    if (step === 1) {
      ctx.toolCall("Bash", { command: "printf 'kimi-bash-ok'" });
      return "";
    }
    return "Done";
  });
  try {
    await probe.run("Probe the preset");
    const request = probe.mainRequests()[0]!.request;
    const prompt = request.messages
      .filter((message) => message instanceof llm.SystemMessage)
      .map((message) => llm.extractText(message.content))
      .join("\n\n");
    expect(prompt.startsWith("You are Kimi Code CLI, an interactive general AI agent")).toBe(true);
    expect(prompt).toContain("# Environment");
    expect(prompt).toContain(`The current working directory is \`${process.cwd()}\``);
    expect(prompt).toContain("# Delivering work");
    expect(prompt).toContain("When you track work in `TodoList`");
    expect(probe.toolsOf(request).map((tool) => tool.name)).toEqual([
      "Read",
      "Write",
      "Edit",
      "Grep",
      "Glob",
      "Bash",
      "TaskList",
      "TaskOutput",
      "TaskStop",
      "WaitFor",
      "ReadMediaFile",
      "TodoList",
      "Skill",
      "WebSearch",
      "FetchURL",
      "AskUserQuestion",
      "Agent",
      "AgentSwarm",
      "CreateGoal",
      "GetGoal",
      "UpdateGoal",
      "SetGoalBudget",
      "ExitPlanMode",
    ]);
    const read = probe.toolsOf(request).find((tool) => tool.name === "Read") as
      | { readonly description: string; readonly parameters: Record<string, unknown> }
      | undefined;
    expect(read?.description.endsWith("\n")).toBe(true);
    expect(read?.parameters["$schema"]).toBe("http://json-schema.org/draft-07/schema#");
    expect(read?.parameters["additionalProperties"]).toBe(false);
    const results = probe.toolResults();
    expect(results.map((result) => result.tool)).toEqual(["Read", "Bash"]);
    expect(results[0]!.text.startsWith("1\t")).toBe(true);
    expect(results[1]!.text).toContain("Wall time: ");
    expect(results[1]!.text.endsWith("kimi-bash-ok")).toBe(true);
  } finally {
    probe.root.dispose();
  }
});

it("compacts with Kimi Code's retention, elision, TODO and recovery footer", async () => {
  let steps = 0;
  const probe = await boot(
    "kimi-preset-compaction",
    async (ctx) => {
      if (!declaresTools(ctx.request)) return "The compacted summary of the probe task.";
      const step = steps++;
      if (step === 0) {
        ctx.toolCall("TodoList", {
          todos: [
            { title: "Read the file", status: "done" },
            { title: "Write the report", status: "in_progress" },
          ],
        });
        return "";
      }
      if (step < 8) {
        ctx.toolCall("Bash", { command: `printf 'step-${String(step)}'` });
        return "";
      }
      return "Done";
    },
    { contextWindow: 2_000 },
  );
  try {
    await probe.run(`First request ${"alpha ".repeat(20_000)}`);
    expect(
      probe.texts().filter((text) => text.startsWith("You are about to run out of context")).length,
    ).toBeGreaterThan(0);
    const requestMessages = probe.mainRequests().map((record) =>
      record.request.messages.map((message) =>
        Array.isArray(message.content) ? probe.llm.extractText(message.content) : "",
      ),
    );
    const elided = requestMessages.find((messages) =>
      messages.some((text) => text.includes("were omitted here during compaction")),
    );
    expect(elided).toBeDefined();
    const elisionIndex = elided!.findIndex((text) =>
      text.includes("were omitted here during compaction"),
    );
    expect(elisionIndex).toBeGreaterThan(0);
    expect(elided![0]!.startsWith("First request alpha")).toBe(true);
    expect(elided![elisionIndex - 1]!.startsWith("First request alpha")).toBe(true);
    expect(elided![elisionIndex + 1]!.trimStart().startsWith("alpha")).toBe(true);

    const lastMessages = requestMessages.at(-1)!;
    const summaryIndex = lastMessages.findIndex((text) =>
      text.startsWith("The conversation so far has been compacted to free up context"),
    );
    expect(summaryIndex).toBeGreaterThan(0);
    expect(
      lastMessages.slice(0, summaryIndex).some((text) => text.startsWith("First request alpha")),
    ).toBe(true);
    const summary = lastMessages[summaryIndex]!;
    expect(summary).toContain("## TODO List");
    expect(summary).toContain("## Context Recovery");
    expect(summary).toContain("window 1: lines 1–");
    expect(summary).toContain("← the conversation this note summarizes");
    expect(summary).toContain("(the one you are in now) starts at line");
    expect(lastMessages[summaryIndex + 1]).toContain(
      "Context compaction is complete — continue the work that was in progress",
    );
  } finally {
    probe.root.dispose();
  }
});

it("notifies the model when a background task finishes", async () => {
  let steps = 0;
  const probe = await boot("kimi-preset-background", async (ctx) => {
    if (!declaresTools(ctx.request)) return "Probe title";
    if (steps++ === 0) {
      ctx.toolCall("Bash", {
        command: "sleep 0.2; printf 'bg-done'",
        description: "background probe",
        run_in_background: true,
      });
      return "";
    }
    return "Done";
  });
  try {
    await probe.run("Start a background task");
    const start = probe.toolResults().find((result) => result.tool === "Bash");
    expect(start?.text).toContain("task_id: bash-");
    const notification = await waitForNotification(probe, 5_000);
    expect(notification).toContain('type="task.completed"');
    expect(notification).toContain("background probe completed.");
    await probe.run("Check the notification");
    expect(probe.texts().filter((text) => text.startsWith("<notification"))).toHaveLength(1);
  } finally {
    probe.root.dispose();
  }
});
