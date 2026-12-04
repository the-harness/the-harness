```ts
type TransportPayload = string | Uint8Array | ReadableStream<Uint8Array>;

// 可拓展接口：通过继承 Transport 接入底层通信传输（HTTP/WS/Memory）
abstract class Transport {
  readonly optimisticWindowMs: ComputedRef<number>; // 乐观显示窗口，按连接往返时间变化，范围为 200–2000 ms
  abstract call(path: string, body?: TransportPayload, signal?: AbortSignal): Promise<TransportPayload | void>;
  abstract stream(path: string, body?: TransportPayload, signal?: AbortSignal): AsyncIterable<string | Uint8Array>;
}

function scopedTransport(scopeId: string, parent?: Transport): Descriptor<Transport>; // 返回带作用域前缀的 Transport 描述，供子 Scope provide

class ServerTransport {
  useCall(path: string, handler: CallHandler): void; // 在当前 EffectScope 中注册 call 处理函数
  useStream(path: string, handler: StreamHandler): void; // 在当前 EffectScope 中注册 stream 处理函数
  childScope(id: string): Descriptor<ServerTransport>; // 返回派生作用域的服务端路由描述，供子 Scope provide
}

class RootServerTransport extends ServerTransport {
  handleCall(scope: readonly string[], path: string, body: TransportPayload | undefined, signal: AbortSignal): Promise<TransportPayload | void>;
  handleStream(scope: readonly string[], path: string, body: TransportPayload | undefined, signal: AbortSignal): AsyncIterable<string | Uint8Array>;
}

type WebTransportConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

class WebTransportConnection {
  get endpoint(): string; // WebSocket 网关地址
  readonly status: ComputedRef<WebTransportConnectionStatus>; // 网关连接状态
  readonly retryAttempt: ComputedRef<number>; // 当前重连尝试次数
  readonly nextRetryAt: ComputedRef<number | undefined>; // 下次自动重连时间戳（ms）
  readonly lastError: ComputedRef<string | undefined>; // 最近一次断联原因
  readonly isOffline: ComputedRef<boolean>; // 浏览器是否处于离线状态
  connect(): Promise<void>; // 打开或复用 WebSocket
  reconnectNow(): Promise<void>; // 跳过退避等待并立即重连
  get roundTripTimeMs(): number | undefined;
  setHarnessId(harnessId: string | undefined): void;
  getHarnessId(): string | undefined;
}

class WebTransport extends Transport {
  static forHarness(harnessId: string): Descriptor<Transport>; // 返回绑定指定 harnessId 的 WebTransport 描述，供子 Scope provide
  constructor(scopePath?: readonly string[], harnessId?: string);
}
```
