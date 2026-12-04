export interface QuickAccessShortcut {
  readonly formatted: { readonly value: string };
}

export interface QuickAccessItem {
  id: string;
  title: string;
  icon: string;
  shortcut?: QuickAccessShortcut;
  run: () => void;
  description?: string;
  searchText?: string;
  prefix?: string;
  preview?: () => void;
}
