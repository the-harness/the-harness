import { createDescriptor, inject, type Descriptor } from "@harness/di";
import { computed, onScopeDispose, shallowRef, type ComputedRef } from "reactivity";
import {
  TransportClient,
  TransportDisconnectedError,
  type TransportCallOptions,
  type TransportPayload,
  type TransportResource,
} from "@harness/transport";

export type WebTransportConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

const RETRY_DELAYS_MS = [0, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;
const NON_RETRYABLE_CLOSE_CODES = new Set([1008, 4401, 4403]);

type ClientFrame =
  | {
      type: "request";
      id: string;
      harnessId?: string;
      scope: readonly string[];
      route: string;
      input?: string;
      body?: unknown;
    }
  | {
      type: "request:cancel";
      id: string;
    }
  | {
      type: "stream:open";
      id: string;
      harnessId?: string;
      scope: readonly string[];
      route: string;
      input?: string;
      body?: unknown;
    }
  | {
      type: "stream:close";
      id: string;
    };

type ServerFrame =
  | ({
      type: "ready";
      id: string;
    } & Record<string, unknown>)
  | {
      type: "pong";
      id: string;
    }
  | {
      type: "response";
      id: string;
      ok: true;
      result?: string;
      binaryTicket?: string;
    }
  | {
      type: "response";
      id: string;
      ok: false;
      error: string;
      disconnected?: boolean;
    }
  | {
      type: "stream:data";
      id: string;
      data: unknown;
    }
  | {
      type: "stream:end";
      id: string;
    }
  | {
      type: "stream:error";
      id: string;
      error: string;
      disconnected?: boolean;
    };

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

interface StreamSink {
  push: (value: unknown) => void;
  end: () => void;
  fail: (reason: unknown) => void;
}

export class WebTransportConnection {
  private readonly connectionStatus = shallowRef<WebTransportConnectionStatus>("disconnected");
  readonly status = computed(() => this.connectionStatus.value);
  private readonly lastReadyPayload = shallowRef<Readonly<Record<string, unknown>> | undefined>(
    undefined,
  );
  readonly readyPayload: ComputedRef<Readonly<Record<string, unknown>> | undefined> = computed(
    () => this.lastReadyPayload.value,
  );
  private readonly retryAttemptCount = shallowRef(0);
  readonly retryAttempt = computed(() => this.retryAttemptCount.value);
  private readonly nextRetryAtMs = shallowRef<number | undefined>(undefined);
  readonly nextRetryAt = computed(() => this.nextRetryAtMs.value);
  private readonly lastErrorMessage = shallowRef<string | undefined>(undefined);
  readonly lastError = computed(() => this.lastErrorMessage.value);
  private readonly online = shallowRef(
    typeof navigator === "undefined" || navigator.onLine !== false,
  );
  readonly isOffline = computed(() => !this.online.value);
  private ws: WebSocket | null = null;
  private disconnectSocket: ((error: Error) => void) | undefined;
  private disposed = false;
  private connectPromise: Promise<WebSocket> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectWaitPromise: Promise<WebSocket> | null = null;
  private resolveReconnectWait: ((ws: WebSocket) => void) | null = null;
  private rejectReconnectWait: ((reason: unknown) => void) | null = null;
  private hasConnected = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pingSentAt: number | undefined;
  private roundTripProbe: { readonly id: string; readonly sentAt: number } | undefined;
  private readonly lastRoundTripTimeMs = shallowRef<number>();
  private harnessId: string | undefined;
  private readonly shareId: string | undefined = (() => {
    if (typeof location === "undefined" || typeof location.pathname !== "string") {
      return undefined;
    }
    const match = /^\/s\/([^/]+)(?:\/|$)/.exec(location.pathname);
    if (!match) return undefined;
    try {
      return decodeURIComponent(match[1]!);
    } catch {
      return match[1]!;
    }
  })();
  private nextId = 1;
  private readonly surfaceId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `surface-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private readonly activeStreams = new Map<string, StreamSink>();

  constructor() {
    const onOnline = () => {
      this.online.value = true;
      if (
        !this.disposed &&
        (this.hasConnected || this.lastErrorMessage.value === "Network offline") &&
        this.ws?.readyState !== WebSocket.OPEN
      ) {
        this.retryAttemptCount.value = 0;
        void this.reconnectNow().catch(() => {});
      }
    };
    const onOffline = () => {
      this.online.value = false;
      const error = new TransportDisconnectedError("Network offline");
      this.lastErrorMessage.value = error.message;
      const ws = this.ws;
      this.disconnectSocket?.(error);
      ws?.close();
      this.clearReconnectSchedule(error);
      this.lastReadyPayload.value = undefined;
      this.connectionStatus.value = "disconnected";
    };
    const onVisibilityChange = () => {
      if (typeof document === "undefined" || document.visibilityState !== "visible") return;
      if (this.connectionStatus.value === "reconnecting" && this.reconnectTimer !== null) {
        void this.reconnectNow().catch(() => {});
      } else if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.sendHeartbeatPing(this.ws);
      }
    };

    if (typeof window !== "undefined") {
      window.addEventListener("online", onOnline);
      window.addEventListener("offline", onOffline);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    onScopeDispose(() => {
      this.disposed = true;
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onOnline);
        window.removeEventListener("offline", onOffline);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      this.clearReconnectSchedule(
        new TransportDisconnectedError("WebSocket transport has been disposed"),
      );
      this.stopHeartbeat();
      this.ws?.close();
      this.lastReadyPayload.value = undefined;
      this.connectionStatus.value = "disconnected";
    });
  }

  get roundTripTimeMs(): number | undefined {
    return this.lastRoundTripTimeMs.value;
  }

  private sendHeartbeatPing(ws: WebSocket, now = Date.now()): void {
    const id = `ping-${this.nextId++}`;
    this.roundTripProbe = { id, sentAt: performance.now() };
    this.pingSentAt ??= now;
    ws.send(JSON.stringify({ type: "ping", id }));
  }

  private startHeartbeat(ws: WebSocket, disconnect: (error: Error) => void): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      if (this.pingSentAt !== undefined && now - this.pingSentAt > 30_000) {
        // An unresponsive peer can hold the closing handshake open for a long time.
        disconnect(new TransportDisconnectedError("WebSocket connection timed out"));
        ws.close();
        return;
      }
      this.sendHeartbeatPing(ws, now);
    }, 15_000);
  }

  private stopHeartbeat(): void {
    this.roundTripProbe = undefined;
    this.pingSentAt = undefined;
    this.lastRoundTripTimeMs.value = undefined;
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  setHarnessId(harnessId: string | undefined): void {
    this.harnessId = harnessId;
  }

  getHarnessId(): string | undefined {
    return this.harnessId;
  }

  get endpoint(): string {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const query =
      this.shareId !== undefined ? `?share=${encodeURIComponent(this.shareId)}` : "";
    return `${protocol}//${location.host}/api/transport/ws${query}`;
  }

  async connect(): Promise<void> {
    await this.ensureConnected();
  }

  async reconnectNow(): Promise<void> {
    if (this.disposed) {
      throw new TransportDisconnectedError("WebSocket transport has been disposed");
    }
    if (!this.online.value) {
      throw new TransportDisconnectedError("Network offline");
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }
    if (this.connectPromise) {
      await this.connectPromise;
      return;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.nextRetryAtMs.value = undefined;
    if (this.connectionStatus.value === "disconnected") {
      this.retryAttemptCount.value = 0;
    }
    await this.openSocket();
  }

  private clearReconnectSchedule(error?: Error): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.nextRetryAtMs.value = undefined;
    if (error && this.rejectReconnectWait) {
      const reject = this.rejectReconnectWait;
      this.reconnectWaitPromise = null;
      this.resolveReconnectWait = null;
      this.rejectReconnectWait = null;
      reject(error);
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const attempt = this.retryAttemptCount.value + 1;
    this.retryAttemptCount.value = attempt;
    const baseDelay = RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)]!;
    const delayMs = baseDelay === 0 ? 0 : Math.round(baseDelay * (0.8 + Math.random() * 0.4));

    if (!this.reconnectWaitPromise) {
      const { promise, resolve, reject } = Promise.withResolvers<WebSocket>();
      // Prevent unhandled rejection if no caller awaits reconnectWaitPromise directly.
      promise.catch(() => {});
      this.reconnectWaitPromise = promise;
      this.resolveReconnectWait = resolve;
      this.rejectReconnectWait = reject;
    }

    this.connectionStatus.value = "reconnecting";
    this.nextRetryAtMs.value = delayMs > 0 ? Date.now() + delayMs : undefined;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.nextRetryAtMs.value = undefined;
      if (this.disposed || !this.online.value) return;
      void this.openSocket().catch(() => {});
    }, delayMs);
  }

  private sendHello(ws: WebSocket): void {
    const id = `hello-${this.nextId++}`;
    this.roundTripProbe = { id, sentAt: performance.now() };
    ws.send(
      JSON.stringify({
        type: "hello",
        id,
        surfaceId: this.surfaceId,
      }),
    );
  }

  private ensureConnected(): Promise<WebSocket> {
    if (this.disposed) {
      return Promise.reject(
        new TransportDisconnectedError("WebSocket transport has been disposed"),
      );
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve(this.ws);
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    if (this.reconnectWaitPromise && this.reconnectTimer !== null) {
      return this.reconnectWaitPromise;
    }
    if (!this.online.value) {
      this.lastErrorMessage.value = "Network offline";
      return Promise.reject(new TransportDisconnectedError("Network offline"));
    }
    if (this.ws) {
      // Let the close handler settle outstanding requests before the next socket takes over.
      return Promise.reject(new TransportDisconnectedError("WebSocket connection closed"));
    }
    return this.openSocket();
  }

  private openSocket(): Promise<WebSocket> {
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.endpoint);
    } catch (error) {
      this.lastErrorMessage.value = error instanceof Error ? error.message : "Connection failed";
      this.connectionStatus.value = "disconnected";
      this.clearReconnectSchedule(error instanceof Error ? error : new Error("Connection failed"));
      return Promise.reject(error);
    }
    const { promise, resolve, reject } = Promise.withResolvers<WebSocket>();
    this.ws = ws;
    this.connectPromise = promise;
    let connectionTimeout: ReturnType<typeof setTimeout>;

    const disconnect = (error: Error, closeCode?: number) => {
      if (this.ws !== ws) return;
      clearTimeout(connectionTimeout);
      this.stopHeartbeat();
      this.disconnectSocket = undefined;
      this.ws = null;
      this.connectPromise = null;
      this.lastReadyPayload.value = undefined;
      this.lastErrorMessage.value = error.message;
      reject(error);
      for (const pending of this.pendingRequests.values()) {
        pending.reject(error);
      }
      this.pendingRequests.clear();
      for (const stream of this.activeStreams.values()) {
        stream.fail(error);
      }
      this.activeStreams.clear();

      const retryable =
        !this.disposed &&
        this.hasConnected &&
        this.online.value &&
        (closeCode === undefined || !NON_RETRYABLE_CLOSE_CODES.has(closeCode));
      if (retryable) {
        this.scheduleReconnect();
      } else {
        this.clearReconnectSchedule(error);
        this.connectionStatus.value = "disconnected";
      }
    };

    this.disconnectSocket = disconnect;
    connectionTimeout = setTimeout(() => {
      disconnect(new TransportDisconnectedError("Connection timed out"));
      ws.close();
    }, 15_000);

    ws.addEventListener("open", () => {
      if (this.ws !== ws || this.disposed) return;
      clearTimeout(connectionTimeout);
      this.connectPromise = null;
      this.retryAttemptCount.value = 0;
      this.nextRetryAtMs.value = undefined;
      this.lastErrorMessage.value = undefined;
      this.startHeartbeat(ws, disconnect);
      this.sendHello(ws);
      this.hasConnected = true;
      this.connectionStatus.value = "connected";
      if (this.resolveReconnectWait) {
        const resolveWait = this.resolveReconnectWait;
        this.reconnectWaitPromise = null;
        this.resolveReconnectWait = null;
        this.rejectReconnectWait = null;
        resolveWait(ws);
      }
      resolve(ws);
    });

    ws.addEventListener("message", (event) => {
      if (this.ws === ws && !this.disposed) this.handleMessage(event.data);
    });

    ws.addEventListener("error", () =>
      disconnect(new TransportDisconnectedError("Connection failed")),
    );
    ws.addEventListener("close", (event) => {
      const reason =
        event.reason || (event.code === 1006 ? "Connection lost" : `Closed (${event.code})`);
      disconnect(new TransportDisconnectedError(reason), event.code);
    });

    this.connectionStatus.value = this.hasConnected ? "reconnecting" : "connecting";
    return promise;
  }

  private handleMessage(raw: unknown): void {
    this.pingSentAt = undefined;
    if (typeof raw !== "string") return;
    let frame: ServerFrame;
    try {
      frame = JSON.parse(raw) as ServerFrame;
    } catch {
      return;
    }

    if (frame.type === "ready" || frame.type === "pong") {
      if (frame.type === "ready") {
        const { type: _type, id: _id, ...payload } = frame;
        this.lastReadyPayload.value = payload;
      }
      const probe = this.roundTripProbe;
      if (probe?.id === frame.id) {
        this.lastRoundTripTimeMs.value = performance.now() - probe.sentAt;
        this.roundTripProbe = undefined;
      }
      return;
    }

    if (frame.type === "response") {
      const pending = this.pendingRequests.get(frame.id);
      if (!pending) return;
      this.pendingRequests.delete(frame.id);
      if (frame.ok || !("error" in frame)) {
        pending.resolve(
          frame.binaryTicket ? { __binaryTicket: frame.binaryTicket } : frame.result,
        );
      } else {
        const rawError: unknown = frame.error;
        const errMsg =
          typeof rawError === "string"
            ? rawError
            : typeof rawError === "object" && rawError !== null && "message" in rawError
              ? String((rawError as { message: unknown }).message)
              : JSON.stringify(rawError);
        const message = errMsg || `Unknown RPC error (frame: ${JSON.stringify(frame)})`;
        pending.reject(
          frame.disconnected ? new TransportDisconnectedError(message) : new Error(message),
        );
      }
      return;
    }

    const stream = this.activeStreams.get(frame.id);
    if (!stream) return;

    if (frame.type === "stream:data") {
      stream.push(frame.data);
    } else if (frame.type === "stream:end") {
      this.activeStreams.delete(frame.id);
      stream.end();
    } else if (frame.type === "stream:error") {
      this.activeStreams.delete(frame.id);
      stream.fail(
        frame.disconnected
          ? new TransportDisconnectedError(frame.error)
          : new Error(frame.error),
      );
    }
  }

  private async send(frame: ClientFrame): Promise<void> {
    const ws = await this.ensureConnected();
    ws.send(JSON.stringify(frame));
  }

  private httpEndpoint(suffix: string): string {
    const url = new URL(this.endpoint);
    url.protocol = url.protocol === "wss:" ? "https:" : "http:";
    url.pathname = url.pathname.replace(/\/ws$/, `/${suffix}`);
    return url.toString();
  }

  private async readBinaryResponse(res: Response): Promise<Uint8Array | ReadableStream<Uint8Array>> {
    if (res.headers.get("x-harness-binary-kind") === "bytes") {
      return new Uint8Array(await res.arrayBuffer());
    }
    return (
      res.body ??
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      })
    );
  }

  resourceUrl(
    scope: readonly string[],
    route: string,
    input: string | undefined,
    harnessId: string | undefined,
  ): string {
    const url = new URL(this.httpEndpoint(`resource/${encodeURIComponent(route)}`));
    const resolvedHarnessId = harnessId ?? this.harnessId;
    if (resolvedHarnessId) url.searchParams.set("harnessId", resolvedHarnessId);
    for (const segment of scope) url.searchParams.append("scope", segment);
    if (input !== undefined) url.searchParams.set("input", input);
    return url.toString();
  }

  async fetchResource(
    scope: readonly string[],
    route: string,
    input: string | undefined,
    signal: AbortSignal | undefined,
    harnessId: string | undefined,
  ): Promise<TransportResource | undefined> {
    const res = await fetch(this.resourceUrl(scope, route, input, harnessId), {
      method: "GET",
      credentials: "same-origin",
      signal,
    });
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentType = res.headers.get("content-type") ?? "application/octet-stream";
    const etag = res.headers.get("etag") ?? undefined;
    const immutable = /\bimmutable\b/i.test(res.headers.get("cache-control") ?? "");
    const body =
      res.headers.get("x-harness-resource-text") === "1"
        ? await res.text()
        : new Uint8Array(await res.arrayBuffer());
    return {
      body,
      contentType,
      ...(etag !== undefined ? { etag } : {}),
      ...(immutable ? { immutable: true } : {}),
    };
  }

  private async fetchBinaryTicket(
    ticket: string,
    signal?: AbortSignal,
  ): Promise<Uint8Array | ReadableStream<Uint8Array>> {
    const res = await fetch(this.httpEndpoint(`blob/${encodeURIComponent(ticket)}`), {
      method: "GET",
      credentials: "same-origin",
      signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await this.readBinaryResponse(res);
  }

  private async httpRequest(
    scope: readonly string[],
    route: string,
    body: Uint8Array | ReadableStream<Uint8Array>,
    input: string | undefined,
    signal: AbortSignal | undefined,
    harnessId: string | undefined,
  ): Promise<TransportPayload | void> {
    const meta = encodeURIComponent(
      JSON.stringify({
        harnessId,
        scope,
        route,
        input,
      }),
    );
    const isStream = body instanceof ReadableStream;
    const init: RequestInit & { duplex?: "half" } = {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "x-harness-meta": meta,
        "content-type": "application/octet-stream",
      },
      body: isStream ? body : new Uint8Array(body),
      duplex: isStream ? "half" : undefined,
      signal,
    };
    const res = await fetch(this.httpEndpoint("call"), init);
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const text = await res.text();
        if (text) {
          try {
            const parsed = JSON.parse(text) as { error?: unknown };
            message = typeof parsed.error === "string" ? parsed.error : text;
          } catch {
            message = text;
          }
        }
      } catch {}
      throw new Error(message);
    }

    if (res.headers.get("x-harness-binary") === "1") {
      return await this.readBinaryResponse(res);
    }

    const payload = (await res.json()) as { ok?: boolean; result?: string; error?: string };
    if (payload && payload.ok === false) {
      throw new Error(payload.error || "Unknown RPC error");
    }
    return payload?.result;
  }

  private async *httpStream(
    scope: readonly string[],
    route: string,
    body: Uint8Array | ReadableStream<Uint8Array>,
    input: string | undefined,
    signal: AbortSignal | undefined,
    harnessId: string | undefined,
  ): AsyncIterable<string | Uint8Array> {
    const meta = encodeURIComponent(
      JSON.stringify({
        harnessId,
        scope,
        route,
        input,
      }),
    );
    const isStream = body instanceof ReadableStream;
    const init: RequestInit & { duplex?: "half" } = {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "x-harness-meta": meta,
        "content-type": "application/octet-stream",
      },
      body: isStream ? body : new Uint8Array(body),
      duplex: isStream ? "half" : undefined,
      signal,
    };
    const res = await fetch(this.httpEndpoint("stream"), init);
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      throw new Error(text || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (line) {
            const frame = JSON.parse(line) as
              | { type: "stream:data"; data: string }
              | { type: "stream:error"; error: string }
              | { type: "stream:end" };
            if (frame.type === "stream:error") throw new Error(frame.error);
            if (frame.type === "stream:end") return;
            if (frame.type === "stream:data") yield frame.data;
          }
          newlineIdx = buffer.indexOf("\n");
        }
      }
      const tail = (buffer + decoder.decode()).trim();
      if (tail) {
        const frame = JSON.parse(tail) as
          | { type: "stream:data"; data: string }
          | { type: "stream:error"; error: string }
          | { type: "stream:end" };
        if (frame.type === "stream:error") throw new Error(frame.error);
        if (frame.type === "stream:data") yield frame.data;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  async call(
    scope: readonly string[],
    route: string,
    options: Omit<TransportCallOptions, "scope"> = {},
    harnessId?: string,
  ): Promise<TransportPayload | void> {
    const { body, input, signal } = options;
    const resolvedHarnessId = harnessId ?? this.harnessId;
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    if (body instanceof ReadableStream || body instanceof Uint8Array) {
      return await this.httpRequest(scope, route, body, input, signal, resolvedHarnessId);
    }

    const id = String(this.nextId++);
    const result = await new Promise<unknown>((resolve, reject) => {
      let requestSocket: WebSocket | undefined;
      const onAbort = () => {
        this.pendingRequests.delete(id);
        reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        if (requestSocket?.readyState === WebSocket.OPEN) {
          requestSocket.send(JSON.stringify({ type: "request:cancel", id } satisfies ClientFrame));
        }
      };

      signal?.addEventListener("abort", onAbort, { once: true });

      this.pendingRequests.set(id, {
        resolve: (value) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
        reject: (reason) => {
          signal?.removeEventListener("abort", onAbort);
          reject(reason);
        },
      });

      this.ensureConnected()
        .then((socket) => {
          if (!this.pendingRequests.has(id)) return;
          const frame = JSON.stringify({
            type: "request",
            id,
            harnessId: resolvedHarnessId,
            scope,
            route,
            input,
            body,
          } satisfies ClientFrame);
          if (signal?.aborted) return;
          socket.send(frame);
          requestSocket = socket;
        })
        .catch((err) => {
          const pending = this.pendingRequests.get(id);
          this.pendingRequests.delete(id);
          pending?.reject(err);
        });
    });

    if (
      result &&
      typeof result === "object" &&
      "__binaryTicket" in result &&
      typeof (result as { __binaryTicket: unknown }).__binaryTicket === "string"
    ) {
      return await this.fetchBinaryTicket(
        (result as { __binaryTicket: string }).__binaryTicket,
        signal,
      );
    }
    return result as TransportPayload | void;
  }

  async *stream(
    scope: readonly string[],
    route: string,
    options: Omit<TransportCallOptions, "scope"> = {},
    harnessId?: string,
  ): AsyncIterable<string | Uint8Array> {
    const { body, input, signal } = options;
    const resolvedHarnessId = harnessId ?? this.harnessId;
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    if (body instanceof ReadableStream || body instanceof Uint8Array) {
      yield* this.httpStream(scope, route, body, input, signal, resolvedHarnessId);
      return;
    }

    const id = String(this.nextId++);
    const queue: Array<string | Uint8Array> = [];
    let ended = false;
    let failure: unknown = undefined;
    let hasFailure = false;
    let notify: (() => void) | null = null;

    const wake = () => {
      if (notify) {
        const fn = notify;
        notify = null;
        fn();
      }
    };

    this.activeStreams.set(id, {
      push: (value) => {
        queue.push(value as string | Uint8Array);
        wake();
      },
      end: () => {
        ended = true;
        wake();
      },
      fail: (reason) => {
        hasFailure = true;
        failure = reason;
        wake();
      },
    });

    const onAbort = () => {
      this.activeStreams.delete(id);
      wake();
      void this.send({ type: "stream:close", id }).catch(() => {});
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      await this.send({
        type: "stream:open",
        id,
        harnessId: resolvedHarnessId,
        scope,
        route,
        input,
        body,
      });

      while (true) {
        if (signal?.aborted) {
          throw signal.reason ?? new DOMException("Aborted", "AbortError");
        }
        if (queue.length > 0) {
          yield queue.shift()!;
          continue;
        }
        if (hasFailure) {
          throw failure;
        }
        if (ended) {
          return;
        }
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      if (this.activeStreams.delete(id)) {
        void this.send({ type: "stream:close", id }).catch(() => {});
      }
    }
  }
}

export class WebTransportClient extends TransportClient {
  static forHarness(harnessId: string): Descriptor<TransportClient> {
    return createDescriptor(WebTransportClient, [], harnessId);
  }

  private readonly connection = inject(WebTransportConnection);
  private readonly harnessId: string | undefined;

  constructor(private readonly scopePath: readonly string[] = [], harnessId?: string) {
    super();
    this.harnessId = harnessId;
  }

  protected override get roundTripTimeMs(): number | undefined {
    return this.connection.roundTripTimeMs;
  }

  override call(
    route: string,
    options: TransportCallOptions = {},
  ): Promise<TransportPayload | void> {
    return this.connection.call(
      [...this.scopePath, ...(options.scope ?? [])],
      route,
      options,
      this.harnessId,
    );
  }

  override stream(
    route: string,
    options: TransportCallOptions = {},
  ): AsyncIterable<string | Uint8Array> {
    return this.connection.stream(
      [...this.scopePath, ...(options.scope ?? [])],
      route,
      options,
      this.harnessId,
    );
  }

  override resource(
    route: string,
    options: Pick<TransportCallOptions, "scope" | "input" | "signal"> = {},
  ): Promise<TransportResource | undefined> {
    return this.connection.fetchResource(
      [...this.scopePath, ...(options.scope ?? [])],
      route,
      options.input,
      options.signal,
      this.harnessId,
    );
  }

  override resourceUrl(
    route: string,
    options: Pick<TransportCallOptions, "scope" | "input"> = {},
  ): string {
    return this.connection.resourceUrl(
      [...this.scopePath, ...(options.scope ?? [])],
      route,
      options.input,
      this.harnessId,
    );
  }
}
