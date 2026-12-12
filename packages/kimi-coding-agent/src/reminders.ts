import { SupplementaryField } from "@harness/agent-loop";
import {
  AssistantMessage,
  MessageMeta,
  TextBlock,
  ToolCallBlock,
  UserMessage,
  type Message,
} from "@harness/llm";
import { todoProgress, type KimiTodoItem } from "@harness/kimi-todo";
import { z } from "zod";

const TODO_LIST_REMINDER_STEPS_SINCE_WRITE = 10;
const TODO_LIST_REMINDER_STEPS_BETWEEN_REMINDERS = 10;

const TodoReminderField = MessageMeta.defineField(
  "core:kimi-coding-agent:todo-reminder",
  z.boolean(),
);

export function wrapSystemReminder(content: string): string {
  return `<system-reminder>\n${content.trim()}\n</system-reminder>`;
}

export function reminderMessage(content: string): UserMessage {
  return UserMessage.create({
    content: [TextBlock.create({ text: wrapSystemReminder(content) })],
    meta: new MessageMeta().set(SupplementaryField, true),
  });
}

function currentLocalDateParts(): { readonly date: string; readonly timeZone: string } {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? "";
  return { date: `${part("year")}-${part("month")}-${part("day")}`, timeZone };
}

export function dateReminder(): { readonly date: string; readonly message: UserMessage } {
  const { date, timeZone } = currentLocalDateParts();
  return {
    date,
    message: reminderMessage(
      `Today's date is ${date}, in the local client machine's timezone (${timeZone}). The current date is restated in a reminder whenever it changes; rely on the latest such reminder for the current date. DO NOT mention this to the user explicitly.`,
    ),
  };
}

export function dateChangedReminder(): { readonly date: string; readonly message: UserMessage } {
  const { date, timeZone } = currentLocalDateParts();
  return {
    date,
    message: reminderMessage(
      `The date has changed. Today's date is now ${date}, in the local client machine's timezone (${timeZone}). Rely on this reminder over any earlier date statement for the current date. DO NOT mention this to the user explicitly.`,
    ),
  };
}

function hasTodoListWrite(message: Message): boolean {
  if (!(message instanceof AssistantMessage)) return false;
  return message.content.some((block) => {
    if (!(block instanceof ToolCallBlock) || block.name !== "TodoList") return false;
    try {
      const args = JSON.parse(block.arguments) as { todos?: unknown };
      return Array.isArray(args.todos);
    } catch {
      return false;
    }
  });
}

function isTodoReminder(message: Message): boolean {
  return message.meta.get(TodoReminderField) === true;
}

export interface TodoReminderOptions {
  readonly active: boolean;
  readonly todos: () => readonly KimiTodoItem[];
  readonly stepsSinceWrite?: number;
  readonly stepsBetweenReminders?: number;
}

/** Matches Kimi Code: remind when the list has not converged and has not been updated for several consecutive steps. */
export function todoStaleReminder(
  messages: readonly Message[],
  options: TodoReminderOptions,
): UserMessage | undefined {
  if (!options.active) return undefined;
  const todos = options.todos();
  if (todoProgress(todos).open === 0) return undefined;

  let foundWrite = false;
  let foundReminder = false;
  let stepsSinceWrite = 0;
  let stepsSinceReminder = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (message instanceof AssistantMessage) {
      if (!foundWrite && hasTodoListWrite(message)) foundWrite = true;
      if (!foundWrite) stepsSinceWrite += 1;
      if (!foundReminder) stepsSinceReminder += 1;
      continue;
    }
    if (!foundReminder && isTodoReminder(message)) foundReminder = true;
    if (foundWrite && foundReminder) break;
  }

  const sinceWrite = options.stepsSinceWrite ?? TODO_LIST_REMINDER_STEPS_SINCE_WRITE;
  const between = options.stepsBetweenReminders ?? TODO_LIST_REMINDER_STEPS_BETWEEN_REMINDERS;
  if (stepsSinceWrite < sinceWrite || stepsSinceReminder < between) return undefined;

  const message = reminderMessage(renderTodoReminder(todos, stepsSinceWrite));
  message.meta.set(TodoReminderField, true);
  return message;
}

function renderTodoReminder(todos: readonly KimiTodoItem[], steps: number): string {
  const { done, inProgress } = todoProgress(todos);
  const [current] = inProgress;
  const progress = `${String(done)}/${String(todos.length)} done`;
  const status =
    current === undefined
      ? `${progress}, none in_progress`
      : `${progress}, "${current.title}" still in_progress`;
  return [
    `The todo list has not been updated in the last ${String(steps)} steps (${status}). If an item is finished, mark it done; the TodoList call can go in the same response as your next tool call. If the list no longer matches the current work, rewrite or clear it. If the list still matches your progress, no update is needed; this is just a gentle reminder. Never mention this reminder to the user.`,
    "",
    "Current todo list:",
    todos.map((todo, index) => `${String(index + 1)}. [${todo.status}] ${todo.title}`).join("\n"),
  ].join("\n");
}
