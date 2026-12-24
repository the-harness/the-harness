import type { Scope } from "@harness/di";
import type { HookSlot } from "@harness/hooks";
import type { ViewTitleAction } from "@harness/ui-components-view";
import { ExtensibleVariants, variant, type VariantConstructor } from "@harness/variants";
import type { Component, MaybeRefOrGetter } from "vue";
import { z } from "zod";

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

export abstract class TabDescriptor extends ExtensibleVariants.withFields({
  pinned: z.boolean().default(false),
}) {
  abstract get key(): string;
  abstract get defaultTitle(): string;
  validate?(): void;
}

@variant("core:ui-tabs:degraded")
export class DegradedTabDescriptor extends TabDescriptor.withFields({
  degradedTabId: z.string(),
  reason: z.string(),
  originalTitle: z.string().optional(),
}) {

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
  readonly visible: boolean;
}

export interface TabGroupSnapshot {
  readonly id: string;
  readonly tabIds: readonly string[];
  readonly pinnedTabIds: readonly string[];
  readonly activeTabId: string | undefined;
  readonly isActive: boolean;
  readonly hasForeignPanels: boolean;
  readonly isPrimaryActive: boolean;
}

export interface OpenTabOptions {
  groupId?: MaybeRefOrGetter<string | undefined>;
  split?: {
    direction: TabDirection;
    referenceGroupId?: string;
    belowWhenNarrowerThan?: number;
  };
  preserveFocus?: boolean;
  pinned?: boolean;
  reuseExisting?: boolean;
  keepMounted?: boolean;
  when?: MaybeRefOrGetter<boolean>; // Reactive visibility predicate; false hides the panel without disposing the tab.
}

export interface TabPosition {
  groupId: string;
  index: number;
}

export class TabContext<T extends TabDescriptor = TabDescriptor> {

  constructor(readonly tab: TabInstance<T>) {
  }

  get descriptor(): T {
    return this.tab.descriptor;
  }
}

/** Extensible interface: contribute editor tab title bar actions, primary view resolution, and tab visibility. */
export interface TabsHooks {
  readonly titleActions: HookSlot<TabDescriptor | undefined, readonly ViewTitleAction[]>;
  readonly primaryView: HookSlot<PrimaryViewTarget | undefined, PrimaryViewMatch | undefined>;
  readonly when: HookSlot<TabDescriptor, MaybeRefOrGetter<boolean> | undefined>;
}
