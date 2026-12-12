import { createApp, defineComponent, h, onErrorCaptured, ref } from 'vue';
import Swarm from '/packages/kimi-swarm/src/ui/components/AgentSwarmCard.vue';
import Single from '/packages/kimi-swarm/src/ui/components/SingleAgentCard.vue';
import Mail from '/packages/subagent/src/ui/AgentMailMessageView.vue';
import { AgentMailMessage } from './mock.ts';
const Boundary=defineComponent({setup(_,ctx){const error=ref(false);onErrorCaptured(()=>{error.value=true;return false});return()=>error.value?h('p',{class:'render-error'},'Tool card could not render'):ctx.slots.default?.()}});
const tool=(id:string,status:string,args='{}')=>({id,name:'AgentSwarm',status,args,title:'Swarm'});
const style=document.createElement('style');style.textContent=`*{box-sizing:border-box}body{margin:0;background:#181818;color:#ccc;font:13px sans-serif;--bg:#181818;--surface:#252526;--raised:#292929;--fg:#ccc;--strong:#eee;--muted:#aaa;--control-border:#444;--border:#333;--green:#73c991;--red:#f48771;--accent:#75beff;--selection-border:#007fd4}main{display:grid;grid-template-columns:360px 360px;gap:16px;margin:16px}section{width:360px;border:1px solid #888;min-height:120px;padding:8px}h2{font-size:14px;margin:0 0 12px}.render-error{color:#f48771}`;document.head.append(style);
createApp({render:()=>h('main',[
 h('section',{id:'empty'},[h('h2','Rejected swarm without members'),h(Swarm,{tool:{...tool('empty','error'),output:'Missing required swarm items'}})]),
 h('section',{id:'mixed'},[h('h2','Swarm with a failed member'),h(Swarm,{tool:tool('mixed','error'),sessionId:'session'})]),
 h('section',{id:'null'},[h('h2','Agent rejected null arguments'),h(Boundary,()=>h(Single,{tool:{...tool('null','error','null'),name:'Agent',output:'Expected object'}}))]),
 h('section',{id:'mail'},[h('h2','Agent mail with a long sender'),h(Mail,{message:new AgentMailMessage()})]),
])}).mount('#app');
