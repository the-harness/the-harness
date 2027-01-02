import { brand } from "@harness/brand";
import { inject, optionalInject } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import type { UiModelSelectionService } from "@harness/model-selection/ui";
import type { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionDraftService } from "@harness/session-draft/ui";
import type { SessionId } from "@harness/session-manager/types";
import type { UiSessionManagerService } from "@harness/session-manager/ui";
import type { UiSessionTitleService } from "@harness/session-title/ui";
import { UiSkillsService } from "@harness/skills/ui";
import { UiSlashCommandsService, type UiSlashCommand } from "@harness/slash-commands/ui";
import { getDraftText, UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import type { UiSessionLauncherService } from "@harness/ui-session-launcher";
import type { UiTabsService } from "@harness/ui-tabs";

export function registerChatSlashCommands(
  chat: { readonly sessionId: SessionId; abort(): void },
  sessions: UiSessionManagerService,
  digests: UiSessionDigestService,
  titles: UiSessionTitleService,
  launcher: UiSessionLauncherService | undefined,
  tabs: UiTabsService,
  modelSelection: UiModelSelectionService | undefined,
): void {
  const composer = inject(UiComposerService);
  const slashCommands = inject(UiSlashCommandsService);
  const skills = inject(UiSkillsService);
  const drafts = optionalInject(UiSessionDraftService);
  const dispatched = new WeakSet<UserMessage>();

  slashCommands.hooks.collect.use((_, nextCommands) => {
    const builtins: UiSlashCommand[] = [
      {
        name: "new",
        description: "Start a new conversation",
        execute: async () => {
          const workspaceId = digests.workspaceId(chat.sessionId);
          if (launcher) {
            await launcher.openDraft(workspaceId);
          } else {
            const id = brand<SessionId>(crypto.randomUUID());
            await digests.init(id, workspaceId).catch((error: unknown) => console.error(error));
            await drafts?.mark(id, workspaceId).catch((error: unknown) => console.error(error));
            sessions.create({ id });
            sessions.open(id);
          }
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
          return titles.rename(chat.sessionId, title);
        },
      },
    ];
    const skillCommands: UiSlashCommand[] = skills.skills.value.map((skill) => ({
      name: skill.name,
      description: skill.description,
      argumentHint: "[args]",
      execute: async (args) => {
        const trimmed = args?.trim();
        const text = trimmed ? `/${skill.name} ${trimmed}` : `/${skill.name}`;
        const userMessage = UserMessage.create({ content: [TextBlock.create({ text })] });
        dispatched.add(userMessage);
        const skillMessage = await skills.createMessage(skill.name, trimmed);
        await composer.send(skillMessage ? [userMessage, skillMessage] : [userMessage]);
      },
    }));
    return [...builtins, ...nextCommands(), ...skillCommands];
  });

  composer.hooks.submit.use(async ({ messages }, next) => {
    if (messages.length !== 1 || dispatched.has(messages[0]!)) return next();
    const text = getDraftText(messages[0]!.content).trimStart();
    const match = text.match(/^\/(\S+)(?:\s+([\s\S]*))?$/);
    if (!match) return next();
    const command = slashCommands.commands.value.find((cmd) => cmd.name === match[1]);
    if (!command) return next();
    const args = match[2]?.trim();
    if (command.requiresArgs && !args) {
      composer.draft.value = withDraftText(composer.draft.value, `/${command.name} `);
      composer.requestFocus({ atEnd: true });
      return false;
    }
    const original = composer.draft.value;
    composer.draft.value = withDraftText(original, "");
    try {
      await command.execute(args);
    } catch (error) {
      if (getDraftText(composer.draft.value) === "") composer.draft.value = original;
      composer.notice.value = error instanceof Error ? error.message : `Could not run /${command.name}.`;
    }
    return true;
  });
}
