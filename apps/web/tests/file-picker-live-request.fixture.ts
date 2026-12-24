import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { provideScope } from "@harness/ui-di";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
import { createApp, h, ref } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provideAll([WebTransportConnection, [TransportClient, WebTransportClient], RpcClientService, UiFilePickerService]);
await scope.ready();
const picker = scope.get(UiFilePickerService);
const openResult = ref("Pending");
const saveResult = ref("Pending");
let directory = "";
let controller: AbortController | undefined;
createApp({ setup() {
  provideScope(scope);
  return () => h("main", [
    h("button", { onClick: () => open() }, "Open picker"),
    h("output", { "aria-label": "Open result" }, openResult.value),
    h("output", { "aria-label": "Save result" }, saveResult.value),
    h(FilePickerHost),
  ]);
} }).mount("#app");

export function configure(path: string) { directory = path; }
export function open() {
  controller = new AbortController();
  openResult.value = "Pending";
  void picker.pickOpen({ initialPath: directory }, controller.signal).then(result => {
    openResult.value = result?.map((item) => item.path).join(", ") ?? "Canceled";
  });
}
export function replaceWithSave() {
  void picker.pickSavePath({ initialPath: directory, initialName: "report.txt" }).then(result => {
    saveResult.value = result?.path ?? "Canceled";
  });
}
export function cancelCaller() { controller?.abort(); }
