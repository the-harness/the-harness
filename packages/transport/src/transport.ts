import { createDescriptor, inject, type Descriptor } from "@harness/di";
import { ExtensibleFields } from "@harness/variants";
import { computed, type ComputedRef } from "reactivity";
import {
  decodeTransportResource,
  encodeResourceRoute,
  type TransportResource,
} from "./resource.ts";

export type TransportPayload = string | Uint8Array | ReadableStream<Uint8Array>;

export class TransportDisconnectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransportDisconnectedError";
  }
}

// Extensible interface: per-request metadata container extended via TransportMeta.defineField().
export class TransportMeta extends ExtensibleFields {}

export interface TransportCallOptions {
  readonly scope?: readonly string[];
  readonly body?: TransportPayload;
  readonly input?: string;
  readonly signal?: AbortSignal;
  readonly meta?: TransportMeta;
}

// Extensible interface: subclass TransportClient to plug in an underlying transport (HTTP/WS/Memory/Stdio).
export abstract class TransportClient {
  static childScope(scopeId: string): Descriptor<TransportClient> {
    return createDescriptor(InjectedScopedTransportClient, scopeId);
  }

  readonly optimisticWindowMs: ComputedRef<number> = computed(() => {
    // Give the state update time to follow the request round trip.
    return Math.min(2_000, Math.max(200, Math.ceil(2 * (this.roundTripTimeMs ?? 0))));
  });

  protected get roundTripTimeMs(): number | undefined {
    return undefined;
  }

  childScope(scopeId: string): Descriptor<TransportClient> {
    return createDescriptor(ScopedTransportClient, this, scopeId);
  }

  abstract call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void>;

  abstract stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array>;

  async resource(
    route: string,
    options?: Pick<TransportCallOptions, "scope" | "input" | "signal" | "meta">,
  ): Promise<TransportResource | undefined> {
    return decodeTransportResource(await this.call(encodeResourceRoute(route), options));
  }

  resourceUrl(
    _route: string,
    _options?: Pick<TransportCallOptions, "scope" | "input">,
  ): string | undefined {
    return undefined;
  }
}

class ScopedTransportClient extends TransportClient {
  override readonly optimisticWindowMs: TransportClient["optimisticWindowMs"];
  private readonly scopeId: string;

  constructor(private readonly parent: TransportClient, scopeId: string) {
    super();
    this.optimisticWindowMs = parent.optimisticWindowMs;
    this.scopeId = scopeId;
  }

  override call(
    route: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    return this.parent.call(route, {
      ...options,
      scope: [this.scopeId, ...(options?.scope ?? [])],
    });
  }

  override stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array> {
    return this.parent.stream(route, {
      ...options,
      scope: [this.scopeId, ...(options?.scope ?? [])],
    });
  }

  override resource(
    route: string,
    options?: Pick<TransportCallOptions, "scope" | "input" | "signal" | "meta">,
  ): Promise<TransportResource | undefined> {
    return this.parent.resource(route, {
      ...options,
      scope: [this.scopeId, ...(options?.scope ?? [])],
    });
  }

  override resourceUrl(
    route: string,
    options?: Pick<TransportCallOptions, "scope" | "input">,
  ): string | undefined {
    return this.parent.resourceUrl(route, {
      ...options,
      scope: [this.scopeId, ...(options?.scope ?? [])],
    });
  }
}

class InjectedScopedTransportClient extends ScopedTransportClient {
  constructor(scopeId: string) {
    super(inject(TransportClient), scopeId);
  }
}
