import {createApp,h} from 'vue';
import Tasks from '/packages/kimi-swarm/src/ui/components/TasksPanel.vue';
import Inspector from '/packages/kimi-swarm/src/ui/components/SubagentInspectorTab.vue';
const style=document.createElement('style');style.textContent=`*{box-sizing:border-box}body{margin:0;background:#181818;color:#ccc;font:13px sans-serif;--bg:#181818;--surface:#252526;--fg:#ccc;--strong:#eee;--muted:#aaa;--control-border:#444;--border:#333;--button:#0679bb;--quick-input-focus-fg:white}section{width:320px;height:320px;border:1px solid #888;margin:16px;display:inline-block;vertical-align:top}`;document.head.append(style);
createApp({render:()=>h('main',[h('section',{id:'tasks'},h(Tasks)),h('section',{id:'inspector'},h(Inspector))])}).mount('#app');
