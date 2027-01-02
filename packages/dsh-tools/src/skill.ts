import { dirname } from "node:path";
import { dshTool } from "@harness/dsh-tool";
import type { FsPath, FsService } from "@harness/fs";
import { TextBlock, ToolResultMessage } from "@harness/llm";
import { stripFrontmatter, type Skill, type SkillsService } from "@harness/skills";
import { z } from "zod";

export const skillParameters = z.object({
  name: z.string().describe("The exact skill name from the available skills list."),
});

function escapeAttr(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function renderSkillContent(skill: Skill, body: string, baseDir: string): string {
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

export async function loadSkillBody(fs: FsService, skill: Skill): Promise<string> {
  const raw = new TextDecoder().decode((await fs.read(skill.path)).bytes);
  const body = stripFrontmatter(raw).trim();
  const extra = skill.source.instructions?.();
  return extra ? `${body}\n\n${extra}` : body;
}

export function createSkillTool(skills: SkillsService, fs: FsService) {
  return dshTool({
    name: "skill",
    description:
      "Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog.",
    parameters: skillParameters,
    async execute(args, ctx) {
      const found = await skills.get(args.name);
      if (!found) {
        throw new Error(`Unknown skill "${args.name}".`);
      }
      const body = await loadSkillBody(fs, found);
      const joinable = found.path as FsPath & { join?(segment: string): FsPath };
      const baseDir =
        typeof joinable.join === "function" ? joinable.join("..").display : dirname(found.path.display);
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [TextBlock.create({ text: renderSkillContent(found, body, baseDir) })],
      });
    },
  });
}
