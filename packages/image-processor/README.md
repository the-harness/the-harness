```ts
interface ImageNormalizeOptions {
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly maxBytes?: number;
  readonly maxPixels?: number;
  readonly signal?: AbortSignal;
}

interface NormalizedImage {
  readonly data: Buffer;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly originalWidth: number;
  readonly originalHeight: number;
  readonly resized: boolean;
  readonly reencoded: boolean;
}

class ImageProcessorService {
  constructor(concurrency?: number); // 默认基于 sharp 与并发信号量的图片压缩服务
  normalize(
    buffer: Buffer,
    mimeType: string,
    options?: ImageNormalizeOptions,
  ): Promise<NormalizedImage>; // 将图片标准化为模型可用的 sRGB 尺寸与字节预算内的格式
}
```
