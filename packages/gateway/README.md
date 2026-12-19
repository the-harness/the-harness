# @harness/gateway

```ts
export type SurfaceRole = "owner" | "observer";

export interface GatewayPeer {
  readonly surfaceId: string;
  readonly role: SurfaceRole;
}

/** Extensible: implement custom HTTP/WS authentication strategies. */
export interface GatewayAuthenticator {
  authenticate(req: IncomingMessage): Promise<GatewayPeer | null> | GatewayPeer | null;
}

export interface AttachGatewayOptions {
  /** WebSocket upgrade path; defaults to `/api/transport/ws`. */
  readonly path?: string;
  /** Optional request authorization hook; defaults to blocking `state-sync:` writes for `observer`. */
  readonly authorizeRequest?: (peer: GatewayPeer, route: string) => boolean;
  readonly authorizeStream?: (peer: GatewayPeer, path: string) => boolean; // Authorizes a stream before resolving its runtime.
  /** Authenticators evaluated in order during HTTP upgrade; missing, empty or unsuccessful authentication rejects the connection. */
  readonly authenticators?: readonly GatewayAuthenticator[];
}

export type GatewayTarget =
  | HarnessRegistry
  | ((harnessId?: string, peer?: GatewayPeer) => Promise<ServerTransport | TransportClient>);

export function attachGateway(
  httpServer: HttpServer,
  target: GatewayTarget,
  options?: AttachGatewayOptions,
): void;

export type HarnessConnectionStatus = "idle" | "connecting" | "connected" | "error";

export interface HarnessMetadata {
  readonly harnessId: string;
  readonly name: string;
  readonly kind: string;
  readonly location?: string;
  readonly status?: HarnessConnectionStatus;
  readonly error?: string;
}

/** Extensible: registration supplied by a Harness runtime adapter. */
export interface HarnessRegistration {
  readonly meta: HarnessMetadata;
  resolveRuntime(peer?: GatewayPeer): Promise<ServerTransport | TransportClient>;
  onDisconnect?(listener: (error?: string) => void): () => void; // Notifies registry when an active runtime disconnects
  dispose?(): Promise<void> | void;
}

export interface HarnessRegistry {
  readonly catalog: ComputedRef<HarnessCatalog>;
  register(registration: HarnessRegistration): void; // Registers a new harness ID and rejects duplicate active IDs.
  unregister(harnessId: string): Promise<void>;
  use(registration: HarnessRegistration): void; // registers in the current EffectScope and unregisters on dispose
  list(): readonly HarnessMetadata[];
  setDefault(harnessId: string): void;
  getDefaultId(): string | undefined;
  resolve(harnessId?: string, peer?: GatewayPeer): Promise<ServerTransport | TransportClient>; // Resolves only while the selected registration is current.
}

export function createHarnessRegistry(): HarnessRegistry;

export type HarnessCatalog = {
  readonly defaultHarnessId?: string;
  readonly items: readonly HarnessMetadata[];
};

/** Gateway catalog available independently of the selected Harness. */
export const GatewayStateSyncContract: StateSyncContract<{
  catalog: StateSyncValueEndpoint<ZodType<HarnessCatalog>, true>;
}>;

export const GatewayRpcContract: RpcContract<{
  connectHarness: RpcEndpoint<ZodType<{ harnessId: string }>, ZodVoid>;
}>;

// @harness/gateway/ui
export class UiGatewayService {
  constructor(harnessServices?: ServiceEntries); // mounts extra services in each target Harness client scope
  readonly role: ComputedRef<SurfaceRole>; // authenticated peer role from gateway ready payload ("observer" before ready when WebTransportConnection is present; "owner" otherwise)
  readonly connected: ComputedRef<boolean>; // whether the gateway transport is currently connected
  readonly catalog: ComputedRef<HarnessCatalog | undefined>;
  readonly harnesses: ComputedRef<readonly HarnessMetadata[]>;
  readonly defaultHarnessId: ComputedRef<string | undefined>;
  scope(harnessId: string): Scope; // gets or creates the DI child scope bound to harnessId
  connect(harnessId: string): Promise<void>; // triggers Gateway to resolve and connect to the specified Harness
  useRemover(kind: string, remove: (harnessId: string) => Promise<void>): void; // registers a removal handler for kind, cleaned up with Scope
  canRemove(kind: string): boolean;
  remove(harnessId: string, kind: string): Promise<void>;
}

// @harness/gateway/workbench
export const ConnectionStatus: Component;
export const HarnessesSettingsSection: Component;
export const useGatewaySettingsHost: () => void; // binds UiGatewayService harness list and scopes to UiSettingsService
export const useHarnessesSettingsSection: () => void; // registers Harnesses settings section
export const useConnectionStatusBar: () => void; // registers Harness Connection status bar widget

export function createTokenAuthenticator(options: {
  readonly tokens: readonly (
    | string
    | { readonly token: string; readonly role?: SurfaceRole; readonly surfaceId?: string }
  )[];
  readonly queryParam?: string;
}): GatewayAuthenticator;

export function createBasicAuthAuthenticator(options: {
  readonly username?: string;
  readonly password: string;
  readonly role?: SurfaceRole;
}): GatewayAuthenticator;

export function createCookieAuthenticator(options: {
  readonly cookieName?: string;
  readonly verifySession: (sessionId: string) => Promise<GatewayPeer | null> | GatewayPeer | null;
}): GatewayAuthenticator;

export function createPasswordAuthHandler(options: {
  readonly password?: string;
  readonly authRequired?: boolean;
  readonly basePath?: string;
  readonly cookieName?: string;
  readonly role?: SurfaceRole;
}): {
  readonly authenticator: GatewayAuthenticator;
  handleRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
};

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
```
