```ts
type NotificationSeverity = "success" | "info" | "warning" | "error";

interface NotificationOptions {
  message: string;
  severity: NotificationSeverity;
  actions: readonly string[];
  modal?: boolean;
  detail?: string;
  cancelAction?: number; // Cancel button index for modal messages
  durationMs?: number; // Auto-dismiss duration for non-modal notifications (ms; 0 disables auto-dismiss)
  notificationId?: string; // Stable identifier enabling deduplication and persistent "Don't Show Again" suppression
}

interface NotifyOptions {
  severity?: NotificationSeverity;
  durationMs?: number;
  detail?: string;
}

interface NotificationMenuContext {
  readonly id: number;
  readonly message: string;
}

interface NotificationRequest extends NotificationOptions {
  readonly id: number;
  readonly transient?: boolean;
  finish(selected?: number): void; // Complete and remove notification
}

class UiNotificationService {
  readonly prompts: ComputedRef<readonly Readonly<NotificationRequest>[]>; // Read-only snapshot of pending notifications
  readonly menu: Menu<NotificationMenuContext, "actions">; // Copy message and dismiss notification
  notify(message: string, options?: number | NotifyOptions): void; // Show toast notification
  success(message: string, options?: number | Omit<NotifyOptions, "severity">): void; // Show success toast
  info(message: string, options?: number | Omit<NotifyOptions, "severity">): void; // Show info toast
  warning(message: string, options?: number | Omit<NotifyOptions, "severity">): void; // Show warning toast
  error(message: string, options?: number | Omit<NotifyOptions, "severity">): void; // Show error toast
  dismiss(): void; // Dismiss toasts created by notify methods
  isSuppressed(notificationId: string): boolean; // Whether notificationId is suppressed
  suppress(notificationId: string): void; // Persist notificationId suppression and close matching prompts
  showMessage(options: NotificationOptions, signal?: AbortSignal): Promise<number | undefined>; // Returns selected action index
}
```
