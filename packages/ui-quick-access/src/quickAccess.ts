import type { MenuShortcut } from "@harness/ui-menu";
import type { ComputedRef, MaybeRefOrGetter } from "vue";

export interface QuickAccessItem {
  id: string;
  title: string;
  icon: string;
  shortcut?: MenuShortcut;
  active?: MaybeRefOrGetter<boolean>;
  run: () => void;
  description?: string;
  searchText?: string;
  prefix?: string;
  preview?: () => void;
}

export interface QuickAccessContext {
  readonly open: ComputedRef<boolean>;
  readonly active: ComputedRef<boolean>;
  readonly query: ComputedRef<string>;
  readonly search: ComputedRef<string>;
}

export interface QuickAccessProviderResult {
  readonly items: MaybeRefOrGetter<readonly QuickAccessItem[]>;
  readonly loading?: MaybeRefOrGetter<boolean>;
  readonly hint?: MaybeRefOrGetter<string | undefined>;
  readonly emptyText?: MaybeRefOrGetter<string>;
  readonly onAccept?: () => void;
  readonly onCancel?: () => void;
}

/** Extensible: register a prefix-scoped Quick Access provider. */
export interface QuickAccessProvider {
  readonly id: string;
  readonly prefix: string;
  readonly label: string;
  readonly placeholder: string;
  readonly helpDescription: string;
  readonly emptyText?: string;
  readonly filter?: boolean;
  readonly provide: (context: QuickAccessContext) => QuickAccessProviderResult;
}
