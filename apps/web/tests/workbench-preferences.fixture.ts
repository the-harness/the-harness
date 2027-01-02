import { Scope } from "@harness/di";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { appScope } from "./app-scope.ts";
import { workbenchServices } from "./workbench.fixture.ts";
import { nextTick } from "vue";

let scope: Scope | undefined;
const delayed: StorageEvent[] = [];

function getScope(): Scope {
  if (document.querySelector("#app[data-v-app] .app-shell")) return appScope();
  if (!scope) {
    scope = Scope.createRoot();
    scope.provideAll([UiStorageService, UiTabsService, ...workbenchServices, UiThemeService]);
  }
  return scope;
}

function delayPreferenceChange(event: StorageEvent): void {
  if (!event.isTrusted || !event.key?.startsWith("harness:core:ui-workbench")) return;
  event.stopImmediatePropagation();
  delayed.push(event);
}

export function delayPreferenceChanges(): void {
  window.addEventListener("storage", delayPreferenceChange, true);
}

export function delayedChangeCount(): number {
  return delayed.length;
}

export function releasePreferenceChanges(): void {
  window.removeEventListener("storage", delayPreferenceChange, true);
  for (const event of delayed.splice(0)) {
    window.dispatchEvent(new StorageEvent("storage", event));
  }
}

export function readPreferences() {
  const root = getScope();
  return {
    theme: root.get(UiThemeService).theme.value,
    sidebarLocation: root.get(UiPrimarySidebarService).side.value,
  };
}

export async function setTheme(theme: "dark" | "light"): Promise<void> {
  getScope().get(UiThemeService).preference.value = theme;
  await nextTick();
}

export async function setSidebarLocation(side: "left" | "right"): Promise<void> {
  getScope().get(UiPrimarySidebarService).side.value = side;
  await nextTick();
}
