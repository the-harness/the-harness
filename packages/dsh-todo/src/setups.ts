import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { ToolCallService } from "@harness/tool-call";
import { createTodoWriteTool, DshTodoService, DshTodoStateField } from "./index.ts";

export const useDshTodoRunEndHook = defineSetup(() => {
  const todo = inject(DshTodoService);
  inject(ChatControlService).hooks.runEnd.use((_end, next) => {
    next();
    todo.todos.value = [];
  });
});

export const useTodoWriteTool = defineSetup(() => {
  const todo = optionalInject(DshTodoService);
  inject(ToolCallService).useTool(createTodoWriteTool(todo));
  const context = optionalInject(Context);
  if (context && todo) {
    context.hooks.batch.use((messages, next) => {
      const batch = next(messages);
      batch.meta.set(DshTodoStateField, [...todo.todos.value]);
      return batch;
    });
  }
});
