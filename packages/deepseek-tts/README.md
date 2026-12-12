```ts
class DeepSeekTtsService {
  readonly options: DeepSeekToolsOptions;
  constructor(options?: DeepSeekToolsOptions);
  synthesize(request: DeepSeekTtsRequest): Promise<ReadableStream<Uint8Array>>; // calls POST /v1/tools/tts for streaming speech synthesis
}
```
