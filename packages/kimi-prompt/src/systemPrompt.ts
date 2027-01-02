// Copyright (c) 2026 Moonshot AI. Portions adapted from Kimi Code under the MIT License (see ../LICENSE.kimi and ../../NOTICE).

import {
  ADDITIONAL_DIRS_SECTION_PROSE,
  CODING_SECTION,
  DEFAULT_PRODUCT_NAME,
  DEFAULT_REPLY_STYLE_GUIDE,
  DELIVERING_WORK_READ_ONLY_SECTION,
  DELIVERING_WORK_SECTION,
  NOTIFY_USER_GUIDANCE,
  PLAN_MODE_GUIDANCE,
  PLUGIN_SECTIONS_PROSE,
  PROJECT_INFORMATION_SECTION,
  SKILLS_SECTION_INACTIVE_PROSE,
  SKILLS_SECTION_PROSE,
  SYSTEM_PROMPT_TEMPLATE,
  TODO_LIST_GUIDANCE,
  WINDOWS_NOTES,
} from "./instructions.ts";
import { renderPrompt } from "./prompt.ts";

const AGENTS_MD_UPDATE =
  " If you change anything an `AGENTS.md` documents, update that `AGENTS.md` to match.";

export interface KimiPromptContext {
  readonly productName?: string;
  readonly cwd: string;
  readonly osKind: string;
  readonly shellName?: string;
  readonly shellPath?: string;
  readonly cwdListing?: string;
  readonly agentsMd?: string;
  readonly skills?: string;
  readonly pluginSections?: string;
  readonly additionalDirsInfo?: string;
  readonly skillActive?: boolean;
  readonly todoListActive?: boolean;
  readonly notifyUserActive?: boolean;
  readonly planModeAvailable?: boolean;
}

export interface KimiSystemPromptOptions {
  readonly roleAdditional?: string;
  readonly readOnly?: boolean;
}

function systemPromptVars(
  context: KimiPromptContext,
  options: KimiSystemPromptOptions,
): Record<string, string> {
  const shellName = context.shellName ?? "";
  const shellPath = context.shellPath ?? "";
  const skillActive = context.skillActive ?? options.readOnly !== true;
  const skills = context.skills ?? "";
  const pluginSections = context.pluginSections ?? "";
  const additionalDirsInfo = context.additionalDirsInfo ?? "";
  const agentsMd = context.agentsMd ?? "";
  const todoListGuidance = context.todoListActive === true ? `${TODO_LIST_GUIDANCE}\n\n` : "";
  const deliveringWorkSection =
    options.readOnly === true
      ? DELIVERING_WORK_READ_ONLY_SECTION
      : renderPrompt(DELIVERING_WORK_SECTION, {
          plan_mode_guidance:
            context.planModeAvailable === true ? `${PLAN_MODE_GUIDANCE}\n\n` : "",
          todo_list_guidance: todoListGuidance,
        });
  return {
    role_additional: "",
    product_name: context.productName ?? DEFAULT_PRODUCT_NAME,
    reply_style_guide: DEFAULT_REPLY_STYLE_GUIDE,
    notify_user_guidance: context.notifyUserActive === true ? ` ${NOTIFY_USER_GUIDANCE}` : "",
    todo_list_guidance: todoListGuidance,
    coding_section: options.readOnly === true ? "" : `${CODING_SECTION}\n`,
    delivering_work_section: `${deliveringWorkSection}\n`,
    os: context.osKind,
    windows_notes: context.osKind === "Windows" ? `\n\n${WINDOWS_NOTES}\n\n` : "",
    shell: shellName.length > 0 ? `${shellName} (\`${shellPath}\`)` : "",
    cwd: context.cwd,
    cwd_listing: context.cwdListing ?? "",
    agents_md: agentsMd,
    agents_section:
      agentsMd.length > 0 || options.readOnly !== true
        ? renderPrompt(PROJECT_INFORMATION_SECTION, {
            agents_md: agentsMd,
            agents_md_update: options.readOnly === true ? "" : AGENTS_MD_UPDATE,
          })
        : "",
    additional_dirs_info: additionalDirsInfo,
    additional_dirs_section:
      additionalDirsInfo.length > 0
        ? `\n\n## Additional Directories\n\n${ADDITIONAL_DIRS_SECTION_PROSE}\n\n${additionalDirsInfo}\n\n`
        : "",
    skills,
    skills_section:
      skills.length > 0
        ? `\n\n# Skills\n\n${skillActive ? SKILLS_SECTION_PROSE : SKILLS_SECTION_INACTIVE_PROSE}\n\n${skills}\n\n`
        : "",
    plugin_sections:
      pluginSections.length > 0
        ? `\n\n# Plugin Instructions\n\n${PLUGIN_SECTIONS_PROSE}\n\n${pluginSections}\n\n`
        : "",
  };
}

export function buildKimiSystemPrompt(
  context: KimiPromptContext,
  options: KimiSystemPromptOptions = {},
): string {
  return renderPrompt(SYSTEM_PROMPT_TEMPLATE, {
    ...systemPromptVars(context, options),
    role_additional: options.roleAdditional ?? "",
  });
}

export interface KimiSystemPromptInput extends KimiPromptContext, KimiSystemPromptOptions {
  readonly customSystemPrompt?: string;
  readonly appendSystemPrompt?: string;
}

export function renderKimiSystemPrompt(input: KimiSystemPromptInput): string {
  const base =
    input.customSystemPrompt !== undefined
      ? input.customSystemPrompt
      : buildKimiSystemPrompt(input, {
          roleAdditional: input.roleAdditional,
          readOnly: input.readOnly,
        });
  return input.appendSystemPrompt ? `${base}\n\n${input.appendSystemPrompt}` : base;
}
