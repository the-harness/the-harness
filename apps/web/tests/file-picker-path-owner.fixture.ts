import { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
import type { FilePickerListing } from "@harness/workspace-fs/file-picker-contract";
import { createApp, h, ref } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const p = (path: string) =>
  OsFsPath.create({ harnessId: "local" as HarnessId, path });

let pending: ReturnType<typeof Promise.withResolvers<void>> | undefined;
let hold = false;
let heldRequests = 0;
class PathOwnerPicker extends UiFilePickerService {
  override async list(options: { path?: string; includeFiles?: boolean } = {}): Promise<FilePickerListing> {
    const path = (options.path || "/workspace").replace(/\/$/, "") || "/";
    if (hold) {
      hold = false;
      heldRequests++;
      pending = Promise.withResolvers<void>();
      await pending.promise;
    }
    const name = path.split("/").at(-1) || "root";
    return {
      path: p(path),
      parent: path === "/" ? null : p("/"),
      home: p("/home/test"),
      separator: "/",
      truncated: false,
      entries: [
        { name: "child", path: p(`${path === "/" ? "" : path}/child`), type: "directory" },
        ...(options.includeFiles
          ? [{ name: `${name}-file.txt`, path: p(`${path === "/" ? "" : path}/${name}-file.txt`), type: "file" as const }]
          : []),
      ],
    };
  }
}
const scope = Scope.createRoot();
scope.provideAll([WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService, [UiFilePickerService, PathOwnerPicker]]);
await scope.ready();
const result = ref("Pending");
createApp({
  setup() {
    provideScope(scope);
    return () => h("main", [h(FilePickerHost), h("output", { "aria-label": "Picker result" }, result.value)]);
  },
}).mount("#app");
export function openPicker(mode: "file" | "directory" = "file"): void {
  result.value = "Pending";
  void scope.get(UiFilePickerService).pickOpen({ initialPath: "/workspace", mode, multiple: mode === "directory" })
    .then((paths) => { result.value = paths?.map((item) => item.path).join(", ") ?? "Cancelled"; });
}
export function holdNextListing(): void { hold = true; }
export function heldListingCount(): number { return heldRequests; }
export function releaseListing(): void { pending?.resolve(); }
