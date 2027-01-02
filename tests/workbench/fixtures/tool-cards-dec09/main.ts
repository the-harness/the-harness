import 'virtual:uno.css';
import '/packages/ui-components-base/src/controls.css';
import '/packages/chat-transcript/src/chat.css';
import '/packages/ui-markdown/src/markdown.css';
import { createApp, h } from 'vue';
import Bash from '/packages/ui-components-tools/src/BashToolView.vue';
import Lines from '/packages/ui-components-tools/src/LinesToolView.vue';
import Read from '/packages/ui-components-tools/src/ReadToolView.vue';
import Edit from '/packages/ui-components-tools/src/EditToolView.vue';
import Single from '/packages/kimi-swarm/src/ui/components/SingleAgentCard.vue';
import Swarm from '/packages/kimi-swarm/src/ui/components/AgentSwarmCard.vue';
import Tasks from '/packages/kimi-swarm/src/ui/components/TasksPanel.vue';
import MarkdownCodeBlock from '/packages/ui-markdown/src/MarkdownCodeBlock.vue';
import { copied, detaches, finishDetach, session } from './mock.ts';

const style = document.createElement('style');
style.textContent = `*{box-sizing:border-box}body{margin:0;background:#181818;color:#ccc;font:13px system-ui;--bg:#181818;--surface:#252526;--raised:#222;--code:#1e1e1e;--fg:#ccc;--strong:#eee;--muted:#aaa;--subtle:#999;--input:#313131;--control-border:#444;--border:#333;--button:#0679bb;--green:#89d185;--red:#f48771;--accent:#75beff;--selection-border:#007fd4;--quick-input-focus-fg:white}main{display:grid;grid-template-columns:360px 760px;align-items:start;gap:20px;padding:20px}section{border:1px solid #555;padding:10px;margin-bottom:16px;min-width:0}h2{font-size:13px;margin:0 0 10px;color:#eee}button{color:inherit}.icon-button{width:24px;height:24px;background:transparent;border:0;flex-shrink:0}.spacer{flex:1}.tl-file{border:0;background:transparent;font:inherit;cursor:pointer}pre{font-family:Menlo,monospace}#narrow{width:240px}#counts{width:280px}`;
document.head.append(style);
const path = '/workspace/' + 'very-long-nested-directory/'.repeat(6) + 'important.ts';
const command = 'printf ' + 'long-command-argument-'.repeat(20) + '\nprintf "second line"';
const tool = (id: string, status = 'running') => ({ id, name: 'Agent', status });
const section = (id: string, title: string, content: any) => h('section', { id }, [h('h2', title), content]);
const copy = (text?: string) => { copied.value = text; };
(window as any).fixture = { session, copied, detaches, finishDetach: () => finishDetach() };
createApp({ render: () => h('main', [
  h('div', [
    section('empty', 'Successful tool with empty output', h(Lines, { label: 'Search', detail: 'No matches', content: '', onCopy: copy })),
    section('bash-empty', 'Command with no output', h(Bash, { command: 'true', output: '', onCopy: copy })),
    section('command', 'Long highlighted command', h(Bash, { command, output: 'build completed', codeBlock: MarkdownCodeBlock, onCopy: copy })),
    section('plain-command', 'Multiline command fallback', h(Bash, { command, output: 'build completed', onCopy: copy })),
    section('long-name', 'Long extension tool name', h(Lines, { label: 'mcp__company_internal_deployment_platform__'.repeat(4), detail: 'Deploy', content: 'done', status: 'error' })),
    section('read-path', 'Read a deeply nested file', h(Read, { path, content: 'export const value = 1;' })),
    section('edit-path', 'Edit a deeply nested file', h(Edit, { path, diff: [{ kind: 'add', text: 'export const value = 2;' }] })),
    section('write-diff', 'A write result containing a diff', h(Edit, { mode: 'write', path: '/workspace/report.ts', diff: [{ kind: 'add', text: 'new content' }], onCopy: copy })),
  ]),
  h('div', [
    section('wide', 'Wide subagent card with provider metadata', h(Single, { tool: tool('wide'), sessionId: 's' })),
    section('queued', 'Queued subagent after parent tool acknowledgement', h(Single, { tool: tool('queued', 'ok'), sessionId: 's' })),
    section('spawning', 'Starting subagent after parent tool acknowledgement', h(Single, { tool: tool('spawning', 'ok'), sessionId: 's' })),
    section('mixed', 'Historical swarm with one failed member', h(Swarm, { tool: { id: 'mixed', name: 'AgentSwarm', status: 'ok', output: '<agent_swarm_result><subagent agent_id="a" outcome="completed">Done</subagent><subagent agent_id="b" outcome="failed">Permission denied</subagent></agent_swarm_result>' } })),
    section('narrow', 'Long search output toolbar', h(Lines, { label: 'Search', detail: path, content: 'Match found', onCopy: copy })),
    section('counts', 'Large patch change counts', h(Edit, { path: '/a.ts', added: 123456, removed: 123456, diff: [{ kind: 'add', text: 'x' }] })),
    section('tasks', 'Failed command task', h('div', { style: 'height:300px' }, h(Tasks))),
  ]),
]) }).mount('#app');
