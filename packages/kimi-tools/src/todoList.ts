// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { type KimiTodoService, renderTodoList, todoProgress, type KimiTodoProgress } from "@harness/kimi-todo";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { z } from "zod";
import { kimiTool } from "./tool.ts";

const TODO_LIST_DESCRIPTION = [
  "Use this tool to maintain a structured TODO list as you work through a multi-step task. Use it proactively and often when progress tracking helps the current work. The list is shown to the user as a live progress panel, so keep it in step with what you have actually done. This is especially useful in long-running investigations and implementation tasks with several tool calls; in plan mode, write the plan to the plan file rather than tracking it here.",
  "",
  "**When to use:**",
  "- Multi-step tasks that span several tool calls",
  "- Tracking investigation progress across a large codebase search",
  "- Planning a sequence of edits before making them",
  "- After receiving new multi-step instructions, capture the requirements as todos",
  "",
  "**When NOT to use:**",
  "- Single-shot answers that complete in one or two tool calls",
  "- Trivial requests where tracking adds no clarity",
  "- Purely conversational or informational replies",
  "",
  "**Keeping it current:**",
  "- Before you start a tracked task, mark it `in_progress`; while work is underway, keep exactly one task `in_progress`.",
  "- As soon as a task is finished, mark it `done`, before you start the next one. Do not batch completions at the end.",
  "- Before you write your final message, make sure the list matches what you actually did.",
  "- An update can go in the same response as your next tool call; it does not need a step of its own.",
  "- Do not re-send an unchanged list. If you are stuck and no available tool can move any task forward, tell the user instead of re-ordering the same todos.",
  "",
  "**How to use:**",
  "- Call with `todos: [...]` to replace the full list. Statuses: pending / in_progress / done.",
  "- Call with no `todos` argument to retrieve the current list without changing it.",
  "- Call with `todos: []` to clear the list.",
  "- Keep titles short and actionable (e.g. \"Read session-control.ts\", \"Add planMode flag to TurnManager\").",
  "- Never mark a task `done` if tests are failing, implementation is partial, unresolved errors remain, or required files/dependencies could not be found.",
  "- If you encounter a blocker, keep the blocked task `in_progress` or add a new pending task describing what must be resolved.",
  "",
].join("\n");

const todoItemSchema = z.object({
  title: z.string().min(1).describe("Short, actionable title for the todo."),
  status: z.enum(["pending", "in_progress", "done"]).describe("Current status of the todo."),
});

export const todoListParameters = z.object({
  todos: z
    .array(todoItemSchema)
    .optional()
    .describe(
      "The updated todo list. Omit to read the current todo list without making changes. Pass an empty array to clear the list.",
    ),
});

function nextStepHint(progress: KimiTodoProgress): string | undefined {
  if (progress.open === 0) return undefined;
  const [current, ...others] = progress.inProgress;
  if (current === undefined) {
    return "No item is in_progress. Mark the one you are working on as in_progress.";
  }
  if (others.length > 0) {
    return "Several items are in_progress. Keep only the one you are working on now in_progress.";
  }
  if (progress.open === 1) {
    return `"${current.title}" is the last open item. Once it is finished, mark it done before you write your final message; if it stays blocked or unfinished, keep it in_progress and say what remains in your reply.`;
  }
  return `When "${current.title}" is finished, mark it done and set the next item in_progress; that update can go in the same response as your next tool call.`;
}

export function createTodoListTool(todo: KimiTodoService) {
  return kimiTool({
    name: "TodoList",
    description: TODO_LIST_DESCRIPTION,
    parameters: todoListParameters,
    execute(args, ctx) {
      if (args.todos === undefined) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: renderTodoList(todo.todos) })],
        });
      }

      todo.set(args.todos.map((item) => ({ title: item.title, status: item.status })));
      const stored = todo.todos;
      if (stored.length === 0) {
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [TextBlock.create({ text: "Todo list cleared." })],
        });
      }

      const updated = `Todo list updated.\n${renderTodoList(stored)}`;
      const hint = nextStepHint(todoProgress(stored));
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: hint === undefined ? updated : `${updated}\n\n${hint}` })],
      });
    },
  });
}
