import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { KimiTodoService, KimiTodoStateField } from "./index.ts";

export const useKimiTodoContextHook = defineSetup(() => {
  const context = inject(Context);
  const todo = inject(KimiTodoService);
  context.hooks.batch.use((messages, next) => {
    const batch = next(messages);
    batch.meta.set(KimiTodoStateField, [...todo.todos]);
    return batch;
  });
});
