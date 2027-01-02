import { defineSetup, inject, optionalInject } from "@harness/di";
import type { ExtensionInfo } from "@harness/extensions/types";
import { UiExtensionClient, UiExtensionsService } from "@harness/extensions/ui";
import { MenuAction } from "@harness/ui-menu";
import { UiSettingsService } from "@harness/ui-settings";
import { UiTabsService } from "@harness/ui-tabs";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import {
  getContributedIconThemes,
  useSelectIconTheme,
} from "@harness/vscode-ext-host/workbench";
import { onScopeDispose } from "reactivity";
import { VscodeExtensionSource, VscodeExtensionsRpc } from "../types.ts";
import { requestCatalogRefresh } from "./catalog-refresh.ts";
import { VscodeCatalogDetailsTab } from "./catalog-tab.ts";
import VscodeCatalogDetails from "./VscodeCatalogDetails.vue";
import VscodeExtensionDetailSection from "./VscodeExtensionDetailSection.vue";
import VscodeExtensionsSection from "./VscodeExtensionsSection.vue";
import VscodeExtensionsSettings from "./VscodeExtensionsSettings.vue";

function findDependents(
  allExtensions: readonly ExtensionInfo[],
  targetVscodeId: string,
  onlyEnabled: boolean,
): readonly ExtensionInfo[] {
  const key = targetVscodeId.toLowerCase();
  return allExtensions.filter((candidate) => {
    if (!(candidate.source instanceof VscodeExtensionSource)) return false;
    if (candidate.source.extensionId.toLowerCase() === key) return false;
    if (onlyEnabled && !candidate.enabled) return false;
    const deps = candidate.dependencies ? Object.keys(candidate.dependencies) : [];
    return deps.some((dep) => dep.toLowerCase() === key);
  });
}

function formatDependentSummary(dependents: readonly ExtensionInfo[]): string {
  const names = dependents.map((dep) => dep.name);
  if (names.length <= 2) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2} more`;
}

export const useVscodeExtensionsPanelSection = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  extensions.panelSections.add(VscodeExtensionsSection);
  onScopeDispose(() => {
    extensions.panelSections.delete(VscodeExtensionsSection);
  });
});

export const useVscodeCatalogDetailsTab = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: VscodeCatalogDetailsTab,
    component: VscodeCatalogDetails,
    icon: "i-codicon-extensions",
  });
});

export const useVscodeExtensionDetailSection = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  extensions.detailSections.add(VscodeExtensionDetailSection);
  onScopeDispose(() => {
    extensions.detailSections.delete(VscodeExtensionDetailSection);
  });
});

export const useVscodeExtensionsTitleMenu = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  const settings = inject(UiSettingsService);

  extensions.titleMenu.groups.actions.use((_context, next) => [
    ...next(),
    MenuAction.create({
      id: "refresh-vscode-extensions",
      label: "Refresh Local VS Code Extensions",
      run: () => {
        requestCatalogRefresh();
      },
    }),
    MenuAction.create({
      id: "configure-vscode-directories",
      label: "Configure VS Code Scan Directories…",
      run: () => {
        settings.open("extensions");
      },
    }),
  ]);
});

export const useVscodeExtensionsSettings = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "extensions",
    label: "Extensions",
    scope: "harness",
    component: VscodeExtensionsSettings,
  });
});

export const useVscodeExtensionDependencyGuard = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  const rpc = inject(UiExtensionClient).rpc.use(VscodeExtensionsRpc);
  const extHost = optionalInject(ExtensionHostClientService);
  const selectIconTheme = useSelectIconTheme();

  extensions.menu.groups.manage.use(({ extension }, next) => {
    const items = next();
    if (!(extension.source instanceof VscodeExtensionSource)) return items;
    const targetId = extension.source.extensionId;
    const all = extensions.extensions.value ?? [];
    const iconThemes = extension.enabled ? getContributedIconThemes(extHost, targetId) : [];

    const mapped = items.map((item) => {
      if (!(item instanceof MenuAction)) return item;
      if (item.id === "disable") {
        const dependents = findDependents(all, targetId, true);
        if (!dependents.length) return item;
        const names = dependents.map((dep) => dep.name).join(", ");
        const summary = formatDependentSummary(dependents);
        return MenuAction.create({
          id: item.id,
          label: `${item.label} (required by ${summary})`,
          disabled: true,
          run: () => {
            throw new Error(`Cannot disable "${extension.name}" because ${names} depends on it.`);
          },
        });
      }
      if (item.id === "uninstall") {
        const dependents = findDependents(all, targetId, false);
        if (!dependents.length) return item;
        const names = dependents.map((dep) => dep.name).join(", ");
        const summary = formatDependentSummary(dependents);
        return MenuAction.create({
          id: item.id,
          label: `${item.label} (required by ${summary})`,
          disabled: true,
          run: () => {
            throw new Error(`Cannot uninstall "${extension.name}" because ${names} depends on it.`);
          },
        });
      }
      if (item.id === "enable") {
        return MenuAction.create({
          id: item.id,
          label: item.label,
          disabled: item.disabled,
          run: () => extensions.perform(async () => {
            await rpc.install({ id: targetId });
          }),
        });
      }
      return item;
    });

    if (iconThemes.length > 0) {
      return [
        MenuAction.create({
          id: "set-file-icon-theme",
          label: "Set File Icon Theme",
          run: () => selectIconTheme(targetId),
        }),
        ...mapped,
      ];
    }
    return mapped;
  });
});
