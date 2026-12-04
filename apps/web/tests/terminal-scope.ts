import { createRootScope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { Transport, WebTransport, WebTransportConnection } from "@harness/transport";
import { UiTerminalService } from "@harness/terminal/ui";

export function createTerminalScope() {
  const scope = createRootScope();
  scope.provideAll([
    WebTransportConnection,
    [Transport, WebTransport],
    RpcClientService,
    StreamClientService,
    UiTerminalService,
  ]);
  return scope;
}
