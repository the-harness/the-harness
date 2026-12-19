import { optionalInject } from "@harness/di";
import { TransportClient, type TransportPayload } from "@harness/transport";
import { deserializeValue, serializeValue } from "@harness/variants";
import { effectScope, getCurrentScope, onScopeDispose, type EffectScope } from "reactivity";
import type { StreamApiClient, StreamClient, StreamContract, StreamEndpoints } from "./contract.ts";

interface ClientEntry {
  readonly client: unknown;
  readonly scope: EffectScope;
  refs: number;
}

export class StreamClientService {
  private readonly defaultTransport = optionalInject(TransportClient);
  private readonly entries = new WeakMap<
    TransportClient,
    Map<StreamContract<any> | string, ClientEntry>
  >();
  private readonly scope = effectScope();

  use<T extends StreamEndpoints>(contract: StreamContract<T>): StreamClient<T>;
  use<TApi extends object>(namespace: string): StreamApiClient<TApi>;
  use(contractOrNamespace: StreamContract<any> | string): unknown {
    if (!this.scope.active) throw new Error("StreamClientService is disposed");
    if (!getCurrentScope()?.active) {
      throw new Error("use() requires an active EffectScope");
    }
    let current: TransportClient | undefined;
    try {
      current = optionalInject(TransportClient);
    } catch {
      current = undefined;
    }
    const transport = current ?? this.defaultTransport;
    if (!transport) throw new Error("unknown service 'TransportClient'");
    let byContract = this.entries.get(transport);
    if (!byContract) {
      byContract = new Map();
      this.entries.set(transport, byContract);
    }
    const entry =
      byContract.get(contractOrNamespace) ??
      this.createEntry(transport, byContract, contractOrNamespace);
    entry.refs += 1;
    onScopeDispose(() => {
      entry.refs -= 1;
      if (entry.refs === 0) {
        byContract.delete(contractOrNamespace);
        entry.scope.stop();
      }
    });
    return entry.client;
  }

  private createEntry(
    transport: TransportClient,
    byContract: Map<StreamContract<any> | string, ClientEntry>,
    contractOrNamespace: StreamContract | string,
  ): ClientEntry {
    const scope = this.scope.run(() => effectScope())!;
    const lifetime = new AbortController();
    scope.run(() => onScopeDispose(() => lifetime.abort()));
    if (typeof contractOrNamespace === "string") {
      const methods = new Map<string, (...args: unknown[]) => unknown>();
      const client = new Proxy(
        {},
        {
          get: (_target, prop) => {
            if (typeof prop !== "string") return undefined;
            let fn = methods.get(prop);
            if (!fn) {
              const route = `stream:${contractOrNamespace}.${prop}`;
              fn = async function* (input?: unknown, signal?: AbortSignal) {
                const combined = signal
                  ? AbortSignal.any([lifetime.signal, signal])
                  : lifetime.signal;
                combined.throwIfAborted();
                const body = input === undefined ? undefined : JSON.stringify(serializeValue(input));
                for await (const chunk of transport.stream(route, { body, signal: combined })) {
                  combined.throwIfAborted();
                  if (typeof chunk !== "string") {
                    throw new Error(`Expected JSON string chunk for ${route}`);
                  }
                  yield deserializeValue(JSON.parse(chunk));
                }
                combined.throwIfAborted();
              };
              methods.set(prop, fn);
            }
            return fn;
          },
        },
      );
      const entry: ClientEntry = { client, scope, refs: 0 };
      byContract.set(contractOrNamespace, entry);
      return entry;
    }
    const contract = contractOrNamespace;
    const client: Record<string, unknown> = {};
    for (const [name, endpoint] of Object.entries(contract.endpoints)) {
      const route = `stream:${contract.namespace}.${name}`;
      client[name] = async function* (...args: unknown[]) {
        const input = args[0];
        const binaryInput = endpoint.binaryInput
          ? (args[1] as ReadableStream<Uint8Array>)
          : undefined;
        const signal = (endpoint.binaryInput ? args[2] : args[1]) as AbortSignal | undefined;
        const combined = signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
        combined.throwIfAborted();

        const parsedInput = endpoint.input.parse(input);
        const serializedInput =
          parsedInput === undefined ? undefined : JSON.stringify(serializeValue(parsedInput));

        const body: TransportPayload | undefined = endpoint.binaryInput
          ? binaryInput
          : serializedInput;

        for await (const chunk of transport.stream(route, {
          body,
          input: endpoint.binaryInput ? serializedInput : undefined,
          signal: combined,
        })) {
          combined.throwIfAborted();
          if (typeof chunk !== "string") {
            throw new Error(`Expected JSON string chunk for ${route}`);
          }
          yield endpoint.chunk.parse(deserializeValue(JSON.parse(chunk)));
        }
        combined.throwIfAborted();
      };
    }
    const entry: ClientEntry = { client, scope, refs: 0 };
    byContract.set(contract, entry);
    return entry;
  }
}
