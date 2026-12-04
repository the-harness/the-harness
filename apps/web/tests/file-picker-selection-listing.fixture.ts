import { createRootScope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { Transport, WebTransport, WebTransportConnection } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const scope = createRootScope();
scope.provideAll([
  WebTransportConnection,
  [Transport, WebTransport],
  RpcClientService,
  UiFilePickerService,
]);

createApp({
  setup() {
    provideScope(scope);
    return () => h(FilePickerHost);
  },
}).mount("#app");

let selection: Promise<readonly string[] | undefined>;

export function openFiles(initialPath: string): void {
  selection = scope.get(UiFilePickerService).pickOpen({ initialPath, multiple: true });
}

export function selectedFiles(): Promise<readonly string[] | undefined> {
  return selection;
}
