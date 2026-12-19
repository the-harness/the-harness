import { scmGroupKey } from "./group-key.ts";
import { inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiEditorService, openFileEditorTab } from "@harness/ui-editor";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceService, workspaceFolders } from "@harness/ui-workspace";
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
import { isFileLikeScheme, resolveRawPathOrUri, resolveUriLikePath } from "./resource-path.ts";

export type { ScmMenuContext } from "./menus.ts";

export interface ScmCommand {
  readonly command: string;
  readonly title?: string;
  readonly tooltip?: string;
}

export interface ScmActionButton {
  readonly command: ScmCommand;
  readonly secondaryCommands?: readonly (readonly ScmCommand[])[];
  readonly enabled?: boolean;
  readonly description?: string;
}

export interface ScmInlineAction {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly disabled?: boolean;
  readonly run: () => Promise<void> | void;
}

export interface ScmResource {
  readonly resourceUri: {
    readonly scheme: string;
    readonly authority?: string;
    readonly path: string;
    readonly query?: string;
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
  readonly acceptInputCommand?: ScmCommand;
  readonly actionButton?: ScmActionButton;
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
  private readonly inlineActionProviders = shallowReactive(
    new Map<(context: ScmMenuContext) => readonly ScmInlineAction[], number>(),
  );
  private disposed = false;

  readonly providers: ComputedRef<readonly ScmProvider[]> = computed(() => {
    const current = this.workspace.currentWorkspace.value;
    const folders = current ? workspaceFolders(current) : undefined;
    if (
      folders &&
      this.workspace.activeRoots.value.some((root) => !folders.some((f) => f.equals(root)))
    ) {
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
      this.inlineActionProviders.clear();
    });
    watch(() => this.workspace.currentWorkspace.value?.id, () => {
      this.collapsedGroups.value = new Set();
    });
  }

  isMenuTargetCurrent(context: ScmMenuContext): boolean {
    return isScmMenuTargetCurrent(this.providers.value, context);
  }

  async runCommand(command: string): Promise<void> {
    try {
      await this.commands.execute(command);
    } catch (error) {
      this.notifications.error(error instanceof Error ? error.message : String(error));
    }
  }

  submitInput(provider: ScmProvider): void {
    if (provider.inputEnabled !== false && provider.inputValue.trim() && provider.acceptInputCommand) {
      void this.runCommand(provider.acceptInputCommand.command);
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

  registerInlineActionsProvider(
    provider: (context: ScmMenuContext) => readonly ScmInlineAction[],
  ): () => void {
    if (this.disposed) throw new Error("UiScmService is disposed");

    let active = true;
    const release = () => {
      if (!active) return;
      active = false;
      const count = this.inlineActionProviders.get(provider);
      if (count === undefined) return;
      if (count === 1) this.inlineActionProviders.delete(provider);
      else this.inlineActionProviders.set(provider, count - 1);
    };
    if (getCurrentScope()?.active) onScopeDispose(release);
    this.inlineActionProviders.set(provider, (this.inlineActionProviders.get(provider) ?? 0) + 1);
    return release;
  }

  getInlineActions(context: ScmMenuContext): readonly ScmInlineAction[] {
    const actions: ScmInlineAction[] = [];
    for (const provider of this.inlineActionProviders.keys()) {
      actions.push(...provider(context));
    }
    return actions;
  }

  async openResource(resource: string | ScmResource): Promise<void> {
    try {
      if (typeof resource !== "string" && resource.command) {
        await this.commands.execute(resource.command.command);
        return;
      }
      if (typeof resource !== "string" && !isFileLikeScheme(resource.resourceUri.scheme)) return;

      const roots = this.workspace.activeRoots.value;
      const resolved =
        typeof resource === "string"
          ? resolveRawPathOrUri(resource, roots)
          : resolveUriLikePath(resource.resourceUri, roots);
      if (resolved) {
        await openFileEditorTab(this.tabs, this.editor, {
          path: resolved.path,
        });
      }
    } catch (error) {
      this.notifications.error(error instanceof Error ? error.message : String(error));
    }
  }
}

export { default as ChangesPanel } from "./ChangesPanel.vue";
