```ts
abstract class FileService {
  abstract upload(
    request: FileUploadRequest,
    waitOptions?: WaitReadyOptions,
  ): Promise<RemoteFileHandle>;
  abstract get(fileId: string, signal?: AbortSignal): Promise<RemoteFileHandle>;
  abstract delete(fileId: string, signal?: AbortSignal): Promise<void>;
}

class HttpFileService extends FileService {
  readonly options: HttpFileServiceOptions;
  constructor(options: HttpFileServiceOptions);
  override upload(
    request: FileUploadRequest,
    waitOptions?: WaitReadyOptions,
  ): Promise<RemoteFileHandle>; // uploads authenticated via current Scope's AuthService and polls until ready when processing
  override get(fileId: string, signal?: AbortSignal): Promise<RemoteFileHandle>;
  override delete(fileId: string, signal?: AbortSignal): Promise<void>;
}
```
