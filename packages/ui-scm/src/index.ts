import { scmGroupKey } from "./group-key.ts";
import { inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiEditorService, openFileEditorTab } from "@harness/ui-editor";
import { UiTabsService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  watch,
  type ComputedRef,
} from "vue";
import { createScmMenu, isScmMenuTargetCurrent, type ScmMenuContext } from "./menus.ts";

export type { ScmMenuContext } from "./menus.ts";

export interface ScmResource {
  readonly resourceUri: {
    readonly scheme: string;
    readonly path: string;
    readonly fsPath: string;
    toString(): string;
  };
  readonly command?: { readonly command: string; readonly tooltip?: string };
  readonly decorations?: {
    readonly tooltip?: string;
    readonly strikeThrough?: boolean;
    readonly faded?: boolean;
  };
  readonly contextValue?: string;
}

export interface ScmGroup {
  readonly label: string;
  readonly resources: readonly (string | ScmResource)[];
  readonly hideWhenEmpty?: boolean;
}

// Extensible: SCM providers (e.g. built-in git or extension-contributed) register via UiScmService.
export interface ScmProvider {
  readonly handle: number | string;
  readonly label: string;
  readonly rootPath?: string;
  readonly activeRepositoryName?: string;
  selected?: boolean;
  readonly statusBarCommands?: readonly {
    readonly command: string;
    readonly title?: string;
    readonly tooltip?: string;
  }[];
  inputValue: string;
  readonly inputPlaceholder?: string;
  readonly inputEnabled?: boolean;
  readonly inputVisible?: boolean;
  readonly commitTemplate?: string;
  readonly acceptInputCommand?: { readonly command: string };
  readonly groups: ReadonlyMap<string, ScmGroup>;
}

export class UiScmService {
  readonly menu = createScmMenu(this, () => this.workspace.activeRoots.value);
  readonly collapsedGroups = shallowRef<ReadonlySet<string>>(new Set());
  private readonly editor = inject(UiEditorService);
  private readonly tabs = inject(UiTabsService);
  private readonly workspace = inject(UiWorkspaceService);
  private readonly commands = inject(UiCommandsService);
  private readonly notifications = inject(UiNotificationService);
  private readonly sources = shallowReactive(new Map<() => readonly ScmProvider[], number>());
  private disposed = false;

  readonly providers: ComputedRef<readonly ScmProvider[]> = computed(() => {
    const folders = this.workspace.currentWorkspace.value?.folders;
    if (folders && this.workspace.activeRoots.value.some((root) => !folders.includes(root))) {
      return Object.freeze([]);
    }
    const list: ScmProvider[] = [];
    for (const source of this.sources.keys()) {
      list.push(...source());
    }
    return Object.freeze(list);
  });

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
      this.sources.clear();
    });
    watch(() => this.workspace.currentWorkspace.value?.id, () => {
      this.collapsedGroups.value = new Set();
    });
  }

  isMenuTargetCurrent(context: ScmMenuContext): boolean {
    return isScmMenuTargetCurrent(this.providers.value, context);
  }

  submitInput(provider: ScmProvider): void {
    if (provider.inputEnabled !== false && provider.inputValue.trim() && provider.acceptInputCommand) {
      void this.commands.execute(provider.acceptInputCommand.command).catch((error: unknown) => {
        this.notifications.error(error instanceof Error ? error.message : String(error));
      });
    }
  }

  toggleGroup(provider: ScmProvider, groupId: string): void {
    const key = scmGroupKey(provider.handle, groupId);
    const next = new Set(this.collapsedGroups.value);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.collapsedGroups.value = next;
  }

  registerProviderSource(source: () => readonly ScmProvider[]): () => void {
    if (this.disposed) throw new Error("UiScmService is disposed");

    let active = true;
    const release = () => {
      if (!active) return;
      active = false;
      const count = this.sources.get(source);
      if (count === undefined) return;
      if (count === 1) this.sources.delete(source);
      else this.sources.set(source, count - 1);
    };
    if (getCurrentScope()?.active) onScopeDispose(release);
    this.sources.set(source, (this.sources.get(source) ?? 0) + 1);
    return release;
  }

  async openResource(resource: string | ScmResource): Promise<void> {
    try {
      if (typeof resource !== "string" && resource.command) {
        await this.commands.execute(resource.command.command);
        return;
      }
      if (typeof resource !== "string" && resource.resourceUri.scheme !== "file") return;

      const filePath = typeof resource === "string" ? resource : resource.resourceUri.fsPath;
      const roots = this.workspace.activeRoots.value;
      let match: { root: string; relativePath: string } | undefined;
      for (const root of roots) {
        const prefix = `${root.replace(/\/+$/, "")}/`;
        if (!filePath.startsWith(prefix)) continue;
        const relativePath = filePath.slice(prefix.length);
        if (relativePath && (!match || relativePath.length < match.relativePath.length)) {
          match = { root, relativePath };
        }
      }
      if (match) await openFileEditorTab(this.tabs, this.editor, match);
    } catch (error) {
      this.notifications.error(error instanceof Error ? error.message : String(error));
    }
  }
}

export { default as ChangesPanel } from "./ChangesPanel.vue";
