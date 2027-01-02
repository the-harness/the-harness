import { BuiltinSkillsService } from "@harness/builtin-skills";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import type { PtcExecutionContext } from "@harness/ptc-namespaces";
import { usePtcNamespace } from "@harness/ptc-namespaces/setups";
import { AgentTeamService, type SpawnSessionOptions } from "./index.ts";
import skillContent from "./SKILL.md?raw";

const AGENT_TEAM_DECLARATIONS = `// Read the \`agent-team\` skill via SkillFs before using AgentTeam.
declare const AgentTeam: ...;`;

export const useAgentTeamNamespace = defineSetup(() => {
  const team = inject(AgentTeamService);
  optionalInject(BuiltinSkillsService)?.useSkill("agent-team", { "SKILL.md": skillContent });

  usePtcNamespace({
    name: "AgentTeam",
    description:
      "Coordinate a local team of agents spawned from this session (scoped to this team only; turn output is local—sessions must call send() to communicate).",
    declarations: AGENT_TEAM_DECLARATIONS,
    create: (ctx: PtcExecutionContext) => ({
      self: team.sessionName,
      spawn: async (options?: {
        readonly name?: string;
        readonly fork?: boolean;
        readonly preset?: string;
        readonly model?: SpawnSessionOptions["model"];
      }) => {
        const session = await team.spawn(options, ctx.signal);
        ctx.log({
          type: "info",
          op: "spawn",
          blocks: [TextBlock.create({ text: `spawned ${session.name} (${session.id})` })],
        });
        return session;
      },
      get: async (target: string) => team.get(target, ctx.signal),
      sessions: async () => team.sessions(),
      models: async () => team.models(),
      send: async (to: string | readonly string[], data: unknown) => {
        ctx.signal.throwIfAborted();
        await team.send(to, data);
        const dest = Array.isArray(to) ? to.join(", ") : to;
        ctx.log({
          type: "info",
          op: "send",
          blocks: [TextBlock.create({ text: `${team.sessionName} -> ${dest}` })],
        });
      },
      wait: (options?: {
        readonly from?: string | readonly string[];
        readonly timeoutMs?: number;
      }) => team.wait(options, ctx.signal),
      btw: async (target: string, question: string) => {
        const answer = await team.btw(target, question, ctx.signal);
        ctx.log({
          type: "info",
          op: "btw",
          blocks: [TextBlock.create({ text: `btw ${target}: ${question}` })],
        });
        return answer;
      },
      abort: async (target: string | readonly string[], reason?: string) => {
        await team.abort(target, reason);
        const dest = Array.isArray(target) ? target.join(", ") : target;
        ctx.log({
          type: "warn",
          op: "abort",
          blocks: [TextBlock.create({ text: `aborted ${dest}${reason ? `: ${reason}` : ""}` })],
        });
      },
    }),
  });
});
