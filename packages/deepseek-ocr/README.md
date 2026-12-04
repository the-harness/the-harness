```ts
class DeepSeekOcrService {
  readonly options: DeepSeekToolsOptions;
  constructor(options?: DeepSeekToolsOptions);
  recognize(request: DeepSeekOcrRequest): Promise<DeepSeekOcrResult>; // 调用 POST /v1/tools/ocr 文档识别
}
```
