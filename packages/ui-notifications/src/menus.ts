import { Menu, MenuAction } from "@harness/ui-menu";
import type { UiNotificationService } from "./index.ts";

export interface NotificationMenuContext {
  readonly id: number;
  readonly message: string;
}

export function createNotificationMenu(
  notifications: Pick<UiNotificationService, "prompts" | "suppress">,
  isDisposed: () => boolean,
) {
  return new Menu({
    actions: (context: NotificationMenuContext) => {
      const prompt = notifications.prompts.value.find((item) => item.id === context.id);
      if (isDisposed() || !prompt || prompt.modal || prompt.message !== context.message) return [];
      return [
        MenuAction.create({
          id: "copy", label: "Copy Message",
          run: () => navigator.clipboard.writeText(
            [context.message, prompt.detail].filter(Boolean).join("\n\n"),
          ),
        }),
        ...(prompt.notificationId
          ? [
              MenuAction.create({
                id: "suppress",
                label: "Don't Show Again",
                run: () => notifications.suppress(prompt.notificationId!),
              }),
            ]
          : []),
        MenuAction.create({
          id: "dismiss", label: "Dismiss Notification",
          run: () => prompt.finish(),
        }),
      ];
    },
  });
}
