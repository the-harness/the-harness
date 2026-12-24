```ts
class DeepSeekAsrService {
  readonly options: DeepSeekToolsOptions;
  constructor(options?: DeepSeekToolsOptions);
  transcribe(request: DeepSeekAsrRequest): Promise<DeepSeekAsrResult>; // calls POST /v1/tools/asr for speech transcription
}
```
