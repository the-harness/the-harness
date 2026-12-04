```ts
class DeepSeekFileService extends FileService {
  readonly options: DeepSeekFileServiceOptions;
  constructor(options?: DeepSeekFileServiceOptions);
  invalidate(fileId: string): void;
  override upload(request: FileUploadRequest, waitOptions?: WaitReadyOptions): Promise<RemoteFileHandle>; // 支持 user_data / text_recognition / rich_layout_recognition、SHA-256 缓存复用与配额回收
  override get(fileId: string, signal?: AbortSignal): Promise<RemoteFileHandle>;
  override delete(fileId: string, signal?: AbortSignal): Promise<void>;
}
```
