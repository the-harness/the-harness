import type { Scope } from "@harness/di";
import type { HookSlot } from "@harness/hooks";
import type { ViewTitleAction } from "@harness/ui-components-view";
import { ExtensibleVariants, variant, type VariantConstructor } from "@harness/variants";
import type { Component } from "vue";

export const PRIMARY_PANEL_ID = "primary";

export interface PrimaryViewTarget {
  readonly kind: string;
  readonly id?: string;
}

export interface PrimaryViewMatch {
  readonly title: string;
  readonly icon: string;
  readonly component: Component;
  readonly props?: Record<string, unknown>;
  readonly titleActions?: readonly ViewTitleAction[];
}

export type TabDirection = "left" | "right" | "up" | "down";

export abstract class TabDescriptor extends ExtensibleVariants<{
  pinned?: boolean;
  // Derived by subclasses, so create() must not receive them.
  key?: never;
  defaultTitle?: never;
}> {
  abstract get key(): string;
  abstract get defaultTitle(): string;
  validate?(): void;

  pinned = false;
}

@variant("core:ui-tabs:degraded")
export class DegradedTabDescriptor extends TabDescriptor {
  declare readonly degradedTabId: string;
  declare readonly reason: string;
  declare readonly originalTitle?: string;

  get key(): string {
    return `degraded:${this.degradedTabId}`;
  }

  get defaultTitle(): string {
    return this.originalTitle || "Unavailable Tab";
  }
}

export interface TabRenderer<T extends TabDescriptor = TabDescriptor> {
  descriptor: VariantConstructor<T>;
  component: Component;
  icon?: string | ((descriptor: T) => string);
  titleActions?: readonly ViewTitleAction[];
}

export interface TabInstance<T extends TabDescriptor = TabDescriptor> {
  readonly tabId: string;
  readonly descriptor: T;
  readonly scope: Scope;
  title: string;
  dirty: boolean;
  resource?: { readonly uri: string; readonly owner?: string };
  pinned: boolean;
}

export interface TabGroupSnapshot {
  readonly id: string;
  readonly tabIds: readonly string[];
  readonly pinnedTabIds: readonly string[];
  readonly activeTabId: string | undefined;
  readonly isActive: boolean;
  readonly hasForeignPanels: boolean;
}

export interface OpenTabOptions {
  groupId?: string;
  split?: {
    direction: TabDirection;
    referenceGroupId?: string;
    belowWhenNarrowerThan?: number;
  };
  preserveFocus?: boolean;
  pinned?: boolean;
  reuseExisting?: boolean;
  keepMounted?: boolean;
}

export interface TabPosition {
  groupId: string;
  index: number;
}

export class TabContext<T extends TabDescriptor = TabDescriptor> {
  readonly tab: TabInstance<T>;

  constructor(tab: TabInstance<T>) {
    this.tab = tab;
  }

  get descriptor(): T {
    return this.tab.descriptor;
  }
}

/** Extensible interface: contribute editor tab title bar actions and primary view resolution. */
export interface TabsHooks {
  readonly titleActions: HookSlot<TabDescriptor | undefined, readonly ViewTitleAction[]>;
  readonly primaryView: HookSlot<PrimaryViewTarget | undefined, PrimaryViewMatch | undefined>;
}
