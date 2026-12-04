```ts
class DeepSeekTtsService {
  readonly options: DeepSeekToolsOptions;
  constructor(options?: DeepSeekToolsOptions);
  synthesize(request: DeepSeekTtsRequest): Promise<ReadableStream<Uint8Array>>; // 调用 POST /v1/tools/tts 流式语音合成
}
```
