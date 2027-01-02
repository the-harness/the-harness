import { tmpdir } from "node:os";
import { join } from "node:path";
import { inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { PtcNamespacesService } from "@harness/ptc-namespaces";
import { PtcTasksService } from "@harness/ptc-tasks";
import { SessionDigestService } from "@harness/session-digest";
import { type ToolExecutionContext } from "@harness/tool-call";
import { onScopeDispose } from "reactivity";
import { formatPtcLogEntryLines, renderPtcLogs } from "./log.ts";
import { PTC_DEFAULT_TIMEOUT_MS, PTC_MAX_TIMEOUT_MS, PtcToolResultMessage } from "./types.ts";
import { createPtcVm, type PtcVm } from "./vm.ts";

export interface RunCodeInput {
  readonly code: string;
  readonly description: string;
  readonly timeout?: number;
}

export class ThePtcService {
  private readonly registry = inject(PtcNamespacesService);
  private readonly sessionDigest = optionalInject(SessionDigestService);
  private readonly ptcTasks = optionalInject(PtcTasksService);
  private queueTail: Promise<void> = Promise.resolve();
  private vm: PtcVm | undefined;

  constructor() {
    onScopeDispose(() => {
      this.vm?.dispose();
      this.vm = undefined;
    });
  }

  get scratchDir(): string {
    return this.sessionDigest
      ? join(tmpdir(), "the-ptc-spill", this.sessionDigest.id)
      : join(tmpdir(), "the-ptc-spill");
  }

  renderDescription(): string {
    return [
      "Execute JavaScript code in an isolated Node VM to orchestrate registered SDK namespaces.",
      `- First line MUST be a pragma: \`// @run_code: {"description": "short summary", "timeout": ${PTC_DEFAULT_TIMEOUT_MS}}\` (\`description\` required, \`timeout\` optional, max ${PTC_MAX_TIMEOUT_MS}ms).`,
      "- Pure JavaScript only (top-level `await` supported; top-level `return` is NOT supported).",
      "- Each call runs in a fresh, stateless VM context.",
      "- Call `inspect(...values)` to emit text, objects, or image blocks back to you (`console.log` is not captured).",
      "- Long outputs are saved to a scratch file with a head/tail preview.",
    ].join("\n");
  }

  private async enqueue<T>(abortSignal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    if (abortSignal.aborted) {
      throw new Error("Execution aborted");
    }
    const prev = this.queueTail;
    let release!: () => void;
    this.queueTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    try {
      await new Promise<void>((resolve, reject) => {
        if (abortSignal.aborted) {
          reject(new Error("Execution aborted"));
          return;
        }
        const onAbort = () => reject(new Error("Execution aborted"));
        abortSignal.addEventListener("abort", onAbort, { once: true });
        prev.then(() => {
          abortSignal.removeEventListener("abort", onAbort);
          resolve();
        });
      });
      return await fn();
    } finally {
      void prev.then(release);
    }
  }

  async runCode(input: RunCodeInput, ctx: ToolExecutionContext): Promise<PtcToolResultMessage> {
    return this.enqueue(ctx.abortSignal, async () => {
      const releaseSignal = ctx.acceptRelease();
      const vmInstance = (this.vm ??= createPtcVm(this.registry.namespaces));
      const result = await vmInstance.run({
        code: input.code,
        timeoutMs: input.timeout,
        abortSignal: ctx.abortSignal,
        releaseSignal,
        onLog: (entry) => {
          ctx.reportOutput(`${formatPtcLogEntryLines(entry).join("\n")}\n`);
        },
      });

      const renderedBlocks = renderPtcLogs({
        entries: result.logs,
        callId: ctx.callId,
        scratchDir: this.scratchDir,
      });

      const seconds = (result.wallTimeMs / 1000).toFixed(2);
      const textPreview = renderedBlocks
        .filter((b): b is TextBlock => b instanceof TextBlock)
        .map((b) => b.text)
        .join("\n");

      if (result.released) {
        if (this.ptcTasks && result.completion) {
          const taskId = this.ptcTasks.adopt(input.description, result.completion, result.cancel);
          const header = `Released to background as ${taskId} (${seconds}s)`;
          const content =
            renderedBlocks.length > 0
              ? [TextBlock.create({ text: header }), ...renderedBlocks]
              : [TextBlock.create({ text: `${header}\n\n(no output yet)` })];
          return PtcToolResultMessage.create({
            toolCallId: ctx.callId,
            toolName: ctx.toolName,
            content,
            wallTimeMs: result.wallTimeMs,
            ptcStatus: "ok",
          });
        }
        result.cancel?.();
        return PtcToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [
            TextBlock.create({
              text: textPreview
                ? `Execution released (${seconds}s)\n\n${textPreview}`
                : `Execution released (${seconds}s)`,
            }),
          ],
          isError: true,
          wallTimeMs: result.wallTimeMs,
          ptcStatus: "aborted",
          ptcError: "Execution released",
        });
      }

      if (result.error !== undefined) {
        const ptcStatus = result.timedOut ? "timeout" : result.aborted ? "aborted" : "error";
        const prefix = result.timedOut
          ? `Execution timed out (${seconds}s): ${result.error}`
          : result.aborted
            ? `Execution aborted (${seconds}s)`
            : `Execution failed (${seconds}s): ${result.error}`;
        const fullErrorText = textPreview ? `${prefix}\n\n${textPreview}` : prefix;
        return PtcToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: fullErrorText })],
          isError: true,
          wallTimeMs: result.wallTimeMs,
          ptcStatus,
          ptcError: result.error,
        });
      }

      if (renderedBlocks.length === 0) {
        return PtcToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: `Completed in ${seconds}s\n\n(no output)` })],
          wallTimeMs: result.wallTimeMs,
          ptcStatus: "ok",
        });
      }

      const headerText = `Completed in ${seconds}s`;
      const content =
        renderedBlocks[0] instanceof TextBlock && renderedBlocks.length === 1
          ? [TextBlock.create({ text: `${headerText}\n\n${renderedBlocks[0].text}` })]
          : [TextBlock.create({ text: headerText }), ...renderedBlocks];
      return PtcToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content,
        wallTimeMs: result.wallTimeMs,
        ptcStatus: "ok",
      });
    });
  }
}
