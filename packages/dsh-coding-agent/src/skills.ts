import { loadSkillBody, renderSkillContent } from "@harness/dsh-tools";
import type { Skill } from "@harness/skills";

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function summarizeDescription(desc: string): string {
  const normalized = desc.replace(/\s+/g, " ").trim();
  return normalized.length > 500 ? `${normalized.slice(0, 497)}...` : normalized;
}

export function renderSkillCatalogMessage(
  skills: readonly Skill[],
  isUpdate: boolean,
): string {
  const sorted = [...skills].sort((a, b) => a.name.localeCompare(b.name));
  const lines = sorted.map((s) => `- \`${s.name}\`: ${escapeText(summarizeDescription(s.description))}`);

  const header = isUpdate
    ? "The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:"
    : sorted.length === 0
      ? "No skills could be confirmed in this discovery attempt."
      : "A skill is a reusable set of task-specific instructions. The following skills are available in this session:";

  const footer =
    sorted.length === 0
      ? [
          isUpdate
            ? "No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs."
            : "Wait for an updated catalog before calling the `skill` tool. Do not infer skill instructions from an empty catalog.",
          "A user may still invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool for it.",
        ].join("\n")
      : [
          isUpdate
            ? "Use only names in this replacement catalog. If the user names a listed skill, or the task clearly matches its description, call the `skill` tool with the exact name before acting."
            : "If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
          "A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.",
        ].join("\n");

  return [
    "<system-reminder>",
    header,
    "",
    "<available_skills>",
    ...lines,
    "</available_skills>",
    "",
    footer,
    "</system-reminder>",
  ].join("\n");
}

export function skillCatalogSignature(skills: readonly Skill[]): string {
  return [...skills]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((s) => `${s.name}:${s.description}`)
    .join("\n");
}

const SLASH_SKILL_RE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g;

export function extractInlineSkillInvocations(
  userText: string,
  skills: readonly Skill[],
): readonly string[] {
  const byName = new Map(skills.map((s) => [s.name, s]));
  const seen = new Set<string>();
  const rendered: string[] = [];
  for (const match of userText.matchAll(SLASH_SKILL_RE)) {
    const name = match[2]!;
    if (seen.has(name)) continue;
    const skill = byName.get(name);
    if (!skill) continue;
    seen.add(name);
    rendered.push(renderSkillContent(skill, loadSkillBody(skill)));
  }
  return rendered;
}
