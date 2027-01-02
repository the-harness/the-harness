import { UiFilePickerService } from "@harness/ui-file-picker";
import { appScope } from "./app-scope.ts";

export function openDirectory(initialPath: string): void {
  void appScope().get(UiFilePickerService).pickOpen({
    mode: "directory",
    initialPath,
    title: "Select folder",
  });
}
