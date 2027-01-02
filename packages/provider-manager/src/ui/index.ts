import { inject } from "@harness/di";
import type { ModelProviderId } from "@harness/model";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { computed, getCurrentScope, onScopeDispose, shallowReactive, type Component } from "vue";
import {
  ProviderManagerContract,
  ProviderManagerStateSyncContract,
  type ConfiguredModel,
  type ConfiguredProviderInfo,
  type SaveProviderInput,
} from "../contract.ts";

export interface ProviderAdvancedProps {
  readonly type: string;
  readonly config: Record<string, unknown>;
  readonly provider?: ConfiguredProviderInfo;
}

export interface ProviderDiscoverInput {
  readonly type: string;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly config: Record<string, unknown>;
  readonly existing?: { readonly id: ModelProviderId; readonly revision: string };
  readonly signal?: AbortSignal;
}

export interface ProviderUiContribution {
  readonly advanced?: Component<ProviderAdvancedProps>;
  readonly baseUrlPlaceholder?: string;
  readonly baseUrlRequired?: boolean;
  readonly defaultConfig?: Record<string, unknown>;
  readonly discover?: (input: ProviderDiscoverInput) => Promise<ConfiguredModel[]>;
}

export class UiProviderManagerService {
  private readonly rpc = inject(RpcClientService).use(ProviderManagerContract);
  private readonly state = inject(StateSyncClientService).use(ProviderManagerStateSyncContract);
  readonly contributions = shallowReactive(new Map<string, ProviderUiContribution>());
  readonly types = computed(() => this.state.types.value ?? []);
  readonly providers = computed(() => this.state.providers.value ?? []);

  use(type: string, contribution: ProviderUiContribution = {}): void {
    if (getCurrentScope()?.active !== true) {
      throw new Error("use() requires an active EffectScope");
    }
    this.contributions.set(type, contribution);
    onScopeDispose(() => {
      if (this.contributions.get(type) === contribution) this.contributions.delete(type);
    });
  }

  save(input: SaveProviderInput): Promise<ConfiguredProviderInfo> {
    return this.rpc.save(input);
  }

  remove(id: ModelProviderId, revision: string): Promise<void> {
    return this.rpc.remove({ id, revision });
  }
}

export * from "../contract.ts";
