import { UiComposerService } from "@harness/chat-composer/ui";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { ImageBlock, TextBlock, UserMessage } from "@harness/llm";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { appScope } from "./app-scope.ts";

let finish: (() => void) | undefined;
let executions = 0;
let rejectCommand: (() => void) | undefined;
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYfcAAAAASUVORK5CYII=";
function composer() {
  const scope = appScope();
  const id = scope.get(UiSessionManagerService).current.value!.id;
  return scope.get(UiChatManagerService).scope(id).get(UiComposerService);
}
function queues() {
  const scope = appScope();
  const id = scope.get(UiSessionManagerService).current.value!.id;
  return scope.get(UiChatManagerService).scope(id).get(UiChatQueueService);
}
export function installCommands() {
  const scope = appScope();
  const id = scope.get(UiSessionManagerService).current.value!.id;
  executions = 0;
  scope.run(() => scope.get(UiChatManagerService).scope(id).get(UiSlashCommandsService).hooks.collect.use((_input, next) => [
    { name: "instant-fixture", description: "Complete immediately", execute: () => { executions++; } },
    { name: "delayed-fixture", description: "Wait for completion", execute: () => new Promise<void>((resolve) => { executions++; finish = resolve; }) },
    { name: "args-fixture", description: "Enter arguments", requiresArgs: true, execute: () => { executions++; } },
    { name: "reject-fixture", description: "Fail after waiting", execute: () => new Promise<void>((_resolve, reject) => { executions++; rejectCommand = () => reject(new Error("Delayed fixture failed")); }) },
    ...next(),
  ]));
}
export function finishCommand() { finish?.(); }
export function failCommand() { rejectCommand?.(); }
export function executionCount() { return executions; }
export function addDraftImage() {
  composer().draft.value = [...composer().draft.value, ImageBlock.create({ data: pixel, mimeType: "image/png", filename: "saved.png" })];
}
export function updateDraftText() {
  composer().draft.value = [TextBlock.create({ text: "Updated draft from another action" }), ...composer().draft.value.filter(block => block instanceof ImageBlock)];
}
export function addMissingQueueImage() {
  queues().push("queue", [UserMessage.create({ content: [TextBlock.create({text:"Queued image review"}),ImageBlock.create({ fileId: "d".repeat(64)+".png", mimeType:"image/png", filename:"lost.png" })] })]);
}
export function resetComposer() {
  const current = composer();
  const currentQueues = queues();
  current.draft.value = [];
  for (const item of [...currentQueues.queue.value]) currentQueues.remove("queue", item.id);
  for (const item of [...currentQueues.pending.value]) currentQueues.remove("pending", item.id);
}

export function ready() { return appScope().get(UiSessionManagerService).synced.value; }
