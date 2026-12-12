import type { VscodeConfigService } from "@harness/vscode-config";
import type { UiNotificationService } from "@harness/ui-notifications";
import type { UiWorkbenchService } from "@harness/ui-workbench";
import {
  activeContributions,
  queueContributionUpdate,
} from "@harness/vscode-contributions/contribution-state";
import {
  createExtensionContributions,
  type ExtensionContributions,
  type ExtensionContributionSnapshot,
} from "@harness/vscode-contributions";
import { effectScope, shallowRef, watch, type EffectScope, type ShallowRef } from "vue";
import { readConfigurationDefaults } from "./configuration-defaults.ts";
import {
  emptyMenuContributions,
  readMenuContributions,
  type ExtensionMenuContributions,
} from "./menu-contributions.ts";
import {
  readResourceLabelFormatters,
  type ResourceLabelFormatter,
} from "./resource-labels.ts";
import {
  readViewContributions,
  readViewsWelcome,
  type ContributedViewContainer,
  type ContributedViewWelcome,
} from "./view-contributions.ts";

export interface TerminalProfileContribution {
  readonly extensionId: string;
  readonly id: string;
  readonly title: string;
}

function readTerminalProfiles(
  snapshots: readonly ExtensionContributionSnapshot[],
): TerminalProfileContribution[] {
  return snapshots.flatMap(({ id: extensionId, contributes }) => {
    const terminal = contributes.terminal as { profiles?: unknown } | undefined;
    if (!Array.isArray(terminal?.profiles)) return [];
    return terminal.profiles.flatMap((profile) =>
      typeof profile?.id === "string" && profile.id.length &&
      typeof profile?.title === "string" && profile.title.length
        ? [{ extensionId, id: profile.id, title: profile.title }]
        : [],
    );
  });
}

export class ClientContributions {
  readonly viewContainers: ShallowRef<readonly ContributedViewContainer[]> = shallowRef([]);
  readonly viewsWelcome: ShallowRef<readonly ContributedViewWelcome[]> = shallowRef([]);
  readonly menuContributions: ShallowRef<ExtensionMenuContributions> = shallowRef(emptyMenuContributions);
  readonly resourceLabelFormatters: ShallowRef<readonly ResourceLabelFormatter[]> = shallowRef([]);
  private readonly scope = effectScope();
  private adapter?: ExtensionContributions;
  private defaults?: EffectScope;
  private readonly profiles = shallowRef<readonly TerminalProfileContribution[]>([]);
  private disposed = false;
  private load = 0;
  private pending = Promise.resolve();
  private readonly config: Pick<VscodeConfigService, "get" | "useDefaults">;
  private readonly workbench: Pick<UiWorkbenchService, "theme" | "setThemeKind">;
  private readonly notifications: Pick<UiNotificationService, "notify">;
  private readonly getSnapshots: () => Promise<readonly ExtensionContributionSnapshot[]>;

  constructor(
    config: Pick<VscodeConfigService, "get" | "useDefaults">,
    workbench: Pick<UiWorkbenchService, "theme" | "setThemeKind">,
    notifications: Pick<UiNotificationService, "notify">,
    getSnapshots: () => Promise<readonly ExtensionContributionSnapshot[]>,
  ) {
    this.config = config;
    this.workbench = workbench;
    this.notifications = notifications;
    this.getSnapshots = getSnapshots;
    watch(
      () => [this.config.get<string>("workbench.colorTheme"), this.workbench.theme.value] as const,
      ([configured, kind]) => {
        if (configured && this.adapter?.availableThemes.some((theme) => theme.id === configured))
          this.adapter.setTheme(configured);
        else this.adapter?.setDefaultTheme(kind);
      },
    );
    watch(
      () => [
        this.config.get<string>("workbench.colorTheme"),
        activeContributions.value?.availableThemes,
      ] as const,
      ([configured, themes]) => {
        const theme = configured ? themes?.find((item) => item.id === configured) : undefined;
        this.workbench.setThemeKind(
          theme === undefined
            ? undefined
            : theme.uiTheme === "vs" || theme.uiTheme === "hc-light"
              ? "light"
              : "dark",
        );
      },
      { immediate: true },
    );
    watch(
      () => this.config.get<string>("workbench.iconTheme", "vs-seti"),
      (id) => {
        if (id && this.adapter?.availableIconThemes.some((theme) => theme.id === id))
          this.adapter.setIconTheme(id);
      },
    );
    watch(
      () => this.config.get<string>("workbench.productIconTheme"),
      (id) => {
        if (id && this.adapter?.availableProductIconThemes.some((theme) => theme.id === id))
          this.adapter.setProductIconTheme(id);
      },
    );
  }

  get terminalProfiles(): readonly TerminalProfileContribution[] {
    return this.profiles.value;
  }

  get generation(): number {
    return this.load;
  }

  get queuedUpdate(): Promise<void> {
    return this.pending;
  }

  async refresh(): Promise<void> {
    const load = ++this.load;
    const snapshots = await this.getSnapshots();
    this.pending = queueContributionUpdate(async () => {
      if (this.disposed || load !== this.load) return;
      this.profiles.value = readTerminalProfiles(snapshots);
      this.clear();
      if (!snapshots.length) {
        this.viewContainers.value = [];
        this.viewsWelcome.value = [];
        this.menuContributions.value = emptyMenuContributions;
        this.resourceLabelFormatters.value = [];
        return;
      }

      this.viewContainers.value = readViewContributions(snapshots);
      this.viewsWelcome.value = readViewsWelcome(snapshots);
      this.menuContributions.value = readMenuContributions(snapshots);
      this.resourceLabelFormatters.value = readResourceLabelFormatters(snapshots);
      const defaults = readConfigurationDefaults(snapshots.map(({ contributes }) => contributes));
      this.defaults = this.scope.run(() => effectScope());
      this.defaults?.run(() => this.config.useDefaults(defaults));
      const adapter = await createExtensionContributions(snapshots, {
        theme: this.config.get<string>("workbench.colorTheme"),
        themeKind: this.workbench.theme.value,
        iconTheme: this.config.get<string>("workbench.iconTheme", "vs-seti"),
        getMaxTokenizationLineLength: (languageId) =>
          this.config.get<number>("editor.maxTokenizationLineLength", undefined, languageId),
      });
      if (this.disposed || load !== this.load) {
        adapter.dispose();
        return;
      }
      this.adapter = adapter;
      for (const issue of adapter.issues)
        this.notifications.notify(`${issue.extensionId}: ${issue.message}`, { severity: "error" });
    });
    await this.pending;
  }

  dispose(): void {
    this.disposed = true;
    this.profiles.value = [];
    this.clear();
    this.scope.stop();
  }

  private clear(): void {
    this.viewContainers.value = [];
    this.viewsWelcome.value = [];
    this.menuContributions.value = emptyMenuContributions;
    this.resourceLabelFormatters.value = [];
    this.adapter?.dispose();
    this.adapter = undefined;
    this.defaults?.stop();
    this.defaults = undefined;
  }
}
