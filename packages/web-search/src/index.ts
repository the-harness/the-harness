import { optionalInject } from "@harness/di";
import { ModelProviderManager } from "@harness/model-provider";

export interface WebSearchRequest {
  readonly provider?: string;
  readonly query: string;
  readonly signal?: AbortSignal;
}

export interface WebSearchResultItem {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
}

export abstract class WebSearchProvider {
  abstract search(request: WebSearchRequest): Promise<readonly WebSearchResultItem[]>;
}

export class WebSearchService {
  protected readonly providers = optionalInject(ModelProviderManager);
  protected readonly defaultProvider = optionalInject(WebSearchProvider);

  async search(request: WebSearchRequest): Promise<readonly WebSearchResultItem[]> {
    const provider = this.resolveProvider(request.provider);
    return provider.search(request);
  }

  private resolveProvider(providerId?: string): WebSearchProvider {
    if (providerId !== undefined) {
      const scope = this.providers?.providers.get(providerId);
      if (scope === undefined) {
        if (this.defaultProvider !== undefined) {
          return this.defaultProvider;
        }
        throw new Error(`unknown provider '${providerId}'`);
      }
      const provider = scope.getOptional(WebSearchProvider);
      if (provider === undefined) {
        throw new Error(`provider '${providerId}' does not support web search`);
      }
      return provider;
    }

    if (this.defaultProvider !== undefined) {
      return this.defaultProvider;
    }

    for (const scope of this.providers?.providers.values() ?? []) {
      const provider = scope.getOptional(WebSearchProvider);
      if (provider !== undefined) {
        return provider;
      }
    }

    throw new Error("no web search provider available");
  }
}
