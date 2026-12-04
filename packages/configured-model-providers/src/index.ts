import { ApiKeyAuthService } from "@harness/auth";
import { createDescriptor, CurrentScope, inject, type Scope } from "@harness/di";
import { GeminiModelCatalogService } from "@harness/gemini-model-catalog";
import { LlmProvider, type LlmModelInfo } from "@harness/llm";
import { ModelCatalogService } from "@harness/model-catalog";
import { ModelProviderManager } from "@harness/model-provider";
import { OpenAIModelCatalogService } from "@harness/openai-model-catalog";
import { RpcServerService } from "@harness/rpc";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed, shallowReactive, shallowRef, type ShallowRef } from "reactivity";
import { z } from "zod";
import { catalogUrlFor, normalizeBaseUrl, toConfiguredModel } from "./catalog.ts";
import {
  DiscoverModelsSchema,
  ModelProvidersContract,
  ModelProvidersStateSyncContract,
  ProviderSummarySchema,
  SaveProviderSchema,
  usesAutomaticModelCatalog,
  type ConfiguredModel,
  type DiscoverModels,
  type ProviderProtocol,
  type ProviderSummary,
  type SaveProvider,
} from "./contract.ts";
import { ConfiguredLlmProvider, type RuntimeProvider } from "./llm.ts";

const StoredProviderSchema = ProviderSummarySchema.safeExtend({ apiKey: z.string().optional() });

interface Registration {
  readonly scope: Scope;
  readonly state: ShallowRef<RuntimeProvider | undefined>;
  catalogRequest?: AbortController;
}

export class ConfiguredModelProviders {
  private readonly scope = inject(CurrentScope);
  private readonly manager = inject(ModelProviderManager);
  private readonly sqlite = inject(SqliteService);
  private readonly registered = shallowReactive(new Map<string, Registration>());
  readonly providers = computed<readonly ProviderSummary[]>(() =>
    [...this.registered.values()].flatMap(({ state }) => state.value ? [state.value.summary] : []),
  );

  constructor() {
    this.sqlite.createTable("configured_model_providers", "id TEXT PRIMARY KEY, configuration TEXT NOT NULL");
    for (const { configuration } of this.sqlite.read<{ configuration: string }>(
      "SELECT configuration FROM configured_model_providers ORDER BY rowid",
    )) {
      const { apiKey, ...summary } = StoredProviderSchema.parse(JSON.parse(configuration));
      summary.hasApiKey = Boolean(apiKey);
      this.updateRuntime(this.register(summary.id), { summary, apiKey });
    }
  }

  save(input: SaveProvider): ProviderSummary {
    const { id, name, protocol, baseUrl, catalogUrl, autoDiscover, models, apiKey, revision } = SaveProviderSchema.parse(input);
    if (id.startsWith("remote-host:")) {
      throw new Error("The 'remote-host:' prefix is reserved for host-synced providers.");
    }
    const existing = revision === undefined ? undefined : this.requireProvider(id, revision);
    if (!existing && this.manager.providers.has(id)) {
      throw new Error(`A provider with the ID '${id}' already exists.`);
    }

    const previous = existing?.state.value;
    if (apiKey === undefined && previous?.apiKey &&
        new URL(baseUrl).origin !== new URL(previous.summary.baseUrl).origin) {
      throw new Error("Enter or clear the API key when changing the API host.");
    }
    const nextKey = apiKey === undefined ? previous?.apiKey : apiKey || undefined;
    const summary: ProviderSummary = {
      id,
      name,
      protocol,
      baseUrl: normalizeBaseUrl(baseUrl),
      catalogUrl,
      autoDiscover,
      models,
      revision: crypto.randomUUID(),
      hasApiKey: Boolean(nextKey),
    };
    if (apiKey === undefined && previous?.apiKey && usesAutomaticModelCatalog(summary) &&
        new URL(catalogUrlFor(summary)).origin !== new URL(catalogUrlFor(previous.summary)).origin) {
      throw new Error("Enter or clear the API key when changing the catalog host.");
    }

    const registration = existing ?? this.register(id);
    try {
      this.sqlite.write(() => [[
        `INSERT INTO configured_model_providers (id, configuration) VALUES (?, ?)
          ON CONFLICT (id) DO UPDATE SET configuration = excluded.configuration`,
        id,
        JSON.stringify({ ...summary, apiKey: nextKey }),
      ]]);
    } catch (error) {
      if (!existing) this.unregister(id, registration);
      throw error;
    }
    this.updateRuntime(registration, { summary, apiKey: nextKey });
    return summary;
  }

  remove(id: string, revision: string): void {
    const entry = this.requireProvider(id, revision);
    this.sqlite.write(() => [["DELETE FROM configured_model_providers WHERE id = ?", id]]);
    this.unregister(id, entry);
  }

  async discover(input: DiscoverModels, signal?: AbortSignal) {
    const parsed = DiscoverModelsSchema.parse(input);
    const existing = parsed.existing && this.requireProvider(parsed.existing.id, parsed.existing.revision).state.value;
    const url = catalogUrlFor(parsed);
    if (parsed.apiKey === undefined && existing?.apiKey &&
        new URL(url).origin !== new URL(catalogUrlFor(existing.summary)).origin) {
      throw new Error("Enter an API key to fetch models from the new catalog host.");
    }

    return this.fetchCatalog(url, parsed.protocol, parsed.apiKey ?? existing?.apiKey, signal);
  }

  private async fetchCatalog(url: string, protocol: ProviderProtocol, apiKey?: string, signal?: AbortSignal) {
    const scope = this.scope.createChild();
    try {
      const catalogOptions = {
        url,
        // Some catalogs return additional model metadata for this client.
        headers: { "User-Agent": "deepseek-harness/1.0" },
      };
      scope.provideAll([
        createDescriptor(ApiKeyAuthService, {
          apiKey: apiKey ?? "",
          headerName: protocol === "google-generative-ai" ? "x-goog-api-key" : undefined,
        }),
        protocol === "google-generative-ai"
          ? createDescriptor(GeminiModelCatalogService, catalogOptions)
          : createDescriptor(OpenAIModelCatalogService, catalogOptions),
      ]);
      const timeout = AbortSignal.timeout(20_000);
      const models = await scope.get(ModelCatalogService)
        .refresh(signal ? AbortSignal.any([signal, timeout]) : timeout);
      return models.flatMap((entry) => {
        const model = toConfiguredModel(entry);
        return model ? [model] : [];
      });
    } finally {
      scope.dispose();
    }
  }

  private updateRuntime(entry: Registration, runtime: RuntimeProvider): void {
    const old = entry.state.value;
    entry.catalogRequest?.abort();
    const automatic = usesAutomaticModelCatalog(runtime.summary);
    const url = catalogUrlFor(runtime.summary);
    const catalog = automatic && old?.catalog && old.apiKey === runtime.apiKey &&
      old.summary.baseUrl === runtime.summary.baseUrl && catalogUrlFor(old.summary) === url
      ? old.catalog
      : undefined;
    const state = { ...runtime, catalog };
    entry.state.value = state;
    if (!automatic) return;

    const request = new AbortController();
    entry.catalogRequest = request;
    void this.fetchCatalog(url, runtime.summary.protocol, runtime.apiKey, request.signal).then((models) => {
      if (!request.signal.aborted) entry.state.value = { ...state, catalog: models };
    }, () => {
      // Keep the last usable models. Fetch Models exposes the endpoint error on demand.
    });
  }

  private requireProvider(id: string, revision: string): Registration {
    const entry = this.registered.get(id);
    if (!entry || entry.state.value?.summary.revision !== revision) {
      throw new Error("This provider changed. Reopen it to load the latest settings.");
    }
    return entry;
  }

  private register(id: string): Registration {
    const state = shallowRef<RuntimeProvider>();
    const scope = this.manager.create({ id });
    try {
      scope.provide(LlmProvider, createDescriptor(ConfiguredLlmProvider, state));
    } catch (error) {
      scope.dispose();
      throw error;
    }
    const registration: Registration = { state, scope };
    scope.onDispose(() => registration.catalogRequest?.abort());
    this.registered.set(id, registration);
    return registration;
  }

  exportStoredProviders(): readonly {
    readonly summary: ProviderSummary;
    readonly apiKey?: string;
    readonly catalog?: readonly ConfiguredModel[];
    readonly models: readonly LlmModelInfo[];
  }[] {
    return [...this.registered.values()].flatMap(({ state, scope }) => {
      const value = state.value;
      if (!value) return [];
      const provider = scope.getOptional(LlmProvider);
      return [{
        summary: value.summary,
        apiKey: value.apiKey,
        catalog: value.catalog,
        models: provider?.models ?? [],
      }];
    });
  }

  private unregister(id: string, entry: Registration): void {
    this.registered.delete(id);
    entry.scope.dispose();
  }
}

export function useConfiguredModelProviderHandlers(): void {
  const providers = inject(ConfiguredModelProviders);
  const revision = new SyncedValueHost(computed(() =>
    providers.providers.value.map((provider) => provider.revision).join(","),
  ));
  inject(StateSyncServerService).useHandlers(ModelProvidersStateSyncContract, {
    revision: () => revision,
  });
  inject(RpcServerService).useHandlers(ModelProvidersContract, {
    list: () => providers.providers.value,
    save: (input) => providers.save(input),
    remove(input) {
      const { id, revision } = ModelProvidersContract.endpoints.remove.input.parse(input);
      providers.remove(id, revision);
    },
    discover: (input, { signal }) => providers.discover(input, signal),
  });
}
