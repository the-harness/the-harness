import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { UiTerminalService } from "@harness/terminal/ui";

export function createTerminalScope() {
  const scope = Scope.createRoot();
  scope.provideAll([
    WebTransportConnection,
  [TransportClient,
  WebTransportClient],
  RpcClientService,
  StreamClientService,
  UiTerminalService,
  ]);
  return scope;
}
