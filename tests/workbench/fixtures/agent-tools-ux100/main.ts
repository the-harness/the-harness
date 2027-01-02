import 'virtual:uno.css';
import '/packages/ui-components-base/src/controls.css';
import '/packages/chat-transcript/src/chat.css';
import { createApp, h } from 'vue';
import Tasks from '/packages/kimi-swarm/src/ui/components/TasksPanel.vue';
import Inspector from '/packages/kimi-swarm/src/ui/components/SubagentInspectorTab.vue';
import Single from '/packages/kimi-swarm/src/ui/components/SingleAgentCard.vue';
import Swarm from '/packages/kimi-swarm/src/ui/components/AgentSwarmCard.vue';
import SwarmBadges from '/packages/kimi-swarm/src/ui/components/KimiComposerBadges.vue';
import TowerBadge from '/packages/kimi-tower/src/ui/KimiTowerComposerBadge.vue';
import Edit from '/packages/ui-components-tools/src/EditToolView.vue';
import { copied, notices, sent, session } from './mock.ts';
const style = document.createElement('style');
style.textContent = `*{box-sizing:border-box}body{margin:0;background:#181818;color:#ccc;font:13px system-ui;--bg:#181818;--surface:#252526;--raised:#222;--code:#1e1e1e;--fg:#ccc;--strong:#eee;--muted:#aaa;--subtle:#999;--input:#313131;--control-border:#444;--border:#333;--button:#0679bb;--green:#89d185;--red:#f48771;--accent:#75beff;--selection-border:#007fd4;--quick-input-focus-fg:white}main{display:grid;grid-template-columns:360px 360px 360px;align-items:start;gap:20px;padding:20px}section.case{width:360px;border:1px solid #555;padding:10px}h2{font-size:14px;margin:0 0 10px}#inspector{height:500px;padding:0}#tasks{height:220px;padding:0}button{color:inherit}.icon-button{width:24px;height:24px;background:transparent;border:0;flex-shrink:0}.spacer{flex:1}.tl-file{border:0;background:transparent;font:inherit;cursor:pointer}.evidence-log{margin:8px 0;color:var(--accent);font-size:12px}`;
document.head.append(style);
(window as any).fixture = { session, notices, sent, copied };
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { copied.value = text; } }, configurable: true });
createApp({ render: () => h('main', [
  h('div', [h('section', { id: 'terminal', class: 'case' }, [h('h2', 'Finished subagent awaiting parent tool'), h(Single, { tool: { id: 'terminal', name: 'Agent', status: 'running' }, sessionId: 's' })]), h('section', { id: 'long-profile', class: 'case' }, [h('h2', 'Long subagent profile'), h(Single, { tool: { id: 'long', name: 'Agent', status: 'ok' }, sessionId: 's' })]), h('section', { id: 'diff', class: 'case' }, [h('h2', 'Review code indentation'), h(Edit, { path: '/project/report.ts', diff: [{ kind: 'ctx', text: 'function build() {' }, { kind: 'del', text: '    return  value;' }, { kind: 'add', text: '    return result;' }, { kind: 'ctx', text: '}' }] })]), h('section', { id: 'tasks', class: 'case' }, h(Tasks))]),
  h('section', { id: 'inspector', class: 'case' }, [h(Inspector), h('p', { class: 'evidence-log', 'aria-label': 'Copied output' }, copied.value), h('p', { class: 'evidence-log', 'aria-label': 'Sent messages' }, String(sent.value))]),
  h('div', [h('section', { id: 'swarm-model', class: 'case' }, [h('h2', 'Long swarm model'), h(Swarm, { tool: { id: 'model', name: 'AgentSwarm', status: 'error' }, sessionId: 's' })]), h('section', { id: 'compact', class: 'case' }, [h('h2', 'Compact swarm failure details'), h(Swarm, { tool: { id: 'compact', name: 'AgentSwarm', status: 'error' }, sessionId: 's' })]), h('section', { id: 'badges', class: 'case' }, [h('h2', 'Mode actions'), h(SwarmBadges, { sessionId: 's' }), h(TowerBadge, { sessionId: 's' }), h('div', { role: 'log' }, notices.value.map(text => h('p', { class: 'evidence-log' }, text)))])]),
]) }).mount('#app');
