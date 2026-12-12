```ts
class ImageStorageService {
  constructor(attachmentsDir?: string);
  save(
    buffer: Buffer,
    mimeType: string,
    filename?: string,
    options?: ImageNormalizeOptions,
  ): Promise<UploadedImageMeta>; // normalizes, compresses, and persists deduplicated by SHA-256 (read-only file)
  filePath(id: string): string | undefined; // returns the read-only disk path, or undefined if missing
  read(id: string): Promise<{ readonly data: Buffer; readonly mimeType: string } | null>; // reads image binary and MIME (with 64 MiB LRU cache)
  readBase64(id: string): Promise<{ readonly data: string; readonly mimeType: string } | null>; // reads base64-encoded image
}

// @harness/image-storage/setups
function useImageHandlers(): void; // registers server handlers for ImageRpcContract

// @harness/image-storage/contract
const ImageRpcContract: RpcContract<{
  upload: (input: { data: Uint8Array; mimeType: string; filename?: string }) => UploadedImageMeta;
  read: (input: { id: string }) => { data: Uint8Array; mimeType: string } | null;
}>;
```
