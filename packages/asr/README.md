```ts
// Extensible interface: registers a speech-to-text backend with AsrService.
interface AsrProvider {
  readonly id: string;
  readonly label: string;
  transcribe(request: AsrTranscribeRequest): Promise<AsrTranscribeResult>;
  createStream?(options?: AsrStreamOptions): AsrStreamSession;
}

class AsrService {
  useProvider(provider: AsrProvider): () => void; // registers an ASR provider in the current EffectScope
  listProviders(): readonly AsrProviderInfo[];
  getDefaultProviderId(): string | undefined;
  transcribe(request: AsrTranscribeRequest & { readonly providerId?: string }): Promise<AsrTranscribeResult>;
  createStream(options?: AsrStreamOptions & { readonly providerId?: string }): AsrStreamSession;
}

const useAsrRpcHandlers: () => void; // @harness/asr/setups: registers AsrRpcContract handlers
class UiAsrService {
  readonly state: Readonly<Ref<UiAsrState>>;
  readonly available: ComputedRef<boolean>;
  amplitude(): number;
  refreshStatus(): Promise<void>;
  start(composer: UiComposerService): Promise<void>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
}
const useAsrComposerSlot: () => void; // @harness/asr/workbench: registers UiAsrService and mic button in ChatComposerToolbarRightSlot
```
