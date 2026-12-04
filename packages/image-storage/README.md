```ts
class ImageStorageService {
  constructor(attachmentsDir?: string);
  save(
    buffer: Buffer,
    mimeType: string,
    filename?: string,
    options?: ImageNormalizeOptions,
  ): Promise<UploadedImageMeta>; // 标准化压缩并按 SHA-256 去重落盘（只读文件）
  filePath(id: string): string | undefined; // 返回只读磁盘路径，文件缺失时返回 undefined
  read(id: string): Promise<{ readonly data: Buffer; readonly mimeType: string } | null>; // 读取图片二进制与 MIME（带 64 MiB LRU 缓存）
  readBase64(id: string): Promise<{ readonly data: string; readonly mimeType: string } | null>; // 读取 base64 编码图片
}

function useImageHandlers(): void; // 注册 ImageRpcContract 的服务端 handler

// @harness/image-storage/contract
const ImageRpcContract: RpcContract<{
  upload: (input: { data: Uint8Array; mimeType: string; filename?: string }) => UploadedImageMeta;
  read: (input: { id: string }) => { data: Uint8Array; mimeType: string } | null;
}>;
```
