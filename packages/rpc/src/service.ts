import { optionalInject } from "@harness/di";
import { TransportClient, type TransportPayload } from "@harness/transport";
import { deserializeValue, serializeValue } from "@harness/variants";
import { effectScope, getCurrentScope, onScopeDispose, type EffectScope } from "reactivity";
import type { RpcApiClient, RpcClient, RpcContract, RpcEndpoints } from "./contract.ts";

interface ClientEntry {
  readonly client: unknown;
  readonly scope: EffectScope;
  refs: number;
}

export class RpcClientService {
  private readonly defaultTransport = optionalInject(TransportClient);
  private readonly entries = new WeakMap<
    TransportClient,
    Map<RpcContract<any> | string, ClientEntry>
  >();
  private readonly scope = effectScope();

  use<T extends RpcEndpoints>(contract: RpcContract<T>): RpcClient<T>;
  use<TApi extends object>(namespace: string): RpcApiClient<TApi>;
  use(contractOrNamespace: RpcContract<any> | string): unknown {
    if (!this.scope.active) throw new Error("RpcClientService is disposed");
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
    byContract: Map<RpcContract<any> | string, ClientEntry>,
    contractOrNamespace: RpcContract | string,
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
              const route = `rpc:${contractOrNamespace}.${prop}`;
              fn = async (input?: unknown, signal?: AbortSignal) => {
                const combined = signal
                  ? AbortSignal.any([lifetime.signal, signal])
                  : lifetime.signal;
                combined.throwIfAborted();
                const body = input === undefined ? undefined : JSON.stringify(serializeValue(input));
                const result = await transport.call(route, { body, signal: combined });
                combined.throwIfAborted();
                if (result === undefined) return undefined;
                if (typeof result !== "string") {
                  throw new Error(`Expected JSON string response for ${route}`);
                }
                return deserializeValue(JSON.parse(result));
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
      const route = `rpc:${contract.namespace}.${name}`;
      client[name] = async (...args: unknown[]) => {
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
        const result = await transport.call(route, {
          body,
          input: endpoint.binaryInput ? serializedInput : undefined,
          signal: combined,
        });
        combined.throwIfAborted();

        if (endpoint.binaryOutput) {
          if (result instanceof ReadableStream) {
            return result;
          }
          throw new Error(`Expected binary stream response for ${route}`);
        }
        if (result === undefined) {
          return endpoint.output.parse(undefined);
        }
        if (typeof result !== "string") {
          throw new Error(`Expected JSON string response for ${route}`);
        }
        return endpoint.output.parse(deserializeValue(JSON.parse(result)));
      };
    }
    const entry: ClientEntry = { client, scope, refs: 0 };
    byContract.set(contract, entry);
    return entry;
  }
}
