```ts
class DeepSeekAsrService {
  readonly options: DeepSeekToolsOptions;
  constructor(options?: DeepSeekToolsOptions);
  transcribe(request: DeepSeekAsrRequest): Promise<DeepSeekAsrResult>; // calls POST /v1/tools/asr for speech transcription
}

class DeepSeekAsrProvider implements AsrProvider {
  readonly id: string;
  readonly label: string;
  constructor(service: DeepSeekAsrService, id?: string);
  transcribe(request: AsrTranscribeRequest): Promise<AsrTranscribeResult>;
}
```
