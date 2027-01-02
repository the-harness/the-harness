import { defineUiSlot } from "@harness/ui-di";
import type { MenuShortcut, ResolvedMenuGroup } from "@harness/ui-menu";
import type { Component, InjectionKey, MaybeRefOrGetter, Ref } from "vue";

export type ActivityBarLocation = "side" | "top" | "bottom";

export type ViewTitleAction =
  | {
      id: string;
      title: string;
      icon: string;
      shortcut?: MenuShortcut;
      active?: MaybeRefOrGetter<boolean>;
      run: () => void;
      buttonRef?: (button: HTMLButtonElement | null) => void;
    }
  | {
      id: string;
      title: string;
      icon: string;
      menu: MaybeRefOrGetter<readonly ResolvedMenuGroup[]>;
    };

export type ActivityBarContribution =
  | {
      id: string;
      title: string;
      icon: string;
    }
  | ViewTitleAction;

export interface ViewSection {
  readonly id: string;
  readonly panelId: string;
  readonly title: string;
  readonly component: Component;
  readonly titleActions?: readonly ViewTitleAction[];
}

export interface ViewPanel {
  readonly id: string;
  readonly title: MaybeRefOrGetter<string>;
  readonly icon: MaybeRefOrGetter<string>;
  readonly component?: Component;
  readonly titleActions?: MaybeRefOrGetter<readonly ViewTitleAction[]>;
  readonly when?: MaybeRefOrGetter<boolean>;
}

export interface ResolvedViewPanel extends ViewPanel {
  readonly title: string;
  readonly icon: string;
  readonly titleActions?: readonly ViewTitleAction[];
}

export interface ViewPartItem {
  readonly id: string;
  readonly title: string;
  readonly component?: Component;
  readonly titleActions?: readonly ViewTitleAction[];
  readonly sections?: readonly ViewSection[];
}

export const ViewVisibility: InjectionKey<Readonly<Ref<boolean>>> = Symbol("ViewVisibility");

export const ViewProgressSlot = defineUiSlot<{ readonly viewId: string }>();
