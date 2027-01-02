```ts
class DeepSeekOcrService {
  readonly options: DeepSeekToolsOptions;
  constructor(options?: DeepSeekToolsOptions);
  recognize(request: DeepSeekOcrRequest): Promise<DeepSeekOcrResult>; // calls POST /v1/tools/ocr for document recognition
}
```
