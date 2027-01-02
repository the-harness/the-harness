```ts
class DeepSeekFileService extends FileService {
  readonly options: DeepSeekFileServiceOptions;
  constructor(options?: DeepSeekFileServiceOptions);
  invalidate(fileId: string): void;
  override upload(request: FileUploadRequest, waitOptions?: WaitReadyOptions): Promise<RemoteFileHandle>; // supports user_data / text_recognition / rich_layout_recognition, SHA-256 cache reuse, and quota eviction
  override get(fileId: string, signal?: AbortSignal): Promise<RemoteFileHandle>;
  override delete(fileId: string, signal?: AbortSignal): Promise<void>;
}
```
