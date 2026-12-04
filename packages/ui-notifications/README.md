```ts
type NotificationSeverity = "success" | "info" | "warning" | "error";

interface NotificationOptions {
  message: string;
  severity: NotificationSeverity;
  actions: readonly string[];
  modal?: boolean;
  detail?: string;
  cancelAction?: number; // 模态消息的取消按钮下标
  durationMs?: number; // 非模态通知的自动关闭时间（毫秒，0 表示不自动关闭）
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

class UiNotificationService {
  readonly menu: Menu<NotificationMenuContext, "actions">; // 复制消息及关闭通知
  notify(message: string, options?: number | NotifyOptions): void; // 展示提示通知
  success(message: string, options?: number | Omit<NotifyOptions, "severity">): void; // 展示成功提示
  info(message: string, options?: number | Omit<NotifyOptions, "severity">): void; // 展示信息提示
  warning(message: string, options?: number | Omit<NotifyOptions, "severity">): void; // 展示警告提示
  error(message: string, options?: number | Omit<NotifyOptions, "severity">): void; // 展示错误提示
  dismiss(): void; // 关闭由 notify 系列方法创建的提示
  showMessage(options: NotificationOptions, signal?: AbortSignal): Promise<number | undefined>; // 返回选中操作的下标
}
```
