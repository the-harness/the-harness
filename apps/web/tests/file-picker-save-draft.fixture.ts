import { appScope } from "./app-scope.ts";
import { UiFilePickerService } from "@harness/ui-file-picker";

let result: Promise<string | undefined>;

export function openSavePicker(initialPath: string): void {
  const scope = appScope();
  result = scope
    .get(UiFilePickerService)
    .pickSavePath({ initialPath })
    .then((picked) => picked?.path);
}

export function savePickerResult(): Promise<string | undefined> {
  return result;
}
