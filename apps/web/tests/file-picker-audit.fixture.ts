import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { FilePickerHost, UiFilePickerService, type FilePickerOpenOptions } from "@harness/ui-file-picker";
import type { FilePickerListing } from "@harness/workspace-fs/file-picker-contract";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";

let pending: ReturnType<typeof Promise.withResolvers<void>> | undefined;
let hold = false;
class AuditPicker extends UiFilePickerService {
  override async list(options: { path?: string; includeFiles?: boolean } = {}): Promise<FilePickerListing> {
    if (hold) {
      hold = false;
      pending = Promise.withResolvers<void>();
      await pending.promise;
    }
    const path = options.path || "/workspace";
    return {
      path, parent: path === "/" ? null : "/", home: "/home/test", separator: "/", truncated: false,
      entries: [
        ...Array.from({ length: 8 }, (_, index) => ({ name: `Folder ${index + 1}`, path: `${path}/Folder ${index + 1}`, type: "directory" as const })),
        ...(options.includeFiles ? [{ name: "result.txt", path: `${path}/result.txt`, type: "file" as const }] : []),
      ],
    };
  }
}
const scope = Scope.createRoot();
scope.provideAll([WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService, [UiFilePickerService, AuditPicker]]);
await scope.ready();
createApp({ setup() { provideScope(scope); return () => h(FilePickerHost); } }).mount("#app");
export function openFiles(initialPath: string, options: FilePickerOpenOptions = {}): void {
  void scope.get(UiFilePickerService).pickOpen({ initialPath, multiple: true, ...options });
}
export function holdNextListing(): void { hold = true; }
export function releaseListing(): void { pending?.resolve(); }
