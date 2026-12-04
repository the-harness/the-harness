```ts
class DeepSeekAsrService {
  readonly options: DeepSeekToolsOptions;
  constructor(options?: DeepSeekToolsOptions);
  transcribe(request: DeepSeekAsrRequest): Promise<DeepSeekAsrResult>; // 调用 POST /v1/tools/asr 语音转写
}
```
