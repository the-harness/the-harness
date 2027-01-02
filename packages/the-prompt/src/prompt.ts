import { AgentsMdService, type AgentsMdFile } from "@harness/agents-md";
import { Context } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import {
  extractText,
  snapshotSystemPrompt,
  SystemMessage,
  TextBlock,
  type Message,
} from "@harness/llm";
import { ModelContextWindowField, ModelMaxTokensField } from "@harness/model";
import { ModelSelectionService } from "@harness/model-selection";
import { SkillsService } from "@harness/skills";

const COMPACTION_RESERVE_TOKENS = 16384;

const PREAMBLE =
  "You are a coding assistant running inside The Harness, a Programmatic Tool Calling (PTC) agent harness. Orchestrate workspace, subagent, skill, and MCP operations by writing JavaScript in `run_code`.";

const TOOLS =
  "- run_code: Execute JavaScript in an isolated Node VM with top-level `await` and registered SDK namespaces.";

const RULES = [
  '- Always invoke `run_code` with a first-line pragma `// @run_code: {"description": "..."}` (optional `"timeout": ms`), followed by raw JavaScript.',
  "- Only `run_code` is available as a top-level tool. Use the registered namespaces inside `run_code` (see `<ptc_namespace>` sections for exact signatures).",
  "- Use `inspect(...values)` to emit strings, objects, or image blocks back from `run_code` (`console.log` is not captured).",
  "- Batch independent operations with `Promise.all([...])` inside a single `run_code` call instead of sequential turns.",
  "- Example:",
  "```js",
  '// @run_code: {"description": "Read package.json and list TypeScript files"}',
  "const [pkg, files] = await Promise.all([",
  '  Local.readFile("package.json", "utf8"),',
  '  Local.glob("src/**/*.ts"),',
  "]);",
  "inspect({ name: JSON.parse(pkg).name, files });",
  "```",
  "- Be concise in your responses and show file paths clearly when working with files.",
].join("\n");

const SECTION_IDS = new Set(["preamble", "tools", "rules", "project_context", "skills", "cwd"]);

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function renderProjectContext(files: readonly AgentsMdFile[]): string {
  return [
    "Project-specific instructions and guidelines:",
    ...files.map(
      ({ path, content }) =>
        `<project_instructions path="${path}">\n${content}\n</project_instructions>`,
    ),
  ].join("\n\n");
}

function renderSkills(
  skills: readonly { name: string; description: string; location: string }[],
): string {
  return [
    "The following skills provide specialized instructions and capabilities for specific tasks.",
    "When a task matches a skill's description, load it BEFORE taking task actions and follow its instructions.",
    'Use `SkillFs.inspectFile("<skill-name>/SKILL.md")` or `Local.inspectFile(path)` inside `run_code` to load a skill.',
    "Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
    "",
    "<available_skills>",
    ...skills.flatMap((skill) => [
      "  <skill>",
      `    <name>${escapeXml(skill.name)}</name>`,
      `    <description>${escapeXml(skill.description)}</description>`,
      `    <location>${escapeXml(skill.location)}</location>`,
      "  </skill>",
    ]),
    "</available_skills>",
  ].join("\n");
}

function createSection(sectionId: string, text?: string): SystemMessage {
  return SystemMessage.create({
    sectionId,
    content: text === undefined ? [] : [TextBlock.create({ text })],
  });
}

export class ThePromptService {
  private readonly context = inject(Context);
  private readonly cwd = optionalInject(CwdService);
  private readonly agentsMd = optionalInject(AgentsMdService);
  private readonly skills = optionalInject(SkillsService);
  private readonly modelSelection = optionalInject(ModelSelectionService);

  readSections(): Readonly<Record<string, string>> {
    const sections: Record<string, string> = {
      preamble: PREAMBLE,
      tools: `<tools>\n${TOOLS}\n</tools>`,
      rules: `<rules>\n${RULES}\n</rules>`,
    };
    const contextFiles = this.agentsMd?.discover() ?? [];
    if (contextFiles.length > 0) {
      sections.project_context = `<project_context>\n${renderProjectContext(contextFiles)}\n</project_context>`;
    }
    const modelSkills =
      this.skills?.current.value
        .filter((skill) => !skill.disableModelInvocation)
        .map((skill) => ({ ...skill, location: skill.path.display })) ?? [];
    if (modelSkills.length > 0) {
      sections.skills = `<skills>\n${renderSkills(modelSkills)}\n</skills>`;
    }
    sections.cwd = `<cwd>\n${(this.cwd?.cwd ?? "").replaceAll("\\", "/")}\n</cwd>`;
    return sections;
  }

  prepare(messages: readonly Message[]): readonly SystemMessage[] {
    const systems = snapshotSystemPrompt(
      messages.filter((message): message is SystemMessage => message instanceof SystemMessage),
    );
    const previous = new Map(
      systems.map((message) => [message.sectionId, extractText(message.content)]),
    );
    const current = this.readSections();
    const updates: SystemMessage[] = [];
    for (const [id, text] of Object.entries(current)) {
      if (previous.get(id) !== text) updates.push(createSection(id, text));
    }
    for (const message of systems) {
      const id = message.sectionId;
      if (id !== undefined && !Object.hasOwn(current, id) && SECTION_IDS.has(id)) {
        updates.push(createSection(id));
      }
    }
    return updates;
  }

  resolveCompactionBudget(): number | undefined {
    const model = this.modelSelection?.model;
    if (model === undefined) return undefined;
    const contextWindow = model.get(ModelContextWindowField) ?? 0;
    if (contextWindow <= 0) return undefined;
    const maxOutputTokens = Math.max(model.get(ModelMaxTokensField) ?? 0, 0);
    const inputLimit = contextWindow - maxOutputTokens;
    if (inputLimit <= 0) return undefined;
    const capped = Math.min(Math.floor(inputLimit * 0.85), inputLimit - COMPACTION_RESERVE_TOKENS);
    return (capped > 0 ? capped : Math.floor(inputLimit * 0.8)) || undefined;
  }

  async onPrepareMessages(
    history: readonly Message[],
    next: (history: readonly Message[]) => Promise<readonly Message[]>,
  ): Promise<readonly Message[]> {
    if (this.context.length === 0) {
      this.context.pending.unshift(...this.prepare(this.context.pending));
    } else {
      const updates = this.prepare([...history, ...this.context.pending]);
      if (updates.length > 0) this.context.pending.push(...updates);
    }
    return next(history);
  }
}
