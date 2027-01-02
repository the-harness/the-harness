import {h,ref,shallowRef} from 'vue';
export class Message {static deserialize(v:any){return v}}
export class AssistantMessage extends Message{}; export class UserMessage extends Message{};export class ToolResultMessage extends Message{};
export class UiKimiSwarmService{};export class UiKimiSwarmSessionService{};export class TabContext{};export class UiNotificationService{};export class SubagentInspectorTabDescriptor{};
export const session={sessionId:'s',tasks:ref([{taskId:'task-1',kind:'agent',agentId:'agent-1',description:'A'.repeat(120),status:'running',startedAt:Date.now(),outputPreview:'output'}]),swarmMode:ref({active:false}),agents:ref({'agent-1':{phase:'completed',description:'Agent',profileName:'coder',startedAt:Date.now(),toolCount:0}}),loadSubagentMessages:async()=>({messages:[]}),sendSubagentMessage:async()=>{(window as any).sendCount=((window as any).sendCount??0)+1;throw Error('offline')},stopTask:()=>{},stopSubagent:()=>{},detachForeground:()=>{}};
export function useService(c:any){return c===TabContext?{tab:{descriptor:{sessionId:'s',agentId:'agent-1',defaultTitle:'Agent'}}}:c===UiNotificationService?{notify:()=>{}}:c===UiKimiSwarmSessionService?session:{currentSession:shallowRef(session),forSession:()=>session,openInspector:()=>{}}}
export const useOptionalService=useService;
export const IconButton={props:['label'],setup(p:any){return()=>h('button',{'aria-label':p.label,type:'button'},p.label)}};
export const MarkdownView={};export const LinesToolView={};export const ActivityRun={};export const AssistantMessageView={};export const UserMessageView={};export const groupTranscriptMessages=()=>[];
