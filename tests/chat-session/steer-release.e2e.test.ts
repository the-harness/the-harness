import { brand } from "@harness/brand";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let activeHarness: HarnessModules | undefined;
let activeScope: { dispose(): void } | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  activeScope?.dispose();
  activeScope = undefined;
  if (activeHarness) {
    await activeHarness.close();
    activeHarness = undefined;
  }
});

function declaresTools(request: { readonly messages: readonly object[] }): boolean {
  return request.messages.some((message) => message.constructor.name === "AddToolMessage");
}

async function setupServer(
  handler: (ctx: any) => Promise<string>,
  options: { readonly presetId: string; readonly sessionId: string },
) {
  const modules = await createHarnessModules();
  activeHarness = modules;
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);

  const [web, chat, di, llm, models, mock, sessions, interaction, toolCallMod] =
    await Promise.all([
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
      modules.load<typeof import("../../packages/user-interaction/src/index.ts")>(
        "/packages/user-interaction/src/index.ts",
      ),
      modules.load<typeof import("../../packages/tool-call/src/index.ts")>(
        "/packages/tool-call/src/index.ts",
      ),
    ]);

  const scope = web.createServerScope();
  activeScope = scope;
  await scope.ready();
  const manager = scope.get(sessions.SessionManager);
  await manager.create({ id: options.sessionId, workspaceId: "fixture", draft: true });
  const [presetMod, modelTypes, digestMod] = await Promise.all([
    modules.load<typeof import("../../packages/agent-preset/src/index.ts")>("/packages/agent-preset/src/index.ts"),
    modules.load<typeof import("../../packages/model-selection/src/types.ts")>("/packages/model-selection/src/types.ts"),
    modules.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
  ]);
  const digest = manager.sessions.get(options.sessionId)!.scope.get(digestMod.SessionDigestService);
  digest.set(
    presetMod.sessionPresetField,
    scope.get(presetMod.AgentPresetRegistry).presets.get(options.presetId as never)!,
  );
  digest.set(modelTypes.sessionModelIdField, "mock" as never);
  manager.undraft(options.sessionId as never);
  await manager.sessions.get(options.sessionId)!.scope.ready();
  const sessionScope = scope.get(sessions.SessionManager).sessions.get(options.sessionId)?.scope!;
  const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>(
    "/packages/context/src/index.ts",
  );
  const deadline = Date.now() + 5000;
  while (!sessionScope.getOptional(Context) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const context = sessionScope.get(Context);
  const session = sessionScope.get(chat.ChatControlService);
  const { ModelProvider } = await modules.load<
    typeof import("../../packages/model-provider/src/index.ts")
  >("/packages/model-provider/src/index.ts");
  const provider = scope.get(models.ModelProviderManager).createProviderScope("mock");
  provider.provide(
    ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      handler: async (req: any) => {
        // Ignore auxiliary tool-less calls such as session title generation.
        if (!declaresTools(req.request)) {
          return "Generated Title";
        }
        return handler(req);
      },
    }),
  );
  const scripted = provider.get(ModelProvider) as InstanceType<
    typeof mock.ScriptedMockLlmProvider
  >;
  const sessionInteraction = sessionScope.get(interaction.SessionInteractionService);
  const toolCallService = sessionScope.get(toolCallMod.ToolCallService);
  const startedTools: string[] = [];
  const toolWaiters = new Map<string, Array<() => void>>();
  sessionScope.run(() => {
    toolCallService.hooks.execute.use((input, next) => {
      startedTools.push(input.call.name);
      const list = toolWaiters.get(input.call.name);
      if (list && list.length > 0) {
        const resolve = list.shift()!;
        resolve();
      }
      return next(input);
    });
  });

  const waitForToolStart = async (name: string) => {
    const idx = startedTools.indexOf(name);
    if (idx !== -1) {
      startedTools.splice(idx, 1);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Timed out waiting for tool start: ${name} (started=${startedTools.join(",")})`,
          ),
        );
      }, 5000);
      const list = toolWaiters.get(name) ?? [];
      list.push(() => {
        clearTimeout(timer);
        const i = startedTools.indexOf(name);
        if (i !== -1) startedTools.splice(i, 1);
        resolve();
      });
      toolWaiters.set(name, list);
    });
  };

  const { ChatControlService } = await modules.load<
    typeof import("../../packages/chat-control/src/index.ts")
  >("/packages/chat-control/src/index.ts");
  const chatControl = sessionScope.get(ChatControlService);
  const pushUser = (text: string) => {
    context.pending.push(
      llm.UserMessage.create({
        content: [llm.TextBlock.create({ text })],
      }),
    );
    chatControl.steer();
  };

  const runUntilDone = async (initialText: string) => {
    const ended = chatControl.waitForIdle();
    pushUser(initialText);
    await ended;
  };

  const mainRequests = () =>
    scripted.requests.filter((record) => declaresTools(record.request));

  const committedTexts = async () =>
    (await Array.fromAsync(context.readBackward(), ({ message }) =>
      message instanceof llm.ToolResultMessage
        ? `tool:${llm.extractText(message.content)}`
        : llm.extractText((message as InstanceType<typeof llm.ContentMessage>).content),
    )).reverse();

  return {
    modules,
    scope,
    sessionScope,
    session,
    context,
    toolCallService,
    committedTexts,
    llm,
    mock,
    scripted,
    sessionInteraction,
    waitForToolStart,
    pushUser,
    runUntilDone,
    mainRequests,
  };
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

describe("steer release e2e", () => {
  it.each(["dsh", "kimi-coding-agent", "codex", "pi-coding-agent"] as const)(
    "[%s] lets streaming text finish after first chunk on steer and consumes steer next",
    async (presetId) => {
      let callCount = 0;
      let arrivedResolve!: () => void;
      const arrived = new Promise<void>((resolve) => {
        arrivedResolve = resolve;
      });
      let finishFirstResolve!: () => void;
      const finishFirst = new Promise<void>((resolve) => {
        finishFirstResolve = resolve;
      });

      const ctx = await setupServer(
        async (req) => {
          callCount += 1;
          if (callCount === 1) {
            req.text("partial answer");
            await req.flush();
            arrivedResolve();
            await finishFirst;
            return " complete";
          }
          return "final answer";
        },
        { presetId, sessionId: `steer-stream-after-chunk-${presetId}` },
      );

      const runPromise = ctx.runUntilDone("original prompt");
      await arrived;
      // The live transcript mirrors committed history: wait for the streamed text to land there.
      await waitUntil(async () => (await ctx.committedTexts()).at(-1) === "partial answer");
      ctx.pushUser("steer prompt");
      await new Promise((resolve) => setTimeout(resolve, 20));
      finishFirstResolve();
      await runPromise;

      const reqs = ctx.mainRequests();
      expect(reqs).toHaveLength(2);
      const secondMessages = reqs[1]!.request.messages.map((m) =>
        m instanceof ctx.llm.ContentMessage ? ctx.llm.extractText(m.content) : "",
      );
      expect(secondMessages).toContain("original prompt");
      expect(secondMessages).toContain("partial answer complete");
      expect(secondMessages).toContain("steer prompt");
    },
  );

  it("preempts empty stream on steer without leaving an empty assistant message", async () => {
    let callCount = 0;
    let arrivedResolve!: () => void;
    const arrived = new Promise<void>((resolve) => {
      arrivedResolve = resolve;
    });

    const ctx = await setupServer(
      async (req) => {
        callCount += 1;
        if (callCount === 1) {
          arrivedResolve();
          await new Promise<void>((resolve) => {
            req.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return "";
        }
        return "handled both";
      },
      { presetId: "dsh", sessionId: "steer-stream-empty" },
    );

    const runPromise = ctx.runUntilDone("first prompt");
    await arrived;
    ctx.pushUser("second steer");
    await runPromise;

    const reqs = ctx.mainRequests();
    expect(reqs).toHaveLength(2);
    const assistantsInSecond = reqs[1]!.request.messages.filter(
      (m) => m instanceof ctx.llm.AssistantMessage,
    );
    expect(assistantsInSecond).toHaveLength(0);
    const userTexts = reqs[1]!.request.messages
      .filter((m) => m instanceof ctx.llm.UserMessage)
      .map((m) => ctx.llm.extractText(m.content));
    expect(userTexts).toContain("first prompt");
    expect(userTexts).toContain("second steer");
  });

  it("does not abort an active tool_call stream, and skips unstarted tool dispatch when steerSignal is aborted", async () => {
    let callCount = 0;
    let toolStreamAborted = false;
    let gateRelease!: () => void;
    const gate = new Promise<void>((resolve) => {
      gateRelease = resolve;
    });
    let arrivedResolve!: () => void;
    const arrived = new Promise<void>((resolve) => {
      arrivedResolve = resolve;
    });

    const ctx = await setupServer(
      async (req) => {
        callCount += 1;
        if (callCount === 1) {
          const { llm } = ctx;
          req.chunk(llm.ToolCallStartChunk.create({ index: 0, id: brand<ToolCallId>("call-1"), name: "bash" }));
          await req.flush();
          arrivedResolve();
          req.signal?.addEventListener("abort", () => {
            toolStreamAborted = true;
          });
          await gate;
          const args = JSON.stringify({ description: "Echo", command: "echo hi" });
          req.chunk(llm.ToolCallDeltaChunk.create({ index: 0, delta: args }));
          req.chunk(
            llm.ToolCallEndChunk.create({
              index: 0,
              block: llm.ToolCallBlock.create({ id: brand<ToolCallId>("call-1"), name: "bash", arguments: args }),
            }),
          );
          return "";
        }
        return "done";
      },
      { presetId: "dsh", sessionId: "steer-tool-stream" },
    );

    const runPromise = ctx.runUntilDone("run bash");
    await arrived;
    await waitUntil(async () => (await ctx.committedTexts()).length > 1);
    ctx.pushUser("skip that bash");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(toolStreamAborted).toBe(false);
    gateRelease();
    await runPromise;

    const reqs = ctx.mainRequests();
    expect(reqs).toHaveLength(2);
    const toolResults = reqs[1]!.request.messages.filter(
      (m) => m instanceof ctx.llm.ToolResultMessage,
    );
    expect(toolResults).toHaveLength(1);
    expect(ctx.llm.extractText(toolResults[0]!.content)).toContain("skipped due to user steer");
  });

  it("dsh preset: moves running bash to background, releases job_output, ask_user_question, and wait_agent on steer", async () => {
    let step = 0;

    const ctx = await setupServer(
      async (req) => {
        step += 1;
        if (step === 1) {
          req.toolCall("bash", { description: "Sleep long", command: "sleep 30" });
          return "";
        }
        if (step === 2) {
          const prevResult = ctx.llm.extractText(req.allToolResults.at(-1)!.content);
          const match = /background job (job-\d+)/.exec(prevResult);
          req.toolCall("job_output", { job_id: match![1]!, wait: true, timeout_ms: 30_000 });
          return "";
        }
        if (step === 3) {
          req.toolCall("ask_user_question", {
            questions: [
              {
                id: "q1",
                header: "Choice",
                question: "Pick one",
                options: [{ label: "A", description: "Option A" }],
              },
            ],
          });
          return "";
        }
        if (step === 4) {
          req.toolCall("wait_agent", { timeout_ms: 30_000 });
          return "";
        }
        return "dsh completed";
      },
      { presetId: "dsh", sessionId: "steer-dsh-tools" },
    );

    const dshJobs = await ctx.modules.load<typeof import("../../packages/dsh-jobs/src/index.ts")>(
      "/packages/dsh-jobs/src/index.ts",
    );
    const jobsService = ctx.sessionScope.get(dshJobs.DshJobsService);

    const runPromise = ctx.runUntilDone("start sleep");

    // Step 1: bash running -> steer moves to background job.
    await ctx.waitForToolStart("bash");
    await new Promise((resolve) => setTimeout(resolve, 40));
    ctx.pushUser("move bash to bg");

    // Step 2: job_output(wait: true) -> steer releases wait.
    await ctx.waitForToolStart("job_output");
    await new Promise((resolve) => setTimeout(resolve, 40));
    ctx.pushUser("stop waiting job");

    // Step 3: ask_user_question -> steer cancels pending interaction.
    await waitUntil(() => ctx.sessionInteraction.pending.value.length === 1);
    ctx.pushUser("skip question");

    // Step 4: wait_agent -> steer interrupts wait.
    await ctx.waitForToolStart("wait_agent");
    await new Promise((resolve) => setTimeout(resolve, 40));
    ctx.pushUser("stop waiting agent");

    await runPromise;

    const reqs = ctx.mainRequests();
    expect(reqs).toHaveLength(5);

    const allToolResults = reqs[4]!.request.messages
      .filter((m) => m instanceof ctx.llm.ToolResultMessage)
      .map((m) => ({
        name: (m as any).toolName as string,
        text: ctx.llm.extractText(m.content),
      }));
    expect(allToolResults.find((r) => r.name === "bash")?.text).toContain(
      "moved to background job",
    );
    expect(allToolResults.find((r) => r.name === "job_output")?.text).toContain(
      "[status: running]",
    );
    expect(allToolResults.find((r) => r.name === "wait_agent")?.text).toContain('"timedOut":false');

    for (const job of jobsService.list().filter((j) => j.status === "running")) {
      jobsService.kill(job.id, "test cleanup");
    }
    expect(ctx.sessionInteraction.pending.value).toHaveLength(0);
  }, 15_000);

  it("kimi preset: detaches running Bash, interrupts WaitFor, and dismisses AskUserQuestion on steer", async () => {
    let step = 0;

    const ctx = await setupServer(
      async (req) => {
        step += 1;
        if (step === 1) {
          req.toolCall("Bash", { description: "Long sleep", command: "sleep 30" });
          return "";
        }
        if (step === 2) {
          req.toolCall("WaitFor", { timeout: 60 });
          return "";
        }
        if (step === 3) {
          req.toolCall("AskUserQuestion", {
            questions: [
              {
                header: "Choice",
                question: "Pick one",
                options: [
                  { label: "Alpha", description: "First" },
                  { label: "Beta", description: "Second" },
                ],
              },
            ],
          });
          return "";
        }
        return "kimi completed";
      },
      { presetId: "kimi-coding-agent", sessionId: "steer-kimi-tools" },
    );

    const kimiTools = await ctx.modules.load<
      typeof import("../../packages/kimi-tools/src/index.ts")
    >("/packages/kimi-tools/src/index.ts");
    const taskRegistry = ctx.sessionScope.get(kimiTools.KimiTaskRegistry);

    const runPromise = ctx.runUntilDone("start kimi bash");

    await waitUntil(() => taskRegistry.running().length === 1);
    ctx.pushUser("detach bash");

    await waitUntil(() => ctx.mainRequests().length === 2);
    await new Promise((resolve) => setTimeout(resolve, 60));
    ctx.pushUser("stop waiting");

    await waitUntil(() => ctx.sessionInteraction.pending.value.length === 1);
    ctx.pushUser("cancel question");

    await runPromise;

    const reqs = ctx.mainRequests();
    expect(reqs).toHaveLength(4);
    const toolResults = reqs[3]!.request.messages
      .filter((m) => m instanceof ctx.llm.ToolResultMessage)
      .map((m) => ctx.llm.extractText(m.content));
    expect(
      toolResults.some((t) => t.includes("foreground_detached") || t.includes("background")),
    ).toBe(true);
    expect(toolResults.some((t) => t.includes("interrupted"))).toBe(true);
    expect(toolResults.some((t) => t.includes("answers"))).toBe(true);

    for (const task of taskRegistry.running()) {
      await task.stop("test cleanup");
    }
  });

  it("codex preset: yields running exec_command and write_stdin to background, releases request_user_input and wait_agent on steer", async () => {
    let step = 0;

    const ctx = await setupServer(
      async (req) => {
        step += 1;
        if (step === 1) {
          req.toolCall("exec_command", { cmd: "sleep 30", yield_time_ms: 10_000 });
          return "";
        }
        if (step === 2) {
          const prevText = ctx.llm.extractText(req.allToolResults.at(-1)!.content);
          const match = /session ID (\d+)/.exec(prevText);
          req.toolCall("write_stdin", {
            session_id: Number(match![1]!),
            chars: "",
            yield_time_ms: 10_000,
          });
          return "";
        }
        if (step === 3) {
          req.toolCall("request_user_input", {
            questions: [
              {
                id: "q1",
                header: "Mode",
                question: "Select mode",
                options: [
                  { label: "Fast", description: "Fast mode" },
                  { label: "Safe", description: "Safe mode" },
                ],
              },
            ],
          });
          return "";
        }
        if (step === 4) {
          req.toolCall("wait_agent", { timeout_ms: 30_000 });
          return "";
        }
        return "codex completed";
      },
      { presetId: "codex", sessionId: "steer-codex-tools" },
    );

    const runPromise = ctx.runUntilDone("start codex exec");

    await ctx.waitForToolStart("exec_command");
    await new Promise((resolve) => setTimeout(resolve, 40));
    ctx.pushUser("yield exec");

    await ctx.waitForToolStart("write_stdin");
    await new Promise((resolve) => setTimeout(resolve, 40));
    ctx.pushUser("yield write_stdin");

    await waitUntil(() => ctx.sessionInteraction.pending.value.length === 1);
    ctx.pushUser("skip input");

    await ctx.waitForToolStart("wait_agent");
    await new Promise((resolve) => setTimeout(resolve, 40));
    ctx.pushUser("stop wait_agent");

    await runPromise;

    const reqs = ctx.mainRequests();
    expect(reqs).toHaveLength(5);
    const allToolResults = reqs[4]!.request.messages
      .filter((m) => m instanceof ctx.llm.ToolResultMessage)
      .map((m) => ({
        name: (m as any).toolName as string,
        text: ctx.llm.extractText(m.content),
      }));
    expect(allToolResults.find((r) => r.name === "exec_command")?.text).toContain(
      "Process running with session ID",
    );
    expect(allToolResults.find((r) => r.name === "write_stdin")?.text).toContain(
      "Process running with session ID",
    );
    expect(allToolResults.find((r) => r.name === "request_user_input")?.text).toContain(
      '"answers":{}',
    );
    expect(allToolResults.find((r) => r.name === "wait_agent")?.text).toContain(
      "Wait interrupted by new input.",
    );
  }, 15_000);

  it("pi preset: keeps ordinary bash tool running on steer and delivers steer in the next step", async () => {
    let step = 0;

    const ctx = await setupServer(
      async (req) => {
        step += 1;
        if (step === 1) {
          req.toolCall("bash", { command: "sleep 0.15 && echo pi-ok" });
          return "";
        }
        return "pi completed";
      },
      { presetId: "pi-coding-agent", sessionId: "steer-pi-tools" },
    );

    const runPromise = ctx.runUntilDone("run pi bash");
    await waitUntil(() => ctx.mainRequests().length === 1);
    await new Promise((resolve) => setTimeout(resolve, 40));
    ctx.pushUser("pi steer message");

    await runPromise;

    const reqs = ctx.mainRequests();
    expect(reqs).toHaveLength(2);
    const secondMsgs = reqs[1]!.request.messages;
    const toolResult = secondMsgs.find((m) => m instanceof ctx.llm.ToolResultMessage);
    expect(toolResult && ctx.llm.extractText(toolResult.content)).toContain("pi-ok");
    const userTexts = secondMsgs
      .filter((m) => m instanceof ctx.llm.UserMessage)
      .map((m) => ctx.llm.extractText(m.content));
    expect(userTexts).toContain("pi steer message");
  });

  it("manual release: tracks releasableCallIds via acceptRelease and releases running dsh bash without steer input", async () => {
    let step = 0;

    const ctx = await setupServer(
      async (req) => {
        step += 1;
        if (step === 1) {
          req.toolCall("bash", { description: "Long sleep", command: "sleep 30" });
          return "";
        }
        return "continued after manual release";
      },
      { presetId: "dsh", sessionId: "manual-release-dsh" },
    );

    const dshJobs = await ctx.modules.load<typeof import("../../packages/dsh-jobs/src/index.ts")>(
      "/packages/dsh-jobs/src/index.ts",
    );
    const jobsService = ctx.sessionScope.get(dshJobs.DshJobsService);

    const toolCallMod = await ctx.modules.load<typeof import("../../packages/tool-call/src/index.ts")>(
      "/packages/tool-call/src/index.ts",
    );
    const toolCallService = ctx.sessionScope.get(toolCallMod.ToolCallService);

    const runPromise = ctx.runUntilDone("run long bash");
    await waitUntil(() => toolCallService.releasableCallIds.length === 1);
    const callId = toolCallService.releasableCallIds[0]!;
    expect(toolCallService.release(callId)).toBe(true);
    expect(toolCallService.releasableCallIds).toEqual([]);

    await runPromise;

    const reqs = ctx.mainRequests();
    expect(reqs).toHaveLength(2);
    const toolResult = reqs[1]!.request.messages.find(
      (m) => m instanceof ctx.llm.ToolResultMessage,
    );
    expect(toolResult && ctx.llm.extractText(toolResult.content)).toContain(
      "moved to background job",
    );
    expect(toolCallService.releasableCallIds).toEqual([]);

    for (const job of jobsService.list().filter((j) => j.status === "running")) {
      jobsService.kill(job.id, "test cleanup");
    }
  });

  it("manual release: does not mark non-releasable tools (e.g. pi bash) in releasableCallIds", async () => {
    let step = 0;

    const ctx = await setupServer(
      async (req) => {
        step += 1;
        if (step === 1) {
          req.toolCall("bash", { command: "sleep 0.12 && echo pi-non-releasable" });
          return "";
        }
        return "pi finished";
      },
      { presetId: "pi-coding-agent", sessionId: "manual-release-pi" },
    );

    const runPromise = ctx.runUntilDone("run pi bash");
    await ctx.waitForToolStart("bash");
    expect(ctx.toolCallService.releasableCallIds).toEqual([]);
    await runPromise;

    const reqs = ctx.mainRequests();
    expect(reqs).toHaveLength(2);
    const toolResult = reqs[1]!.request.messages.find(
      (m) => m instanceof ctx.llm.ToolResultMessage,
    );
    expect(toolResult && ctx.llm.extractText(toolResult.content)).toContain("pi-non-releasable");
  });
});
