import { createDescriptor, inject, type Descriptor } from "@harness/di";
import { Transport, type TransportPayload } from "./transport.ts";

class ScopedTransport extends Transport {
  override readonly optimisticWindowMs: Transport["optimisticWindowMs"];
  private readonly parent: Transport;
  private readonly prefix: string;

  constructor(parent: Transport, scopeId: string) {
    super();
    this.parent = parent;
    this.optimisticWindowMs = parent.optimisticWindowMs;
    this.prefix = `/@scope/${encodeURIComponent(scopeId)}`;
  }

  override call(
    path: string,
    body?: TransportPayload,
    signal?: AbortSignal,
  ): Promise<TransportPayload | void> {
    return this.parent.call(`${this.prefix}${path}`, body, signal);
  }

  override stream(
    path: string,
    body?: TransportPayload,
    signal?: AbortSignal,
  ): AsyncIterable<string | Uint8Array> {
    return this.parent.stream(`${this.prefix}${path}`, body, signal);
  }
}

export function scopedTransport(scopeId: string, parent?: Transport): Descriptor<Transport> {
  return parent
    ? createDescriptor(ScopedTransport, parent, scopeId)
    : createDescriptor(ScopedTransportFactory, scopeId);
}

class ScopedTransportFactory extends ScopedTransport {
  constructor(scopeId: string) {
    super(inject(Transport), scopeId);
  }
}
