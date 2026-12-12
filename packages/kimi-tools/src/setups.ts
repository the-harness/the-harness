import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { KimiTodoService, KimiTodoStateField } from "@harness/kimi-todo";
import { ToolResultMessage } from "@harness/llm";
import { ModelSelectionService } from "@harness/model-selection";
import { SkillsService } from "@harness/skills";
import { ToolCallService } from "@harness/tool-call";
import { SessionInteractionService } from "@harness/user-interaction";
import { WebSearchService } from "@harness/web-search";
import { createAskUserQuestionTool } from "./askUserQuestion.ts";
import { createBashTool } from "./bash.ts";
import { createEditTool } from "./edit.ts";
import { createFetchUrlTool } from "./fetchUrl.ts";
import { createGlobTool } from "./glob.ts";
import { createGrepTool } from "./grep.ts";
import { createToolPathResolver } from "./path.ts";
import { createReadTool } from "./read.ts";
import { createReadMediaFileTool } from "./readMediaFile.ts";
import { resolveKimiDataDir } from "./dataDir.ts";
import { renderToolResultForModel } from "./result.ts";
import { createSkillTool, getPendingSkillReminders } from "./skill.ts";
import {
  createTaskListTool,
  createTaskOutputTool,
  createTaskStopTool,
  createWaitForTool,
  KimiTaskRegistry,
  subscribeTaskNotifications,
} from "./task.ts";
import { createTodoListTool } from "./todoList.ts";
import { createWebSearchTool } from "./webSearch.ts";
import { createWriteTool } from "./write.ts";

export interface KimiToolResultOptions {
  readonly directory?: string;
}

export const useKimiToolResults = defineSetup((options: KimiToolResultOptions = {}) => {
  const sessionId = optionalInject(Context)?.id;
  const directory = options.directory ?? resolveKimiDataDir("tool-results", sessionId);
  inject(ToolCallService).hooks.execute.use(async ({ call }, next) => {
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
});

export const useReadTool = defineSetup(() => {
  const toolCall = inject(ToolCallService);
  toolCall.useTool(createReadTool(createToolPathResolver(inject(CwdService)), toolCall));
});

export const useWriteTool = defineSetup(() => {
  inject(ToolCallService).useTool(createWriteTool(createToolPathResolver(inject(CwdService))));
});

export const useEditTool = defineSetup(() => {
  inject(ToolCallService).useTool(createEditTool(createToolPathResolver(inject(CwdService))));
});

export const useGrepTool = defineSetup(() => {
  const cwdService = inject(CwdService);
  inject(ToolCallService).useTool(createGrepTool(cwdService, createToolPathResolver(cwdService)));
});

export const useGlobTool = defineSetup(() => {
  const cwdService = inject(CwdService);
  inject(ToolCallService).useTool(createGlobTool(cwdService, createToolPathResolver(cwdService)));
});

export const useBashTool = defineSetup(() => {
  inject(ToolCallService).useTool(createBashTool(inject(CwdService), inject(KimiTaskRegistry)));
});

export const useKimiTaskNotifications = defineSetup(() => {
  subscribeTaskNotifications(inject(KimiTaskRegistry), inject(Context));
});

export const useTaskListTool = defineSetup(() => {
  inject(ToolCallService).useTool(createTaskListTool(inject(KimiTaskRegistry)));
});

export const useTaskOutputTool = defineSetup(() => {
  inject(ToolCallService).useTool(createTaskOutputTool(inject(KimiTaskRegistry)));
});

export const useTaskStopTool = defineSetup(() => {
  inject(ToolCallService).useTool(createTaskStopTool(inject(KimiTaskRegistry)));
});

export const useWaitForTool = defineSetup(() => {
  inject(ToolCallService).useTool(createWaitForTool(inject(KimiTaskRegistry)));
});

export const useReadMediaFileTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createReadMediaFileTool(createToolPathResolver(inject(CwdService))),
  );
});

export const useTodoListTool = defineSetup(() => {
  const todo = inject(KimiTodoService);
  inject(ToolCallService).useTool(createTodoListTool(todo));
  optionalInject(Context)?.hooks.batch.use((messages, next) => {
    const batch = next(messages);
    batch.meta.set(KimiTodoStateField, [...todo.todos]);
    return batch;
  });
});

export const useKimiSkillReminderHook = defineSetup(() => {
  const loop = optionalInject(AgentLoop);
  const context = optionalInject(Context);
  if (!loop || !context) return;
  const reminders = getPendingSkillReminders(context);
  loop.hooks.batchMessages.use((_history, next) => {
    if (reminders.length > 0) context.pending.messages.push(...reminders.splice(0));
    return next();
  });
});

export const useSkillTool = defineSetup(() => {
  const loop = optionalInject(AgentLoop);
  const context = optionalInject(Context);
  inject(ToolCallService).useTool(
    createSkillTool(inject(SkillsService), inject(CwdService), context, loop !== undefined),
  );
});

export const useWebSearchTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createWebSearchTool(inject(WebSearchService), inject(ModelSelectionService)),
  );
});

export const useFetchUrlTool = defineSetup(() => {
  inject(ToolCallService).useTool(createFetchUrlTool());
});

export const useAskUserQuestionTool = defineSetup(() => {
  inject(ToolCallService).useTool(
    createAskUserQuestionTool(optionalInject(SessionInteractionService)),
  );
});
