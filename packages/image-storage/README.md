```ts
class ImageStorageService {
  constructor(attachmentsDir?: string);
  save(
    buffer: Buffer,
    mimeType: string,
    filename?: string,
    options?: ImageNormalizeOptions,
  ): Promise<UploadedImageMeta>; // normalizes, compresses, and persists deduplicated by SHA-256 (read-only file)
  persistMessage<T extends Message>(message: T): Promise<T>; // persists inline images and returns a reference-only copy
  hydrateMessage<T extends Message>(message: T): Promise<T>; // loads request image copies, replacing missing images with text
  filePath(id: string): string | undefined; // returns the read-only disk path, or undefined if missing
  read(id: string): Promise<{ readonly data: Buffer; readonly mimeType: string } | null>; // reads image binary and MIME (with 64 MiB LRU cache)
  readBase64(id: string): Promise<{ readonly data: string; readonly mimeType: string } | null>; // reads base64-encoded image
}

// @harness/image-storage/setups
function useImageHandlers(): void; // registers server handlers for ImageRpcContract
function useImageStorageRequestHook(): void; // hydrates stored images into each AgentLoop request copy; Context keeps fileId references only

// @harness/image-storage/contract
const ImageRpcContract: RpcContract<{
  upload: (input: { data: Uint8Array; mimeType: string; filename?: string }) => UploadedImageMeta;
  read: (input: { id: string }) => { data: Uint8Array; mimeType: string } | null;
}>;
```
