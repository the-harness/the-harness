import { brand } from "@harness/brand";
import type { Scope } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { extractText, TextBlock, UserMessage, type ContentBlock } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { UiChatQueueService } from "@harness/chat-queue/ui";
import { UiChatControlService } from "../../../packages/chat-control/src/ui/index.ts";
import { ChatComposer, isInlineBlock, UiComposerService } from "../../../packages/chat-composer/src/ui/index.ts";
import { UiSlashCommandsService } from "../../../packages/slash-commands/src/ui/index.ts";
import { ComposerPromptHistory } from "../../../packages/ui-composer-history/src/history.ts";
import { scopeKey } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { createApp, h, provide, ref, shallowRef, watch } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const sessionId = ref<SessionId>(brand<SessionId>("first"));
const draft = shallowRef<readonly ContentBlock[]>([]);
const pending = ref<UserMessage[]>([]);
const queue = ref<UserMessage[]>([]);
const sent = ref<string[]>([]);
const notices = ref<string[]>([]);
const running = ref(false);
const history = new ComposerPromptHistory();
const source = ref<UserMessage[]>([]);
const executions = ref(0);
const submissions = ref(0);
let finishCommand: (() => void) | undefined;
const commands = ref([
  { name: "instant", description: "Run immediately", requiresArgs: false, execute: () => { executions.value++; } },
  { name: "needs-args", description: "Accept a path", requiresArgs: true, execute: () => { executions.value++; } },
  { name: "deferred", description: "Wait for completion", requiresArgs: false, execute: () => { executions.value++; return new Promise<void>(resolve => { finishCommand = resolve; }); } },
]);
const inlineBlocks = () => draft.value.filter((block) => isInlineBlock(block));
watch(inlineBlocks, (blocks) => history.observe(blocks), { flush: "sync" });
const navigator = {
  navigateOlder(caret: number) { return applyHistory(history.navigateOlder(inlineBlocks(), caret, { messages: source.value, pending: pending.value, queued: queue.value })); },
  navigateNewer(caret: number) { return applyHistory(history.navigateNewer(inlineBlocks(), caret)); },
};
function applyHistory(step: { blocks: readonly ContentBlock[]; caret: number } | null) {
  if (!step) return null;
  const attachments = draft.value.filter((block) => !isInlineBlock(block));
  draft.value = [...step.blocks, ...attachments];
  return step.caret;
}
const composer = {
  draft,
  send: async (content: readonly ContentBlock[]) => { sent.value.push(extractText(content)); draft.value = []; },
  steer: async (content: readonly ContentBlock[]) => { sent.value.push(extractText(content)); draft.value = []; },
} as unknown as UiComposerService;
const queues = {
  pending,
  queue,
  isInputInOptimisticWindow: () => false,
};
const services = new Map<unknown, unknown>([
  [RpcClientService, { use: () => ({}) }],
  [UiNotificationService, { error: (message: string) => notices.value.push(message) }],
  [UiComposerService, composer],
  [UiChatControlService, { isRunning: running, abort: () => { running.value = false; } }],
  [UiSlashCommandsService, { commands }],
  [UiChatQueueService, queues],
]);
const scope = { get: (id: unknown) => services.get(id), getOptional: (id: unknown) => services.get(id) } as Scope;
createApp({ setup() {
  provide(scopeKey, scope);
  return () => h("main", { style: "height:100vh;display:flex;flex-direction:column;container-type:size;min-width:0;padding:16px;gap:12px" }, [
    h("h1", { style: "font-size:14px;font-weight:500" }, "Harness · Composer interaction audit"),
    h("button", { type: "button", "aria-label": "Outside composer", style: "align-self:flex-start;padding:4px 8px;border:1px solid var(--control-border)" }, "Outside composer"),
    h("div", { style: "flex:1;min-height:0;overflow:auto;white-space:pre-wrap" }, sent.value.map((text, index) => h("pre", { "aria-label": `Sent message ${index + 1}` }, text))),
    h(ChatComposer, { sessionId: sessionId.value, composerHistory: navigator, onSubmit: () => { submissions.value++; } }),
    h("output", { "aria-label": "Audit status", style: "white-space:pre-wrap;font-size:12px" }, `Sent: ${sent.value.length} · Commands: ${executions.value} · Submissions: ${submissions.value}${notices.value.length ? `\n${notices.value.join("\n")}` : ""}`),
  ]);
} }).mount("#app");

export function state() { return { sent: [...sent.value], executions: executions.value, submissions: submissions.value }; }
export function addHistory() { source.value = [UserMessage.create({ content: [TextBlock.create({ text: "    keep indentation  \nlast line  " })] })]; }
export function addPlainHistory() { source.value = [UserMessage.create({ content: [TextBlock.create({ text: "Older prompt" })] })]; }
export function addQueue() { queue.value = [UserMessage.create({ content: [TextBlock.create({ text: "Queued prompt" })] })]; }
export function setSlashDraft() { draft.value = [TextBlock.create({ text: "/instant" })]; }
export function switchSession() { sessionId.value = brand<SessionId>("second"); }
export function resolveCommand() { finishCommand?.(); }
export function startRun() { running.value = true; }
