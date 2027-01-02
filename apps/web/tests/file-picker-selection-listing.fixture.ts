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
scope.provideAll([
  WebTransportConnection,
  [TransportClient, WebTransportClient],
  RpcClientService,
  UiFilePickerService,
]);

const selectedResult = ref("");
createApp({
  setup() {
    provideScope(scope);
    return () => h("main", [h(FilePickerHost), h("output", { "aria-label": "Selected files" }, selectedResult.value)]);
  },
}).mount("#app");

let selection: Promise<readonly string[] | undefined>;

export function openFiles(initialPath: string): void {
  selectedResult.value = "";
  selection = scope
    .get(UiFilePickerService)
    .pickOpen({ initialPath, multiple: true })
    .then((paths) => paths?.map((item) => item.path));
  void selection.then((paths) => { selectedResult.value = paths?.join("\n") ?? "Cancelled"; });
}

export function selectedFiles(): Promise<readonly string[] | undefined> {
  return selection;
}
