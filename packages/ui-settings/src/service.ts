import type { Scope } from "@harness/di";
import { HookSlot, type HookAnchor, type HookPosition } from "@harness/hooks";
import { defineUiSlot } from "@harness/ui-workbench";
import {
  computed,
  getCurrentScope,
  onScopeDispose,
  ref,
  shallowRef,
  type Component,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from "vue";
import AppearanceSettingsSection from "./panels/AppearanceSettingsSection.vue";
import LayoutSettingsSection from "./panels/LayoutSettingsSection.vue";

export type { HookAnchor, HookPosition };

export type SettingsCategory = "all" | (string & {});
export type SettingsScope = "global" | "harness";

export interface SettingsTargetHarness {
  readonly harnessId: string;
  readonly name: string;
  readonly location?: string;
  readonly connected?: boolean;
}

export interface SettingsHarnessHost {
  readonly harnesses: ComputedRef<readonly SettingsTargetHarness[]>;
  readonly defaultHarnessId: ComputedRef<string | undefined>;
  scope(harnessId: string): Scope;
}

export interface SettingsSectionDefinition {
  readonly id: string;
  readonly label?: string;
  readonly component: Component;
  readonly display?: "inline" | "full" | "exclusive";
  readonly search?: "rows" | "section" | false;
  readonly scope?: SettingsScope;
}

export interface ResolvedSettingsSection {
  readonly id: string;
  readonly label: string;
  readonly contributions: readonly SettingsSectionDefinition[];
  readonly display: "inline" | "full" | "exclusive";
  readonly search: "rows" | "section" | false;
  readonly hasHarnessSettings: boolean;
}

export interface BuiltinSettingsAnchors {
  readonly appearance: HookAnchor;
  readonly layout: HookAnchor;
}

export const AppearanceSettingsSlot = defineUiSlot();

export class UiSettingsService {
  readonly request: ShallowRef<
    { readonly category?: SettingsCategory; readonly harnessId?: string; readonly seq: number } | undefined
  > = shallowRef();
  readonly targetHarnessId: Ref<string | undefined> = ref();
  readonly harnessHost: ShallowRef<SettingsHarnessHost | undefined> = shallowRef();
  readonly anchors: BuiltinSettingsAnchors;
  private readonly sectionHook = new HookSlot<void, readonly SettingsSectionDefinition[]>();
  readonly sections: ComputedRef<readonly ResolvedSettingsSection[]> = computed(() =>
    resolveSections(this.sectionHook.run(undefined, () => [])),
  );

  constructor() {
    this.anchors = {
      appearance: this.use({
        id: "appearance",
        label: "Appearance",
        component: AppearanceSettingsSection,
      }),
      layout: this.use({
        id: "layout",
        label: "Layout",
        component: LayoutSettingsSection,
      }),
    };
  }

  open(category?: SettingsCategory, harnessId?: string): void {
    if (harnessId !== undefined) {
      this.targetHarnessId.value = harnessId;
    }
    this.request.value = { category, harnessId, seq: (this.request.value?.seq ?? 0) + 1 };
  }

  useHarnessHost(host: SettingsHarnessHost): void {
    this.harnessHost.value = host;
    if (getCurrentScope()?.active) {
      onScopeDispose(() => {
        if (this.harnessHost.value === host) {
          this.harnessHost.value = undefined;
        }
      });
    }
  }

  use(section: SettingsSectionDefinition, position?: HookPosition): HookAnchor {
    return this.sectionHook.use((_, next) => [section, ...next()], position);
  }
}

function resolveSections(
  definitions: readonly SettingsSectionDefinition[],
): readonly ResolvedSettingsSection[] {
  const grouped = new Map<
    string,
    {
      label?: string;
      display?: "inline" | "full" | "exclusive";
      search?: "rows" | "section" | false;
      contributions: SettingsSectionDefinition[];
    }
  >();
  for (const section of definitions) {
    let entry = grouped.get(section.id);
    if (!entry) {
      entry = { contributions: [] };
      grouped.set(section.id, entry);
    }
    if (section.label !== undefined) entry.label ??= section.label;
    if (section.display !== undefined) entry.display ??= section.display;
    if (section.search !== undefined) entry.search ??= section.search;
    entry.contributions.push(section);
  }
  return [...grouped.entries()].map(([id, entry]) => ({
    id,
    label: entry.label ?? id,
    contributions: entry.contributions,
    display: entry.display ?? "inline",
    search: entry.search ?? "rows",
    hasHarnessSettings: entry.contributions.some((item) => item.scope === "harness"),
  }));
}
