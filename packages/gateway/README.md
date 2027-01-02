```ts
// @harness/gateway
export interface GatewayPeer {
  readonly surfaceId: string;
  readonly authority: MaybeRefOrGetter<AccessAuthority | null>; // Stamped as transportAuthorityField (after enterScope(HarnessAccessResource)); null revokes active streams and connections
}

export type GatewayTarget =
  | HarnessRegistry
  | ((harnessId?: string, peer?: GatewayPeer) => Promise<ServerTransport | TransportClient>);

export interface GatewayRouterOptions {
  readonly gatewayTransport?: RootServerTransport; // Gateway-root ServerTransport handling routes when harnessId is undefined
  readonly policy?: AccessPolicyService; // Used for catalog redaction (location/error kept only with AllAccessCapabilities)
  readonly authorizeRequest?: (peer: GatewayPeer, route: string) => boolean;
  readonly authorizeStream?: (peer: GatewayPeer, route: string) => boolean;
}

export interface GatewayRouter {
  readonly gatewayTransport: RootServerTransport;
  call(peer: GatewayPeer, harnessId: string | undefined, route: string, options?: TransportCallOptions): Promise<TransportPayload | void>;
  stream(peer: GatewayPeer, harnessId: string | undefined, route: string, options?: TransportCallOptions): AsyncIterable<string | Uint8Array>;
  clientForPeer(peer: GatewayPeer, harnessId?: string): TransportClient; // In-process/IPC TransportClient bound to peer
  dispose(): void;
}

export function createGatewayRouter(target: GatewayTarget, options?: GatewayRouterOptions): GatewayRouter; // Catalog, connectHarness and harness routing require hasActiveGrant(authority.enterScope(HarnessAccessResource(id)))

export type HarnessConnectionStatus = "idle" | "connecting" | "connected" | "error";

export interface HarnessMetadata {
  readonly harnessId: string;
  readonly name: string;
  readonly kind: string;
  readonly location?: string;
  readonly status?: HarnessConnectionStatus;
  readonly error?: string;
}

// Extensible interface: registration supplied by a Harness runtime adapter
export interface HarnessRegistration {
  readonly meta: HarnessMetadata;
  resolveRuntime(peer?: GatewayPeer): Promise<ServerTransport | TransportClient>;
  onDisconnect?(listener: (error?: string) => void): () => void; // Notifies registry when an active runtime disconnects
  dispose?(): Promise<void> | void;
}

export interface HarnessRegistry {
  readonly catalog: ComputedRef<HarnessCatalog>;
  register(registration: HarnessRegistration): void; // Registers a new harness ID and rejects duplicate active IDs
  unregister(harnessId: string): Promise<void>;
  use(registration: HarnessRegistration): void; // Registers in the current EffectScope and unregisters on dispose
  list(): readonly HarnessMetadata[];
  setDefault(harnessId: string): void;
  getDefaultId(): string | undefined;
  resolve(harnessId?: string, peer?: GatewayPeer): Promise<ServerTransport | TransportClient>; // Resolves only while the selected registration is current
}

export function createHarnessRegistry(): HarnessRegistry;

export type HarnessCatalog = {
  readonly defaultHarnessId?: string;
  readonly items: readonly HarnessMetadata[];
};

export const GatewayStateSyncContract: StateSyncContract<{
  catalog: StateSyncValueEndpoint<ZodType<HarnessCatalog>>;
}>;

export const GatewayRpcContract: RpcContract<{
  connectHarness: CallEndpoint<ZodType<{ harnessId: string }>, ZodVoid>;
}>;

export function createKeyedQueue(): {
  run<T>(key: string, fn: () => Promise<T>): Promise<T>;
};

export function createIdempotentArbiter(): {
  claim<T>(
    key: string,
    fn: () => Promise<T> | T,
  ): Promise<{ readonly claimed: true; readonly result: T } | { readonly claimed: false }>;
  release(key: string): void;
};

// @harness/gateway/access
class HarnessAccessResource extends AccessResource {
  readonly harnessId: string;
}

// @harness/gateway/ui
// Extensible interface: bridges UiGatewayService to any underlying client transport (Web / IPC / Direct)
export abstract class UiGatewayTransport {
  abstract readonly connected: MaybeRefOrGetter<boolean>;
  readonly readyAuthority?: MaybeRefOrGetter<AccessAuthority | undefined>; // 0-RTT seed for UiAccessService
  abstract forHarness(harnessId: string): Descriptor<TransportClient> | TransportClient;
}

export class UiGatewayService {
  constructor(harnessServices?: ServiceEntries); // Mounts extra services in each target Harness client scope
  readonly connected: ComputedRef<boolean>; // Whether the gateway transport is currently connected
  readonly catalog: ComputedRef<HarnessCatalog | undefined>;
  readonly harnesses: ComputedRef<readonly HarnessMetadata[]>;
  readonly defaultHarnessId: ComputedRef<string | undefined>;
  scope(harnessId: string): Scope; // Gets or creates the DI child scope bound to harnessId; provides AccessScope(HarnessAccessResource) (+ UiAccessService({ parent }) when the parent has one)
  connect(harnessId: string): Promise<void>; // Triggers Gateway to resolve and connect to the specified Harness
  useRemover(kind: string, remove: (harnessId: string) => Promise<void>): void; // Registers a removal handler for kind, cleaned up with Scope
  canRemove(kind: string): boolean;
  remove(harnessId: string, kind: string): Promise<void>;
}

// @harness/gateway/web
// Extensible interface: custom HTTP/WS authentication strategies for attachHttpGateway
export interface GatewayHttpAuthenticator {
  authenticate(req: IncomingMessage): Promise<GatewayPeer | null> | GatewayPeer | null;
}

export interface AttachHttpGatewayOptions {
  readonly path?: string; // WebSocket upgrade path; defaults to /api/transport/ws
  readonly authenticators?: readonly GatewayHttpAuthenticator[];
  readonly authorizeRequest?: (peer: GatewayPeer, route: string) => boolean;
  readonly authorizeStream?: (peer: GatewayPeer, path: string) => boolean;
}

export interface HttpGatewayHandler {
  handleRequest(req: IncomingMessage, res: ServerResponse): boolean;
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  closeConnections(): void;
  dispose(): void;
}

export function attachHttpGateway(
  httpServer: HttpServer | null,
  target: GatewayTarget | GatewayRouter,
  options?: AttachHttpGatewayOptions,
): HttpGatewayHandler; // Ready frame carries serialized authority; closes WS with 4403 if peer.authority becomes null

export function createTokenAuthenticator(options: TokenAuthenticatorOptions): GatewayHttpAuthenticator; // Plain string tokens map to AccessAuthority.full(OwnerAccessPrincipal); TokenEntry.authority overrides
export function createBasicAuthAuthenticator(options: BasicAuthAuthenticatorOptions): GatewayHttpAuthenticator;
export function createCookieAuthenticator(options: CookieAuthenticatorOptions): GatewayHttpAuthenticator;
export function createPasswordAuthHandler(options: PasswordAuthHandlerOptions): PasswordAuthHandler;
export function registerLocalHarness(
  registry: HarnessRegistry,
  harnessId: string,
  resolveRuntime: () => Promise<ServerTransport | TransportClient>,
): void; // Registers local host harness and sets it as default

// @harness/gateway/web-client
export class WebUiGatewayTransport extends UiGatewayTransport {} // Bridges WebTransportConnection and WebTransportClient.forHarness; readyAuthority decoded from the ready frame

// @harness/gateway/workbench
export const ConnectionStatus: Component;
export const HarnessesSettingsSection: Component;
export const useGatewaySettingsHost: () => void; // Binds UiGatewayService harness list and scopes to UiSettingsService
export const useHarnessesSettingsSection: () => void; // Registers Harnesses settings section
export const useConnectionStatusBar: () => void; // Registers Harness Connection status bar widget
```
