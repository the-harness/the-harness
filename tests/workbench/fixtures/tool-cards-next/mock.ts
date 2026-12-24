import { h, ref } from 'vue';
export class Message { static deserialize(value: any) { return Object.assign(new UserMessage(), value); } }
export class AssistantMessage extends Message {} export class UserMessage extends Message {} export class ToolResultMessage extends Message {}
export class UiKimiSwarmService {} export class UiKimiSwarmSessionService {} export class TabContext {} export class UiNotificationService {} export class SubagentInspectorTabDescriptor {}
export const notices = ref<string[]>([]);
export const copied = ref<string>();
export const loads = ref(0);
export let finishFirstLoad: () => void;
const firstLoad = new Promise<void>(resolve => { finishFirstLoad = resolve; });
export const session = {
  sessionId: 's',
  agents: ref<Record<string, any>>({ agent: { agentId: 'agent', profileName: 'coder', description: 'Review implementation', phase: 'running', prompt: '', startedAt: Date.now() - 5000, ongoingToolCalls: [], toolCount: 0 } }),
  swarmRuns: ref({}),
  async loadSubagentMessages() {
    const first = ++loads.value === 1;
    if (first) await firstLoad;
    return { messages: [{ id: first ? 'running' : 'final', text: first ? 'Review started' : 'Final review: all changes verified' }] };
  },
};
export function useService(c: any) {
  if (c === TabContext) return { tab: { descriptor: { sessionId: 's', agentId: 'agent', defaultTitle: 'Review implementation' } } };
  if (c === UiNotificationService) return { notify: (text: string) => notices.value.push(text) };
  if (c === UiKimiSwarmSessionService) return session;
  return { forSession: () => session };
}
export const useOptionalService = useService;
export const MarkdownView = { props: ['text'], setup(p: any) { return () => h('div', p.text); } };
export const ActivityRun = { props: ['items'], setup(p: any, ctx: any) { return () => h('div', p.items.map((item: any) => ctx.slots.default?.({ item }))); } };
export const UserMessageView = { props: ['message'], setup(p: any) { return () => h('div', { class: 'history-message' }, p.message.text); } };
export const AssistantMessageView = UserMessageView;
export const groupTranscriptMessages = (messages: any[]) => messages.map(message => ({ id: message.id, message }));
