import type { VscodeConfigService } from "@harness/vscode-config";
import type { UiNotificationService } from "@harness/ui-notifications";
import type { UiThemeService } from "@harness/ui-theme";
import {
  createExtensionContributions,
  type ExtensionContributions,
  type ExtensionContributionSnapshot,
} from "@harness/vscode-contributions";
import { effectScope, shallowRef, triggerRef, watch, type EffectScope, type ShallowRef } from "vue";
import {
  readConfigurationDefaults,
  readMachineScopedConfigurationKeys,
} from "./configuration-defaults.ts";
import {
  readCustomEditors,
  type CustomEditorContribution,
} from "./custom-editor-contributions.ts";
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
  readonly customEditors: ShallowRef<readonly CustomEditorContribution[]> = shallowRef([]);
  readonly machineScopedKeys: ShallowRef<ReadonlySet<string>> = shallowRef(new Set());
  readonly active: ShallowRef<ExtensionContributions | undefined> = shallowRef();
  private readonly scope = effectScope();
  private adapter?: ExtensionContributions;
  private defaults?: EffectScope;
  private readonly profiles = shallowRef<readonly TerminalProfileContribution[]>([]);
  private disposed = false;
  private load = 0;
  private pending = Promise.resolve();

  constructor(
    private readonly config: Pick<VscodeConfigService, "get" | "useDefaults">,
    private readonly theme: Pick<UiThemeService, "theme" | "setKind">,
    private readonly notifications: Pick<UiNotificationService, "notify">,
    private readonly getSnapshots: () => Promise<readonly ExtensionContributionSnapshot[]>,
  ) {
    watch(
      () => [this.config.get<string>("workbench.colorTheme"), this.theme.theme.value] as const,
      ([configured, kind]) => {
        if (configured && this.adapter?.availableThemes.some((theme) => theme.id === configured))
          this.adapter.setTheme(configured);
        else this.adapter?.setDefaultTheme(kind);
      },
    );
    watch(
      () => [
        this.config.get<string>("workbench.colorTheme"),
        this.active.value?.availableThemes,
      ] as const,
      ([configured, themes]) => {
        if (!configured) {
          this.theme.setKind(undefined);
          return;
        }
        if (!themes) return;
        const theme = themes.find((item) => item.id === configured);
        this.theme.setKind(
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
      () => this.config.get<string | null>("workbench.iconTheme", "vs-seti"),
      (id) => {
        if (!this.adapter) return;
        if (!id) {
          this.adapter.clearIconTheme();
        } else if (this.adapter.availableIconThemes.some((theme) => theme.id === id)) {
          this.adapter.setIconTheme(id);
        }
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
    const run = async () => {
      if (this.disposed || load !== this.load) return;
      this.profiles.value = readTerminalProfiles(snapshots);
      this.customEditors.value = readCustomEditors(snapshots);
      this.clear();
      if (!snapshots.length) {
        this.theme.setKind(undefined);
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
      const contributed = snapshots.map(({ contributes }) => contributes);
      const defaults = readConfigurationDefaults(contributed);
      this.machineScopedKeys.value = readMachineScopedConfigurationKeys(contributed);
      this.defaults = this.scope.run(() => effectScope());
      this.defaults?.run(() => this.config.useDefaults(defaults));
      const configuredIconTheme = this.config.get<string | null>("workbench.iconTheme", "vs-seti");
      let adapter: ExtensionContributions | undefined;
      adapter = await createExtensionContributions(snapshots, {
        theme: this.config.get<string>("workbench.colorTheme"),
        themeKind: this.theme.theme.value,
        iconTheme: configuredIconTheme || undefined,
        getMaxTokenizationLineLength: (languageId) =>
          this.config.get<number>("editor.maxTokenizationLineLength", undefined, languageId),
        onDidChange: () => {
          if (adapter && this.active.value === adapter) triggerRef(this.active);
        },
      });
      if (this.disposed || load !== this.load) {
        adapter.dispose();
        return;
      }
      this.adapter = adapter;
      this.active.value = adapter;
      // When the default icon theme ("vs-seti") is unavailable and user has not explicitly cleared it,
      // auto-activate an installed icon theme matching the current light/dark workbench theme.
      if (
        configuredIconTheme !== "" &&
        configuredIconTheme !== null &&
        adapter.availableIconThemes.length > 0 &&
        !adapter.availableIconThemes.some((theme) => theme.id === configuredIconTheme)
      ) {
        const isLight = this.theme.theme.value === "light";
        const preferred =
          adapter.availableIconThemes.find((theme) => {
            const text = `${theme.id} ${theme.label}`.toLowerCase();
            return isLight ? text.includes("latte") || text.includes("light") : text.includes("mocha") || text.includes("dark");
          }) ?? adapter.availableIconThemes[0]!;
        adapter.setIconTheme(preferred.id);
        this.defaults?.run(() => this.config.useDefaults({ "workbench.iconTheme": preferred.id }));
      }
      for (const issue of adapter.issues)
        this.notifications.notify(`${issue.extensionId}: ${issue.message}`, { severity: "error" });
    };
    this.pending = this.pending.then(run, run);
    await this.pending;
  }

  dispose(): void {
    this.disposed = true;
    this.profiles.value = [];
    this.customEditors.value = [];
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
    this.active.value = undefined;
    this.defaults?.stop();
    this.defaults = undefined;
  }
}
