import { UserMessage, type Message } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { getMessageText } from "@harness/chat-transcript/ui";
import { getPendingText } from "@harness/chat-queue/ui";
import { Menu, MenuAction } from "@harness/ui-menu";

export interface ChatMenuContext {
  readonly sessionId: SessionId;
  readonly messages: readonly Message[];
  readonly message?: Message;
  readonly input?: UserMessage;
  readonly queueTurnActions?: readonly MenuAction[];
  readonly selection: string;
  readonly link?: string;
  readonly canEdit: boolean;
  readonly canReuse: boolean;
  readonly edit: () => void;
  readonly remove: () => Promise<void>;
  readonly openLink: () => void;
  readonly reuse: () => void;
  readonly selectAll: () => void;
}

export function createChatMenu() {
  return new Menu({
    queue: (context: ChatMenuContext) =>
      context.input
        ? [
            MenuAction.create({ id: "edit", label: "Edit", disabled: !context.canEdit, run: context.edit }),
            MenuAction.create({
              id: "copy",
              label: "Copy",
              disabled: !getPendingText(context.input),
              run: () => navigator.clipboard.writeText(getPendingText(context.input!)),
            }),
            MenuAction.create({ id: "remove", label: "Remove", run: context.remove }),
          ]
        : [],
    clipboard: (context: ChatMenuContext) => {
      if (context.input) return [];
      const messageText = context.message ? getMessageText(context.message) : undefined;
      return [
        MenuAction.create({
          id: "copy",
          label: "Copy",
          disabled: !context.selection,
          run: () => navigator.clipboard.writeText(context.selection),
        }),
        MenuAction.create({
          id: "copy-message",
          label: context.message ? "Copy Message" : "Copy Conversation",
          disabled: context.message ? !messageText : !context.messages.length,
          run: () =>
            navigator.clipboard.writeText(
              messageText ?? context.messages.map(getMessageText).filter(Boolean).join("\n\n"),
            ),
        }),
      ];
    },
    links: (context: ChatMenuContext) =>
      context.input || !context.link
        ? []
        : [
            MenuAction.create({ id: "open-link", label: "Open Link", run: context.openLink }),
            MenuAction.create({
              id: "copy-link",
              label: "Copy Link",
              run: () => navigator.clipboard.writeText(context.link!),
            }),
          ],
    prompt: (context: ChatMenuContext) =>
      context.input || !(context.message instanceof UserMessage)
        ? []
        : [
            MenuAction.create({
              id: "reuse",
              label: "Reuse Prompt",
              disabled: !context.canReuse,
              run: context.reuse,
            }),
          ],
    turn: (context: ChatMenuContext) => context.queueTurnActions ?? [],
    selection: (context: ChatMenuContext) =>
      context.input
        ? []
        : [MenuAction.create({ id: "select-all", label: "Select All", run: context.selectAll })],
  });
}

export class UiChatMenuService {
  readonly menu = createChatMenu();
}
