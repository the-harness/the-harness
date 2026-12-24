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
  constructor(concurrency?: number); // sharp-backed image compression service with a concurrency semaphore
  normalize(
    buffer: Buffer,
    mimeType: string,
    options?: ImageNormalizeOptions,
  ): Promise<NormalizedImage>; // normalizes images to sRGB within model-compatible dimensions and byte budgets
}
```
