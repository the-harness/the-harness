import { ref } from 'vue';
export const brand = <T>(value: T) => value;
export class UiKimiSwarmService {}
export class UiKimiSwarmSessionService {}
export class UiNotificationService {}
export class AgentMailMessage {kind='MESSAGE';sender='agent_'+'a'.repeat(200);content='Agent result';}
export const extractText=(content: string) => content;
const member=(index: number,phase: string)=>({index,key:String(index),kind:'spawn',profileName:'coder',item:'Audit '+index,phase,ticks:0,completedText:'Finished',failureText:'Command failed'});
const mixed={toolCallId:'mixed',description:'Mixed results',inputComplete:true,failed:true,aborted:false,startedAt:0,members:[member(1,'completed'),member(2,'failed')]};
export const useOptionalService=(c: any)=>c===UiKimiSwarmSessionService?{swarmRuns:ref({mixed}),agents:ref({})}:{forSession:()=>({swarmRuns:ref({mixed}),agents:ref({})})};
export const MarkdownView={props:['text'],template:'<div>{{ text }}</div>'};
