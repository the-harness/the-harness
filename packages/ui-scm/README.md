```ts
interface ScmResource {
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

interface ScmGroup {
  readonly label: string;
  readonly resources: readonly (string | ScmResource)[]; // A string is a workspace file path.
  readonly hideWhenEmpty?: boolean;
}

// Extensible: provider sources may supply their own descriptors.
interface ScmProvider {
  readonly handle: number | string;
  readonly label: string;
  readonly rootPath?: string; // Repository directory, used to identify same-name providers
  readonly activeRepositoryName?: string; // Preferred repository display name
  selected?: boolean; // Repository currently focused for operations in the panel
  readonly statusBarCommands?: readonly {
    readonly command: string;
    readonly title?: string;
    readonly tooltip?: string;
  }[]; // Status bar actions for current repository
  inputValue: string;
  readonly inputPlaceholder?: string;
  readonly inputEnabled?: boolean; // Defaults to true. False makes the input read-only.
  readonly inputVisible?: boolean; // Defaults to true. Controls only the commit input.
  readonly commitTemplate?: string; // Fills empty inputs and replaces unchanged templates.
  readonly acceptInputCommand?: { readonly command: string };
  readonly groups: ReadonlyMap<string, ScmGroup>;
}

type ScmMenuContext = { readonly provider: ScmProvider } & (
  | { readonly group?: undefined; readonly resource?: undefined }
  | { readonly group: ScmGroup; readonly groupId: string; readonly resource?: string | ScmResource }
);

class UiScmService {
  readonly menu: Menu<ScmMenuContext, "resource" | "clipboard" | "groups">; // Groups define default items; context carries actual target
  readonly collapsedGroups: Ref<ReadonlySet<string>>;
  isMenuTargetCurrent(context: ScmMenuContext): boolean; // Whether provider, group, and resource are still in current data
  submitInput(provider: ScmProvider): void;
  toggleGroup(provider: ScmProvider, groupId: string): void;
  readonly providers: ComputedRef<readonly ScmProvider[]>;
  registerProviderSource(source: () => readonly ScmProvider[]): () => void; // Active scopes release automatically; the returned callback also supports manual release.
  openResource(resource: string | ScmResource): Promise<void>; // Runs the resource action or opens the workspace file.
}

export { default as ChangesPanel } from "./ChangesPanel.vue";

// @harness/ui-scm/workbench
const useScmStatusBar: () => void; // Sync status bar action items for active SCM repository
const useScmChangesPanel: () => void; // Register Changes right panel
```
