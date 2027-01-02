import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";
import {
  deepSeekFixtureEnv,
  startDeepSeekSseServer,
  type DeepSeekSseServer,
} from "./deepseek-fixture.ts";
import { ensureBuiltPiCli, usePiTestDir } from "./cli-build.ts";

it(
  "restores uncompressed context when navigating to an entry before compaction",
  { timeout: 60_000 },
  () => verifyPreCompactionBranch("manual"),
);

it.each(["threshold", "overflow"] as const)(
  "restores uncompressed context when navigating to an entry before %s compaction",
  { timeout: 60_000 },
  verifyPreCompactionBranch,
);

async function verifyPreCompactionBranch(reason: "manual" | "threshold" | "overflow") {
  const temp = usePiTestDir("pi-cli-tree-compaction-");
  const agent = join(temp, "agent");
  const extension = join(temp, "tree.ts");
  const requests: { system?: unknown; messages: { role: string }[]; tools?: { name: string }[] }[] = [];
  const paths: (string | undefined)[] = [];
  const summaryRequests: typeof requests = [];
  const cachedInput = reason === "manual" ? 100_000 : 0;
  const contextTokens = cachedInput + 25;
  let overflowed = false;
  let provider: DeepSeekSseServer | undefined;
  let client: RpcClient | undefined;
  try {
    mkdirSync(agent);
    writeFileSync(
      join(agent, "settings.json"),
      JSON.stringify({
        compaction: {
          enabled: reason === "manual",
          keepRecentTokens: 20,
          reserveTokens:
            reason === "overflow" ? 0 : 1_048_576 - (reason === "manual" ? 150_000 : 100),
        },
        retry: { enabled: true, baseDelayMs: 1, maxRetries: 1 },
      }),
    );
    writeFileSync(
      extension,
      `
      export default function(pi) {
        pi.on("before_agent_start", ({ prompt }) => {
          if (prompt?.startsWith("ORIGINAL-MARKER")) pi.setActiveTools(["read"]);
          if (prompt?.startsWith("Latest question")) pi.setActiveTools(["write"]);
        });
        pi.registerCommand("goto", {
          description: "Select a Pi session entry",
          handler: (args, ctx) => ctx.navigateTree(args),
        });
        pi.registerCommand("goto-summary", {
          description: "Select a Pi session entry with a summary",
          handler: (args, ctx) => ctx.navigateTree(args, { summarize: true }),
        });
        pi.registerCommand("usage", {
          description: "Record context usage",
          handler: (_args, ctx) => pi.appendEntry("context-usage", ctx.getContextUsage()),
        });
      }
    `,
    );
    provider = await startDeepSeekSseServer(({ request, response, body: raw }) => {
      const body = raw as (typeof requests)[number];
      requests.push(body);
      paths.push(request.url);
      const system = JSON.stringify([
        body.system,
        ...body.messages.filter(({ role }) => role === "system"),
      ]);
      const summarizing = system.includes("context summarization assistant");
      const lastUser = body.messages.findLast(({ role }) => role === "user");
      const inputTokens =
        reason === "threshold" && !summarizing && JSON.stringify(lastUser).includes("Latest question")
          ? 1_000
          : 20;
      if (summarizing) summaryRequests.push(body);
      if (summarizing && summaryRequests.length === 1) {
        // Let the error reach Pi’s summarization retry policy.
        response.writeHead(529, { "content-type": "application/json", "x-should-retry": "false" });
        response.end(
          JSON.stringify({
            type: "error",
            error: { type: "overloaded_error", message: "overloaded_error" },
          }),
        );
        return;
      }
      if (
        reason === "overflow" &&
        !overflowed &&
        !summarizing &&
        JSON.stringify(body.messages).includes("After compaction")
      ) {
        overflowed = true;
        response.writeHead(400, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            type: "error",
            error: { type: "invalid_request_error", message: "maximum context length exceeded" },
          }),
        );
        return;
      }
      const text = summarizing
        ? "COMPACTION-MARKER"
        : system.includes("Summarize the branch being left")
          ? "BRANCH-SUMMARY-MARKER"
          : `Reply ${requests.length}`;
      return {
        id: "msg_tree",
        text,
        inputTokens,
        outputTokens: 5,
        cacheReadInputTokens: summarizing ? 0 : cachedInput,
      };
    });
    const rpc = new RpcClient({
      cliPath: ensureBuiltPiCli(),
      cwd: temp,
      env: {
        ...process.env,
        ...deepSeekFixtureEnv(provider.origin),
        PI_CODING_AGENT_DIR: agent,
      },
      model: "deepseek-flash",
      args: ["--session-dir", join(temp, "sessions"), "-e", extension],
    });
    client = rpc;
    await rpc.start();

    async function turn(text: string) {
      const [, disposition] = await Promise.all([rpc.waitForIdle(15_000), rpc.prompt(text)]);
      expect(disposition).toBe("started");
      return JSON.stringify(requests.at(-1)?.messages);
    }

    await turn("ORIGINAL-MARKER " + "old material ".repeat(200));
    await turn("Earlier question " + "more details ".repeat(100));
    const { entries } = await rpc.getEntries();
    const earlier = entries.findLast(
      (entry) => entry.type === "message" && entry.message.role === "assistant",
    );
    if (!earlier) throw new Error("Expected an assistant entry before compaction");
    await turn("Latest question " + "retained text ".repeat(20));
    const lifecycle: unknown[] = [];
    const unsubscribe = rpc.onEvent((event) => {
      if (event.type === "compaction_start") lifecycle.push([event.type, event.reason]);
      if (event.type === "summarization_retry_scheduled") {
        lifecycle.push([event.type, event.attempt, event.maxAttempts, event.delayMs]);
      }
      if (event.type === "summarization_retry_attempt_start") {
        lifecycle.push([event.type, event.source, event.source === "compaction" && event.reason]);
      }
      if (event.type === "summarization_retry_finished") lifecycle.push([event.type]);
      if (event.type === "compaction_end") {
        lifecycle.push([
          event.type,
          event.reason,
          event.aborted,
          event.willRetry,
          event.result?.summary,
        ]);
      }
    });
    let compacted: string;
    try {
      if (reason === "manual") {
        expect(summaryRequests).toHaveLength(0);
        expect((await rpc.getSessionStats()).contextUsage?.tokens).toBe(contextTokens);
        expect(await rpc.compact()).toMatchObject({
          summary: "COMPACTION-MARKER",
          tokensBefore: contextTokens,
        });
        expect(await rpc.prompt("/usage")).toBe("handled");
        const usage = (await rpc.getSessionStats()).contextUsage;
        expect(usage).toMatchObject({ tokens: null, percent: null });
        expect((await rpc.getEntries()).entries).toContainEqual(
          expect.objectContaining({
            type: "custom",
            customType: "context-usage",
            data: usage,
          }),
        );
      } else await rpc.setAutoCompaction(true);
      compacted = await turn("After compaction");
    } finally {
      unsubscribe();
    }
    expect(lifecycle).toEqual([
      ["compaction_start", reason],
      ["summarization_retry_scheduled", 1, 1, 1],
      ["summarization_retry_attempt_start", "compaction", reason],
      ["summarization_retry_finished"],
      ["compaction_end", reason, false, reason === "overflow", "COMPACTION-MARKER"],
    ]);
    expect(summaryRequests).toHaveLength(2);
    expect(summaryRequests[0]).toEqual(summaryRequests[1]);
    expect(paths.every((path) => path === "/anthropic/v1/messages")).toBe(true);
    if (reason === "overflow") {
      const summarized = JSON.stringify(summaryRequests[0]?.messages);
      expect(summarized).toContain("Latest question");
      expect(summarized).not.toContain("After compaction");
    }
    expect(
      (await rpc.getEntries()).entries.some(
        (entry) => entry.type === "compaction" && entry.summary === "COMPACTION-MARKER",
      ),
    ).toBe(true);
    expect(compacted).toContain("COMPACTION-MARKER");
    expect(compacted).not.toContain("ORIGINAL-MARKER");
    expect(requests.at(-1)?.tools?.map(({ name }) => name)).toEqual(["write"]);
    expect((await rpc.getSessionStats()).contextUsage?.tokens).toBe(contextTokens);

    await rpc.setAutoCompaction(false);
    expect(
      await rpc.prompt(`/${reason === "manual" ? "goto-summary" : "goto"} ${earlier.id}`),
    ).toBe("handled");
    const selected = await turn("From the earlier branch");
    expect(selected).toContain("ORIGINAL-MARKER");
    expect(selected).not.toContain("COMPACTION-MARKER");
    expect(selected).not.toContain("Latest question");
    expect(requests.at(-1)?.tools?.map(({ name }) => name)).toEqual(["read"]);
    if (reason === "manual") {
      expect(selected).toContain(
        "The user explored a different conversation branch before returning here.",
      );
      expect(selected).toContain("BRANCH-SUMMARY-MARKER");
    }
  } finally {
    await client?.stop();
    await provider?.close();
  }
}
