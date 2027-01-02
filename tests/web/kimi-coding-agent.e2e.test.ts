import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import { createPresetSession } from "../helpers/preset-session.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

interface ProbeContext {
  readonly tools: readonly unknown[];
  readonly sessionCallIndex: number;
  toolCall(name: string, arguments_: Record<string, unknown>): void;
}

type ProbeHandler = (ctx: ProbeContext) => Promise<string>;

// Tool declarations reach the model as AddToolMessage entries, not request.tools.
function declaresTools(request: { readonly messages: readonly object[] }): boolean {
  return request.messages.some((message) => message.constructor.name === "AddToolMessage");
}

async function boot(
  sessionName: string,
  handler: ProbeHandler,
  options: { readonly contextWindow?: number } = {},
) {
  stubServerEnv({ HARNESS_MOCK_LLM: "0" });
  const root = web.createServerScope();
  const sessionScope = await createPresetSession(root, sessionName, "kimi-coding-agent");
  const context = sessionScope.get(Context);
  const provider = root.get(models.ModelProviderManager).createProviderScope("mock");
  provider.provide(
    models.ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      defaultContextWindow: options.contextWindow,
      handler,
    }),
  );
  const scripted = provider.get(models.ModelProvider) as InstanceType<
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
  return vi.waitFor(
    () => {
      const pending = probe.context.pending
        .map((message) =>
          "content" in message && Array.isArray(message.content)
            ? probe.llm.extractText(message.content as never)
            : "",
        )
        .filter((text) => text.startsWith("<notification"));
      if (pending.length === 0) throw new Error("background task notification did not arrive");
      return pending[0]!;
    },
    { timeout: timeoutMs, interval: 25 },
  );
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
