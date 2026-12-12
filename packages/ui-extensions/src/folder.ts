import { FolderExtensionSource } from "@harness/extensions/types";
import type { UiFilePickerService } from "@harness/ui-file-picker";
import type { UiExtensionsService } from "./service.ts";

export async function installExtensionFromFolder(
  extensions: UiExtensionsService,
  files: UiFilePickerService,
): Promise<void> {
  const path = await files.pickFolder({
    title: extensions.host ? `Install Extension from Folder on ${extensions.host}` : "Install Extension from Folder",
    confirmLabel: "Install",
  });
  if (path) await extensions.install(FolderExtensionSource.create({ path }));
}
