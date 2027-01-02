import 'virtual:uno.css';
import '/packages/ui-components-base/src/controls.css';
import { createApp, h } from 'vue';
import Tasks from '/packages/kimi-swarm/src/ui/components/TasksPanel.vue';
import Inspector from '/packages/kimi-swarm/src/ui/components/SubagentInspectorTab.vue';
import Single from '/packages/kimi-swarm/src/ui/components/SingleAgentCard.vue';
import Swarm from '/packages/kimi-swarm/src/ui/components/AgentSwarmCard.vue';
import Read from '/packages/ui-components-tools/src/ReadToolView.vue';
import { notices, session } from './mock.ts';
import '/packages/chat-transcript/src/chat.css';
const style = document.createElement('style');
style.textContent = `*{box-sizing:border-box}body{margin:0;background:#181818;color:#ccc;font:13px system-ui;--bg:#181818;--surface:#252526;--raised:#222;--code:#1e1e1e;--fg:#ccc;--strong:#eee;--muted:#aaa;--subtle:#999;--control-border:#444;--border:#333;--button:#0679bb;--green:#89d185;--red:#f48771;--accent:#75beff;--quick-input-focus-fg:white}main{display:flex;align-items:flex-start;gap:24px;padding:24px}main>div>section{width:300px;margin-bottom:20px;border:1px solid #444;padding:10px}h2{font-size:14px;margin:0 0 10px}#swarm{width:200px}#inspector{height:360px;padding:0;width:300px}#tasks{height:240px;padding:0}button{color:inherit}.icon-button{width:24px;height:24px;background:transparent;border:0;flex-shrink:0}.spacer{flex:1}.tl-file{border:0;background:transparent;font:inherit;cursor:pointer}`;
document.head.append(style);
(window as any).fixture = { session, notices };
createApp({ render: () => h('main', [
  h('div', [
    h('section', { id: 'empty' }, [h('h2', 'Empty file'), h(Read, { path: '/project/empty.ts', content: '' })]),
    h('section', { id: 'single' }, [h('h2', 'Subagent'), h(Single, { tool: { id: 'agent-call', name: 'Agent', status: 'running' }, sessionId: 's' })]),
    h('section', { id: 'tasks' }, h(Tasks)),
  ]),
  h('div', [h('section', { id: 'swarm' }, [h('h2', 'Narrow swarm'), h(Swarm, { tool: { id: 'swarm-call', name: 'AgentSwarm', status: 'running' }, sessionId: 's' })]), h('section', { id: 'inspector' }, h(Inspector)), h('div', { role: 'log', id: 'notices' }, notices.value.map(text => h('p', text)))])
]) }).mount('#app');
