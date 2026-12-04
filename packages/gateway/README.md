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
  | ((harnessId?: string, peer?: GatewayPeer) => Promise<RootServerTransport>);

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
  resolveRuntime(peer?: GatewayPeer): Promise<RootServerTransport>;
  dispose?(): Promise<void> | void;
}

export interface HarnessRegistry {
  readonly catalog: ComputedRef<HarnessCatalog>;
  register(registration: HarnessRegistration): void; // Registers a new harness ID and rejects duplicate active IDs.
  unregister(harnessId: string): Promise<void>;
  use(registration: HarnessRegistration): void; // 在当前 EffectScope 中注册，Scope 结束时自动注销
  list(): readonly HarnessMetadata[];
  setDefault(harnessId: string): void;
  getDefaultId(): string | undefined;
  resolve(harnessId?: string, peer?: GatewayPeer): Promise<RootServerTransport>; // Resolves only while the selected registration is current.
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
  constructor(harnessServices?: ServiceEntries); // 在每个目标 Harness 的客户端作用域中装配附加服务
  readonly catalog: ComputedRef<HarnessCatalog | undefined>;
  readonly harnesses: ComputedRef<readonly HarnessMetadata[]>;
  readonly defaultHarnessId: ComputedRef<string | undefined>;
  scope(harnessId: string): Scope; // 获取或创建绑定指定 harnessId 的 DI 子作用域
  connect(harnessId: string): Promise<void>; // 触发 Gateway 解析并连接指定 Harness
  useRemover(kind: string, remove: (harnessId: string) => Promise<void>): void; // 注册指定 kind 的移除处理函数，随 Scope 自动清理
  canRemove(kind: string): boolean;
  remove(harnessId: string, kind: string): Promise<void>;
}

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
