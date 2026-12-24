<script setup lang="ts">
import { onScopeDispose } from "vue";
import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { WebTransportClient, WebTransportConnection } from "@harness/transport-web/client";
import { StandaloneBrowser, UiBrowserService } from "@harness/browser-proxy/ui";
import { useBrowserUiBridge } from "@harness/browser-proxy/workbench";

const params = new URLSearchParams(window.location.search);
const sessionId = params.get("sessionId") || undefined;
const initialUrl = params.get("url") || undefined;

const standaloneScope = Scope.createRoot({ id: "web-browser-standalone" });
standaloneScope.provideAll([
  WebTransportConnection,
  [TransportClient, WebTransportClient],
  RpcClientService,
  StreamClientService,
  UiBrowserService,
]);
provideScope(standaloneScope);
standaloneScope.setup(() => {
  useBrowserUiBridge();
});
void standaloneScope.ready();

onScopeDispose(() => standaloneScope.dispose());
</script>

<template>
  <StandaloneBrowser :session-id="sessionId" :initial-url="initialUrl" />
</template>
