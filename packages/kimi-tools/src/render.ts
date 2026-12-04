import { inject } from "@harness/di";
import { ToolResultMessage } from "@harness/llm";
import { ToolCallService } from "@harness/tool-call";
import { DEFAULT_TOOL_RESULTS_DIR, renderToolResultForModel } from "./result.ts";

export interface KimiToolResultOptions {
  /** 超长工具结果的落盘目录。 */
  readonly directory?: string;
}

export function useKimiToolResults(options: KimiToolResultOptions = {}): void {
  const toolCall = inject(ToolCallService);
  const directory = options.directory ?? DEFAULT_TOOL_RESULTS_DIR;

  toolCall.hooks.execute.use(async ({ call }, next) => {
    const start = Date.now();
    const message = await next();
    const durationMs = Date.now() - start;
    const content = await renderToolResultForModel(
      message.content,
      {
        toolName: call.name,
        toolCallId: call.id,
        isError: message.isError === true,
        durationMs,
      },
      directory,
    );
    return ToolResultMessage.create({
      id: message.id,
      meta: message.meta,
      toolCallId: message.toolCallId,
      toolName: message.toolName,
      content,
      isError: message.isError,
    });
  });
}
