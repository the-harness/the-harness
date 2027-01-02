// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import { dirname, resolve } from "node:path";
import type { Context } from "@harness/context";
import type { CwdService } from "@harness/cwd";
import type { FsPath, FsService } from "@harness/fs";
import { TextBlock, ToolResultMessage, UserMessage } from "@harness/llm";
import {
  BuiltinSkillSource,
  ProjectSkillSource,
  type SkillSource,
  type SkillsService,
  UserSkillSource,
  stripFrontmatter,
} from "@harness/skills";
import { z } from "zod";
import { resolveToolPath } from "./path.ts";
import { kimiTool } from "./tool.ts";

const SKILL_DESCRIPTION = [
  "Invoke a registered skill from the current skill listing. BLOCKING REQUIREMENT: when a skill from the listing matches the user's request, you MUST call this tool (not free-form text). Do not read a skill's file to invoke it; read the file directly only to inspect or edit the skill. Once a skill is loaded, resolve relative paths in its instructions against the `dir` attribute of its `<skill-loaded>` block.",
  "",
  "Do not re-invoke a skill to repeat work already done: if a `<skill-loaded>` block for it with the same `args` is already present in the conversation, follow those instructions directly instead of calling the tool again. Do call the tool again when you need the skill with different arguments — the loaded block was expanded with the earlier `args` and will not reflect new inputs.",
].join("\n");

export const skillParameters = z.object({
  skill: z
    .string()
    .describe(
      "The exact name of the skill to invoke, copied verbatim from the current skill listing.",
    ),
  path: z
    .string()
    .optional()
    .describe(
      "Optional exact Path from the current skill listing, used to select a same-name variant.",
    ),
  args: z
    .string()
    .optional()
    .describe(
      `Optional argument string for the skill, written like a command line (e.g. \`-m "fix bug"\`, \`123\`, a file path). It is split on whitespace (quotes group a token) and expanded into the skill's placeholders ($NAME, $1, $ARGUMENTS); if the skill body has no placeholders, the whole string is still appended as a trailing \`ARGUMENTS:\` line. Omit it only when there is nothing to pass.`,
    ),
});

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeXmlTags(value: string): string {
  return value.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function tokenizeArgs(raw: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  let hasContent = false;

  for (const char of raw) {
    if (quote !== undefined) {
      if (char === quote) {
        quote = undefined;
      } else {
        current += char;
        hasContent = true;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      hasContent = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasContent) {
        out.push(current);
        current = "";
        hasContent = false;
      }
      continue;
    }
    current += char;
    hasContent = true;
  }

  if (hasContent) out.push(current);
  return out;
}

/** Same skill body placeholder expansion as Kimi Code; harness does not parse `arguments` frontmatter. */
function expandSkillContent(body: string, rawArgs: string, dir: string): string {
  const tokens = tokenizeArgs(rawArgs);
  let content = body
    .replaceAll(/\$ARGUMENTS\[(\d+)\]/g, (_match, index: string) =>
      escapeXmlTags(tokens[Number.parseInt(index, 10)] ?? ""))
    .replaceAll(/\$(\d+)(?!\w)/g, (_match, index: string) =>
      escapeXmlTags(tokens[Number.parseInt(index, 10)] ?? ""))
    .replaceAll("$ARGUMENTS", escapeXmlTags(rawArgs));

  const hasArgumentPlaceholder = content !== body;
  content = content
    .replaceAll("${KIMI_SKILL_DIR}", dir)
    .replaceAll("${KIMI_SESSION_ID}", "");

  return !hasArgumentPlaceholder && rawArgs.length > 0
    ? `${content}\n\nARGUMENTS: ${escapeXmlTags(rawArgs)}`
    : content;
}

function skillSource(source: SkillSource): string {
  if (source instanceof ProjectSkillSource) return "project";
  if (source instanceof UserSkillSource) return "user";
  if (source instanceof BuiltinSkillSource) return "builtin";
  return source.formatName ? "plugin" : "extra";
}

const pendingSkillReminders = new WeakMap<Context, UserMessage[]>();

export function getPendingSkillReminders(context: Context): UserMessage[] {
  let list = pendingSkillReminders.get(context);
  if (!list) {
    list = [];
    pendingSkillReminders.set(context, list);
  }
  return list;
}

export function createSkillTool(
  skills: SkillsService,
  fs: FsService,
  cwdService: CwdService,
  context: Context | undefined,
  hasLoop: boolean,
) {
  const cwd = cwdService.cwd;
  const pendingReminders = context !== undefined ? getPendingSkillReminders(context) : undefined;

  return kimiTool({
    name: "Skill",
    description: SKILL_DESCRIPTION,
    parameters: skillParameters,
    async execute(args, ctx) {
      const listing = await skills.discover();
      const listedPath = args.path;
      const wanted = args.skill.toLowerCase();
      const skill = listedPath !== undefined
        ? listing.find((candidate) =>
            candidate.path.display === listedPath ||
            resolve(candidate.path.display) === resolveToolPath(cwd, listedPath),
          )
        : listing.find((candidate) => candidate.name.toLowerCase() === wanted);
      if (skill === undefined) {
        throw new Error(`Skill "${args.skill}" not found in the current skill listing.`);
      }
      if (skill.disableModelInvocation) {
        throw new Error(
          `Skill "${args.skill}" can only be triggered by the user (model invocation is disabled).`,
        );
      }

      const joinable = skill.path as FsPath & { join?(segment: string): FsPath };
      const dir =
        typeof joinable.join === "function" ? joinable.join("..").display : dirname(resolve(skill.path.display));
      const raw = new TextDecoder().decode((await fs.read(skill.path)).bytes);
      let content = expandSkillContent(stripFrontmatter(raw).trim(), args.args ?? "", dir);
      const extra = skill.source.instructions?.();
      if (extra) content = `${content}\n\n${extra}`;
      const attributes = [
        ` name="${escapeXml(skill.name)}"`,
        ` trigger="model-tool"`,
        ` source="${escapeXml(skillSource(skill.source))}"`,
        ` dir="${escapeXml(dir)}"`,
        ` args="${escapeXml(args.args ?? "")}"`,
      ].join("");
      const block = [`<skill-loaded${attributes}>`, content, "</skill-loaded>"].join("\n");
      if (hasLoop && pendingReminders !== undefined) {
        pendingReminders.push(
          UserMessage.create({
            content: [
              TextBlock.create({
                text: `Skill tool loaded instructions for this request. Follow them.\n\n${block}`,
              }),
            ],
            triggersStep: false,
          }),
        );
        return ToolResultMessage.create({
          toolCallId: ctx.callId,
          toolName: ctx.toolName,
          content: [
            TextBlock.create({
              text: `Skill "${skill.name}" loaded inline. Follow its instructions.`,
            }),
          ],
        });
      }
      return ToolResultMessage.create({
        toolCallId: ctx.callId,
        toolName: ctx.toolName,
        content: [
          TextBlock.create({
            text: `Skill "${skill.name}" loaded inline. Follow its instructions.\n\n${block}`,
          }),
        ],
      });
    },
  });
}
