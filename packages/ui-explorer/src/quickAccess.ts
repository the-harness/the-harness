/* UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: QuickPick. Adaptation: workspace file quick open provider. */
// @unocss-include
import { defineSetup, inject, optionalInject } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { openFileEditorTab, UiEditorService } from "@harness/ui-editor";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiQuickAccessService, type QuickAccessItem } from "@harness/ui-quick-access";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { computed, nextTick, ref, shallowRef, watch } from "vue";

export const useWorkspaceQuickAccess = defineSetup(() => {
  const quickAccess = optionalInject(UiQuickAccessService);
  if (!quickAccess) return;
  const workspace = inject(UiWorkspaceManagerService);
  const files = inject(UiEditorService);
  const tabs = inject(UiTabsService);
  const fileIcons = optionalInject(UiFileIconsService);

  function fileItem(root: OsFsPath, path: OsFsPath, relativePath: string): QuickAccessItem {
    const name = relativePath.split("/").at(-1) || path.basename;
    const directory = relativePath.slice(0, Math.max(0, relativePath.length - name.length - 1));
    return {
      id: `file:${path.key}`,
      title: name,
      description: [
        workspace.activeRoots.value.length > 1 ? root.basename : "",
        directory,
      ]
        .filter(Boolean)
        .join(" / "),
      searchText: relativePath,
      icon: fileIcons?.getIconClass(path.path) || "i-codicon-file",
      run: async () => {
        await openFileEditorTab(tabs, files, { path, preview: true });
        await nextTick();
        const tabId = tabs.groups.value.find((group) => group.isActive)?.activeTabId;
        if (tabId) files.getEditorView(tabId)?.focus();
      },
    };
  }

  quickAccess.useProvider({
    id: "files",
    prefix: "",
    label: "Search files",
    placeholder: "Search files by name (type ? for help).",
    helpDescription: "Go to File",
    provide(context) {
      const foundFiles = shallowRef<QuickAccessItem[]>([]);
      const loading = ref(false);
      const error = ref("");
      const truncated = ref(false);

      watch(
        [context.active, context.search, workspace.activeRoots],
        ([active, value], _, onCleanup) => {
          if (!active) {
            loading.value = false;
            error.value = "";
            return;
          }
          const controller = new AbortController();
          const sortedRoots = [...workspace.activeRoots.value].sort(
            (a, b) => b.path.length - a.path.length,
          );
          foundFiles.value = [...files.documents.values()]
            .reverse()
            .flatMap((doc) => {
              if (!(doc.path instanceof OsFsPath)) return [];
              const osPath = doc.path;
              const root = sortedRoots.find((candidate) => osPath.isWithin(candidate));
              if (!root) return [];
              const relativePath = osPath.relativeTo(root);
              if (!relativePath) return [];
              return [fileItem(root, osPath, relativePath)];
            });
          error.value = "";
          truncated.value = false;
          loading.value = false;
          if (!value && foundFiles.value.length) return;
          loading.value = true;
          const timer = setTimeout(async () => {
            try {
              const results = await Promise.allSettled(
                workspace.activeRoots.value.map(async (root) => ({
                  root,
                  ...(await workspace.getRoot(root).searchFiles(value, controller.signal)),
                })),
              );
              if (controller.signal.aborted) return;
              const entries = new Map(foundFiles.value.map((item) => [item.id, item]));
              for (const result of results) {
                if (result.status === "rejected") {
                  error.value = "Could not search one or more workspace folders.";
                  continue;
                }
                if (result.value.truncated) truncated.value = true;
                for (const found of result.value.items) {
                  const item = fileItem(result.value.root, found.path, found.relativePath);
                  if (!entries.has(item.id)) entries.set(item.id, item);
                }
              }
              foundFiles.value = [...entries.values()];
            } catch (cause) {
              if (!controller.signal.aborted) {
                error.value = cause instanceof Error ? cause.message : "Could not search files.";
              }
            } finally {
              if (!controller.signal.aborted) loading.value = false;
            }
          }, 100);
          onCleanup(() => {
            clearTimeout(timer);
            controller.abort();
          });
        },
        { immediate: true },
      );

      return {
        items: foundFiles,
        loading,
        emptyText: computed(() => {
          if (error.value) return error.value;
          return workspace.activeRoots.value.length
            ? "No matching files."
            : "Open a workspace to search files.";
        }),
        hint: computed(
          () =>
            error.value ||
            (truncated.value ? "More files match. Keep typing to narrow the results." : undefined),
        ),
      };
    },
  });
});
