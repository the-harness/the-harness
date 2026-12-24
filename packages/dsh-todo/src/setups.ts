import { defineSetup, inject, optionalInject } from "@harness/di";
import { ToolCallService } from "@harness/tool-call";
import { createTodoWriteTool, DshTodoService } from "./index.ts";

export const useTodoWriteTool = defineSetup(() => {
  const todo = optionalInject(DshTodoService);
  inject(ToolCallService).useTool(createTodoWriteTool(todo));
});
