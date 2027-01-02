// @unocss-include
import { defineSetup, inject, optionalInject } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import type { HarnessId } from "@harness/harness-identity/types";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiTabsService } from "@harness/ui-tabs";
import { watch } from "reactivity";
import { defineAsyncComponent } from "vue";
import { UiEditorService } from "./service.ts";
import { DiffEditorTabDescriptor, FileEditorTabDescriptor } from "./tabs/FileEditorTab.ts";

export const FileEditorView = defineAsyncComponent(() => import("./components/FileEditorView.vue"));
export const DiffEditorView = defineAsyncComponent(() => import("./components/DiffEditorView.vue"));

export const useEditorGatewaySync = defineSetup(() => {
  const editor = inject(UiEditorService);
  const gateway = inject(UiGatewayService);
  const connectedHarnesses = new Set<string>();
  watch(
    () => gateway.harnesses.value.map((item) => [item.harnessId, item.status] as const),
    (entries) => {
      for (const [harnessId, status] of entries) {
        if (status === "connected") {
          if (!connectedHarnesses.has(harnessId)) {
            connectedHarnesses.add(harnessId);
            void editor.refreshOfflineDocuments(harnessId as HarnessId);
          }
        } else {
          connectedHarnesses.delete(harnessId);
        }
      }
    },
    { immediate: true },
  );
});

export const useEditorTabRenderers = defineSetup(() => {
  const tabs = inject(UiTabsService);
  const files = inject(UiEditorService);
  const fileIcons = optionalInject(UiFileIconsService);

  tabs.useRenderer({
    descriptor: FileEditorTabDescriptor,
    component: FileEditorView,
    icon: (descriptor) => {
      const doc =
        descriptor.path !== undefined
          ? files.getDocument(descriptor.path)
          : files.getDocumentById(descriptor.documentId);
      const path = doc?.displayPath ?? descriptor.path?.display ?? descriptor.defaultTitle;
      return (path && fileIcons?.getIconClass(path)) || "i-codicon-file-code";
    },
  });
  tabs.useRenderer({
    descriptor: DiffEditorTabDescriptor,
    component: DiffEditorView,
    icon: (descriptor) => {
      const modifiedDoc =
        descriptor.path !== undefined
          ? files.getDocument(descriptor.path)
          : files.getDocumentById(descriptor.documentId);
      const originalDoc =
        descriptor.originalPath !== undefined
          ? files.getDocument(descriptor.originalPath)
          : files.getDocumentById(descriptor.originalDocumentId);
      const path =
        modifiedDoc?.displayPath ??
        originalDoc?.displayPath ??
        descriptor.path?.display ??
        descriptor.originalPath?.display;
      return (path && fileIcons?.getIconClass(path)) || "i-codicon-diff";
    },
  });
});
