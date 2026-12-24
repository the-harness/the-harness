import { ref, shallowRef } from 'vue';

export class UiKimiSwarmService {}
export class UiKimiSwarmSessionService {}
export class UiNotificationService {}
export class UiThemeService {}
export const copied = ref<string>();
export const detaches = ref(0);
export let finishDetach: () => void;
export const session = {
  sessionId: 's',
  agents: ref<Record<string, any>>({
    wide: { agentId: 'wide', parentToolCallId: 'wide', profileName: 'reviewer', phase: 'running', description: 'Review the deployment plan', model: 'provider-'.repeat(75), startedAt: Date.now(), toolCount: 7, ongoingToolCalls: [{ name: 'Read', target: '/project/' + 'long-directory/'.repeat(12) + 'index.ts' }], finishedToolCalls: [], detached: false, latestTextTail: 'Latest result: ' + 'A'.repeat(180) },
    queued: { agentId: 'queued', parentToolCallId: 'queued', profileName: 'reviewer', phase: 'queued', description: 'Waiting for capacity', startedAt: Date.now(), toolCount: 0, ongoingToolCalls: [], finishedToolCalls: [], detached: false },
    spawning: { agentId: 'spawning', parentToolCallId: 'spawning', profileName: 'reviewer', phase: 'spawning', description: 'Creating the agent', startedAt: Date.now(), toolCount: 0, ongoingToolCalls: [], finishedToolCalls: [], detached: false },
  }),
  swarmRuns: ref({}),
  swarmMode: ref({ active: false }),
  tasks: ref([{ taskId: 'build', kind: 'bash', description: 'Build application', status: 'failed', startedAt: Date.now() - 2000, endedAt: Date.now(), command: 'pnpm build --filter web', exitCode: 2, stopReason: 'error', outputPreview: '' }]),
  async detachForeground() {
    detaches.value++;
    await new Promise<void>(resolve => { finishDetach = resolve; });
    return true;
  },
};
const highlighter = { load() {}, highlighter: undefined, ready: ref(false), grammarVersion: ref(0), codeBlockWordWrap: ref(false), codeBlockLineNumbers: ref(false), codeMenu: { resolve: () => [] } };
export function useService(c: any) {
  if (c === UiNotificationService) return { notify() {}, success() {}, error() {} };
  if (c === UiThemeService) return { theme: ref('dark') };
  if (c === UiKimiSwarmSessionService) return session;
  if (c === UiKimiSwarmService) return { currentSession: shallowRef(session), forSession: () => session, openInspector() {} };
  return highlighter;
}
export const useOptionalService = useService;
