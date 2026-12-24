import { shallowRef, type ShallowRef } from "vue";

export interface ContributedColorTheme {
  readonly id: string;
  readonly uiTheme: "vs" | "vs-dark" | "hc-black" | "hc-light";
}

type ContributionConsumer = {
  readonly breakpointLanguages: ReadonlySet<string>;
  readonly colorTheme: ContributedColorTheme | undefined;
  readonly availableThemes: readonly {
    id: string;
    label: string;
    uiTheme: string;
    extensionId: string;
  }[];
  readonly availableIconThemes: readonly { id: string; label: string; extensionId: string }[];
  readonly hidesExplorerArrows?: boolean;
  getLanguageId(path: string, firstLine?: string): string | undefined;
  readonly themeName: string | undefined;
  getFileIconClass(
    path: string,
    options?: {
      folder?: boolean;
      expanded?: boolean;
      root?: boolean;
      isDir?: boolean;
      isExpanded?: boolean;
    },
  ): string | undefined;
};
// The active contributions and their update queue outlive a hot update of this module.
const shared: {
  active: ShallowRef<ContributionConsumer | undefined>;
  update: Promise<void>;
} = import.meta.hot?.data["harness:contribution-state"] ?? {
  active: shallowRef<ContributionConsumer | undefined>(),
  update: Promise.resolve(),
};
if (import.meta.hot) import.meta.hot.data["harness:contribution-state"] = shared;
export const activeContributions = shared.active;
export function queueContributionUpdate(update: () => Promise<void>): Promise<void> {
  const pending = shared.update.then(update, update);
  shared.update = pending;
  return pending;
}
export function getContributedLanguageId(path: string, firstLine = ""): string | undefined {
  return activeContributions.value?.getLanguageId(path, firstLine);
}
export function getContributedThemeName(): string | undefined {
  return activeContributions.value?.themeName;
}
export function getContributedFileIconClass(
  path: string,
  options?: {
    folder?: boolean;
    expanded?: boolean;
    root?: boolean;
    isDir?: boolean;
    isExpanded?: boolean;
  },
): string | undefined {
  return activeContributions.value?.getFileIconClass(path, options);
}
