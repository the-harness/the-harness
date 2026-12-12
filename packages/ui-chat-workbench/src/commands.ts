import { inject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import type { UiModelSelectionService } from "@harness/model-selection/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSkillsService } from "@harness/skills/ui";
import { UiSlashCommandsService, type UiSlashCommand } from "@harness/slash-commands/ui";
import { UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import type { UiSessionsService } from "@harness/ui-sessions";
import type { UiWorkbenchService } from "@harness/ui-workbench";

export function registerChatSlashCommands(
  chat: { readonly sessionId: SessionId; abort(): void },
  sessions: UiSessionsService,
  workbench: UiWorkbenchService,
  modelSelection: UiModelSelectionService | undefined,
): void {
  const composer = inject(UiComposerService);
  const slashCommands = inject(UiSlashCommandsService);
  const skills = inject(UiSkillsService);

  slashCommands.hooks.collect.use((_, nextCommands) => {
    const builtins: UiSlashCommand[] = [
      {
        name: "new",
        description: "Start a new conversation",
        execute: () => {
          const source = sessions.sessions.value.find(({ id }) => id === chat.sessionId);
          if (!source) return;
          const id = sessions.openDraft(source.workspaceId);
          workbench.openPrimary("session", id);
        },
      },
      {
        name: "clear",
        description: "Clear the composer input",
        execute: () => {
          composer.draft.value = withDraftText(composer.draft.value, "");
        },
      },
      {
        name: "abort",
        description: "Abort the current run",
        execute: () => {
          chat.abort();
        },
      },
      {
        name: "model",
        description: "Switch the active model",
        requiresArgs: true,
        argumentHint: "<model-id>",
        execute: async (args) => {
          const id = args?.trim();
          if (!id) throw new Error("Use /model <model-id>.");
          const selection = modelSelection?.forSession(chat.sessionId);
          if (!selection) throw new Error("Model selection is unavailable.");
          await selection.ensureModels();
          if (!selection.models.value.some((model) => model.id === id)) {
            throw new Error(`Unknown model: ${id}`);
          }
          selection.model.value = id;
        },
      },
      {
        name: "title",
        description: "Rename the current session",
        requiresArgs: true,
        argumentHint: "<title>",
        execute: (args) => {
          const title = args?.trim();
          if (!title) throw new Error("Use /title <title>.");
          sessions.renameSession(chat.sessionId, title);
        },
      },
    ];
    const skillCommands: UiSlashCommand[] = skills.skills.value.map((skill) => ({
      name: skill.name,
      description: skill.description,
      argumentHint: "[args]",
      execute: async (args) => {
        const prompt = await skills.expand(skill.name, args);
        if (prompt) await composer.send([TextBlock.create({ text: prompt })]);
      },
    }));
    return [...builtins, ...skillCommands, ...nextCommands()];
  });
}
