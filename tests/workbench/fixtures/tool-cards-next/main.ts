import 'virtual:uno.css';
import '/packages/ui-components-base/src/controls.css';
import '/packages/chat-transcript/src/chat.css';
import { createApp, h } from 'vue';
import Inspector from '/packages/kimi-swarm/src/ui/components/SubagentInspectorTab.vue';
import Swarm from '/packages/kimi-swarm/src/ui/components/AgentSwarmCard.vue';
import Edit from '/packages/ui-components-tools/src/EditToolView.vue';
import Bash from '/packages/ui-components-tools/src/BashToolView.vue';
import { copied, finishFirstLoad, loads, session } from './mock.ts';
const style = document.createElement('style');
style.textContent = `*{box-sizing:border-box}body{margin:0;background:#181818;color:#ccc;font:13px system-ui;--bg:#181818;--surface:#252526;--raised:#222;--code:#1e1e1e;--fg:#ccc;--strong:#eee;--muted:#aaa;--subtle:#999;--input:#313131;--control-border:#444;--border:#333;--button:#0679bb;--green:#89d185;--red:#f48771;--accent:#75beff;--selection-border:#007fd4;--quick-input-focus-fg:white}main{display:grid;grid-template-columns:360px 360px;align-items:start;gap:20px;padding:20px}section{width:360px;border:1px solid #555;padding:10px;margin-bottom:20px}h2{font-size:14px;margin:0 0 10px}#inspector{height:380px;padding:0}button{color:inherit}.icon-button{width:24px;height:24px;background:transparent;border:0;flex-shrink:0}.spacer{flex:1}.tl-file{border:0;background:transparent;font:inherit;cursor:pointer}`;
document.head.append(style);
(window as any).fixture = { session, finishFirstLoad, loads, copied };
createApp({ render: () => h('main', [
  h('div', [
    h('section', { id: 'empty-write' }, [h('h2', 'Create an empty file'), h(Edit, { mode: 'write', path: '/project/empty.ts', content: '', onCopy: text => { copied.value = text; } })]),
    h('section', { id: 'bash' }, [h('h2', 'Latest command output'), h(Bash, { command: 'seq 1 100', output: Array.from({ length: 100 }, (_, i) => `Output line ${i + 1}`).join('\n'), status: 'running' })]),
    h('section', { id: 'swarm' }, [h('h2', 'Swarm initialization failure'), h(Swarm, { tool: { id: 'rejected', name: 'AgentSwarm', status: 'error', args: JSON.stringify({ items: ['Review code', 'Review docs'], description: 'Review changes' }), output: 'Requested subagent profile does not exist: reviewer' }, sessionId: 's' })]),
  ]),
  h('section', { id: 'inspector' }, h(Inspector)),
]) }).mount('#app');
