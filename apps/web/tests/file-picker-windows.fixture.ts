import { Scope, type ServiceEntries } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import { provideScope } from "@harness/ui-di";
import { FilePickerHost, UiFilePickerService } from "@harness/ui-file-picker";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const HARNESS = "win-picker" as HarnessId;
const p = (path: string) => OsFsPath.create({ harnessId: HARNESS, path });
const requests: string[] = [];
class Rpc extends RpcClientService {
  constructor() {
    return {
      use() {
        return {
          async list(options: { path?: string }) {
            const path = options.path || "C:\\Projects\\Current";
            requests.push(path);
            const root =
              /^[A-Za-z]:\\/.exec(path)?.[0] ??
              /^\\\\[^\\]+\\[^\\]+/.exec(path)?.[0] ??
              "C:\\";
            return {
              path: p(path),
              separator: "\\",
              home: p("C:\\Users\\test"),
              parent: path === root ? null : p(root),
              truncated: false,
              entries: [],
            };
          },
        };
      },
    } as Rpc;
  }
}
const scope = Scope.createRoot();
scope.provideAll([[RpcClientService, Rpc], UiFilePickerService] as ServiceEntries);
await scope.ready();
createApp({
  setup() {
    provideScope(scope);
    return () => h(FilePickerHost);
  },
}).mount("#app");
export function open(path: string) {
  void scope.get(UiFilePickerService).pickFolder({ initialPath: path });
}
export function paths() {
  return requests;
}
