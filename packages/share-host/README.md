```ts
// @harness/share-host/contract
const ShareHostStateSyncContract: StateSyncContract<{
  lanOrigin: StateSyncValueEndpoint<ZodOptional<ZodString>>;
}>;

// @harness/share-host/setups
function useShareHostStateSyncHandlers(httpServer: Server): void; // Syncs detected LAN origin when server is LAN-reachable

// @harness/share-host/ui
const HostShareView: Component<{ readonly share: ShareRecord; readonly secret: string }>; // Renders the local/LAN share URL and copy control

// @harness/share-host/workbench
function useShareHostWorkbench(): void; // Registers the "host" (Local / LAN) ShareTransport into UiShareService
```
