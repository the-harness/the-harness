import { optionalInject } from "@harness/di";
import { TransportClient } from "@harness/transport";
import { effectScope, getCurrentScope, onScopeDispose, type EffectScope } from "reactivity";
import type { StateSyncClient, StateSyncContract, StateSyncEndpoints } from "./contract.ts";

interface ClientEntry {
  readonly client: unknown;
  readonly scope: EffectScope;
  refs: number;
}

export class StateSyncClientService {
  private readonly defaultTransport = optionalInject(TransportClient);
  private readonly entries = new WeakMap<
    TransportClient,
    Map<StateSyncContract<any>, ClientEntry>
  >();
  private readonly scope = effectScope();

  use<T extends StateSyncEndpoints>(contract: StateSyncContract<T>): StateSyncClient<T> {
    if (getCurrentScope() === undefined) {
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
    const entry = byContract.get(contract) ?? this.createEntry(transport, byContract, contract);
    entry.refs += 1;
    onScopeDispose(() => {
      entry.refs -= 1;
      if (entry.refs === 0) {
        entry.scope.stop();
        byContract.delete(contract);
      }
    });
    return entry.client as StateSyncClient<T>;
  }

  private createEntry(
    transport: TransportClient,
    byContract: Map<StateSyncContract<any>, ClientEntry>,
    contract: StateSyncContract,
  ): ClientEntry {
    const scope = this.scope.run(() => effectScope())!;
    const client: Record<string, unknown> = {};
    scope.run(() => {
      for (const [name, endpoint] of Object.entries(contract.endpoints)) {
        client[name] = endpoint.createClient(transport, {
          rpcPath: `rpc:state-sync:${contract.namespace}.${name}`,
          streamPath: `stream:state-sync:${contract.namespace}.${name}`,
        });
      }
    });
    const entry: ClientEntry = { client, scope, refs: 0 };
    byContract.set(contract, entry);
    return entry;
  }
}
