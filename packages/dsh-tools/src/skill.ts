import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { inject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { SkillsService, type Skill } from "@harness/skills";
import { ToolCallService } from "@harness/tool-call";
import { z } from "zod";
import { dshTool } from "@harness/dsh-tool";

export const skillParameters = z.object({
  name: z.string().describe("The exact skill name from the available skills list."),
});

function escapeAttr(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function renderSkillContent(skill: Skill, body: string): string {
  const baseDir = dirname(skill.location);
  const resourceHint = [
    `Base directory for this skill: ${escapeText(baseDir)}`,
    "Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.",
  ].join("\n");

  return [
    `<skill_content name="${escapeAttr(skill.name)}">`,
    "<skill_resources>",
    resourceHint,
    "</skill_resources>",
    "",
    "<skill_instructions>",
    body,
    "</skill_instructions>",
    "</skill_content>",
  ].join("\n");
}

export function loadSkillBody(skill: Skill): string {
  const raw = readFileSync(skill.location, "utf8");
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  const body = (match ? match[1]! : raw).trim();
  const extra = skill.source.instructions?.();
  return extra ? `${body}\n\n${extra}` : body;
}

export function useSkillTool(): void {
  const toolCall = inject(ToolCallService);
  const skills = inject(SkillsService);

  toolCall.useTool(
    dshTool({
      name: "skill",
      description:
        "Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog.",
      parameters: skillParameters,
      execute(args) {
        const discovered = skills.discover();
        const found = discovered.find((s) => s.name === args.name);
        if (!found) {
          throw new Error(`Unknown skill "${args.name}".`);
        }
        const body = loadSkillBody(found);
        return [TextBlock.create({ text: renderSkillContent(found, body) })];
      },
    }),
  );
}
