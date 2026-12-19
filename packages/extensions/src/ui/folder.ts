import type { UiFilePickerService } from "@harness/ui-file-picker";
import { FolderExtensionSource } from "../types.ts";
import type { UiExtensionsService } from "./service.ts";

export async function installExtensionFromFolder(
  extensions: UiExtensionsService,
  files: UiFilePickerService,
): Promise<void> {
  const picked = await files.pickFolder({
    title: extensions.host ? `Install Extension from Folder on ${extensions.host}` : "Install Extension from Folder",
    confirmLabel: "Install",
  });
  if (picked) await extensions.install(FolderExtensionSource.create({ path: picked.path }));
}
