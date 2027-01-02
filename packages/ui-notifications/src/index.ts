import { optionalInject } from "@harness/di";
import { CrossTabSync, UiStorageService } from "@harness/ui-storage";
import { computed, onScopeDispose, shallowReactive, shallowRef } from "vue";
import { z } from "zod";
import { createNotificationMenu } from "./menus.ts";

export type { NotificationMenuContext } from "./menus.ts";

export type NotificationSeverity = "success" | "info" | "warning" | "error";

export interface NotificationOptions {
  message: string;
  severity: NotificationSeverity;
  actions: readonly string[];
  modal?: boolean;
  detail?: string;
  cancelAction?: number;
  durationMs?: number;
  notificationId?: string;
}

export interface NotifyOptions {
  severity?: NotificationSeverity;
  durationMs?: number;
  detail?: string;
}

interface NotificationRequest extends NotificationOptions {
  readonly id: number;
  readonly transient?: boolean;
  finish(selected?: number): void;
}

const SUPPRESSED_STORAGE_NAMESPACE = "core:ui-notifications";

export class UiNotificationService {
  readonly menu = createNotificationMenu(this, () => this.disposed);
  private readonly pending = shallowRef<readonly Readonly<NotificationRequest>[]>(
    Object.freeze([]),
  );
  readonly prompts = computed(() => this.pending.value);

  private readonly storageState: { suppressedIds: string[] };
  private nextPromptId = 0;
  private disposed = false;

  constructor() {
    let storage: UiStorageService | undefined;
    try {
      storage = optionalInject(UiStorageService);
    } catch {
      storage = undefined;
    }
    this.storageState = storage
      ? storage.use(
          SUPPRESSED_STORAGE_NAMESPACE,
          { suppressedIds: z.array(z.string()).default([]) },
          new CrossTabSync(),
        )
      : shallowReactive({ suppressedIds: [] as string[] });
    onScopeDispose(() => {
      this.disposed = true;
      for (const prompt of this.prompts.value) prompt.finish();
    });
  }

  isSuppressed(notificationId: string): boolean {
    return notificationId.length > 0 && this.storageState.suppressedIds.includes(notificationId);
  }

  suppress(notificationId: string): void {
    if (!notificationId) return;
    if (!this.storageState.suppressedIds.includes(notificationId)) {
      this.storageState.suppressedIds = [...this.storageState.suppressedIds, notificationId];
    }
    for (const prompt of this.prompts.value) {
      if (prompt.notificationId === notificationId) prompt.finish();
    }
  }

  notify(message: string, options?: number | NotifyOptions): void {
    const resolved = typeof options === "number" ? { durationMs: options } : (options ?? {});
    const severity = resolved.severity ?? "info";
    for (const prompt of this.prompts.value) {
      if (
        prompt.transient &&
        prompt.severity === severity &&
        prompt.message === message &&
        prompt.detail === resolved.detail
      ) {
        prompt.finish();
      }
    }
    void this.push(
      {
        message,
        severity,
        actions: [],
        detail: resolved.detail,
        durationMs: resolved.durationMs,
      },
      true,
    );
  }

  success(message: string, options?: number | Omit<NotifyOptions, "severity">): void {
    this.notify(message, withSeverity("success", options));
  }

  info(message: string, options?: number | Omit<NotifyOptions, "severity">): void {
    this.notify(message, withSeverity("info", options));
  }

  warning(message: string, options?: number | Omit<NotifyOptions, "severity">): void {
    this.notify(message, withSeverity("warning", options));
  }

  error(message: string, options?: number | Omit<NotifyOptions, "severity">): void {
    this.notify(message, withSeverity("error", options));
  }

  dismiss(): void {
    for (const prompt of this.prompts.value) {
      if (prompt.transient) prompt.finish();
    }
  }

  showMessage(options: NotificationOptions, signal?: AbortSignal): Promise<number | undefined> {
    return this.push(options, false, signal);
  }

  private push(
    options: NotificationOptions,
    transient: boolean,
    signal?: AbortSignal,
  ): Promise<number | undefined> {
    if (this.disposed || signal?.aborted) return Promise.resolve(undefined);
    const notificationId = options.notificationId?.length ? options.notificationId : undefined;
    if (notificationId && this.isSuppressed(notificationId)) return Promise.resolve(undefined);
    if (notificationId && !options.modal) {
      for (const prompt of this.prompts.value) {
        if (!prompt.modal && prompt.notificationId === notificationId) {
          prompt.finish();
        }
      }
    }

    return new Promise((resolve) => {
      const id = ++this.nextPromptId;
      const abort = () => finish();
      let finished = false;
      const finish = (selected?: number) => {
        if (finished) return;
        finished = true;
        this.pending.value = Object.freeze(this.pending.value.filter((prompt) => prompt.id !== id));
        signal?.removeEventListener("abort", abort);
        resolve(selected);
      };

      signal?.addEventListener("abort", abort, { once: true });
      const defaultDuration =
        options.severity === "error" ? 15000 : options.severity === "warning" ? 12000 : 10000;
      const durationMs =
        options.modal || (options.actions.length > 0 && options.severity === "error")
          ? 0
          : (options.durationMs ?? defaultDuration);
      this.pending.value = Object.freeze([
        ...this.prompts.value,
        Object.freeze({
          ...options,
          notificationId,
          actions: Object.freeze([...options.actions]),
          durationMs,
          id,
          transient,
          finish,
        }),
      ]);
    });
  }
}

function withSeverity(
  severity: NotificationSeverity,
  options?: number | Omit<NotifyOptions, "severity">,
): NotifyOptions {
  return typeof options === "number" ? { severity, durationMs: options } : { ...options, severity };
}

export { default as NotificationCenter } from "./components/NotificationCenterHost.vue";
