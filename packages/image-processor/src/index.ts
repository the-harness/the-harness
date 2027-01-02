import type sharp from "sharp";
import type { Metadata } from "sharp";

let sharpModule: typeof sharp | undefined;

async function loadSharp(): Promise<typeof sharp> {
  sharpModule ??= (await import("sharp")).default;
  return sharpModule;
}

export const DEFAULT_IMAGE_MAX_WIDTH = 2000;
export const DEFAULT_IMAGE_MAX_HEIGHT = 2000;
export const DEFAULT_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const DEFAULT_IMAGE_MAX_PIXELS = 64_000_000;

const DEFAULT_CONCURRENCY = 2;
const MAX_CONCURRENCY = 8;
const QUALITY_STEPS = [85, 75, 60] as const;

const SUPPORTED_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export interface ImageNormalizeOptions {
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly maxBytes?: number;
  readonly maxPixels?: number;
  readonly signal?: AbortSignal;
}

export interface NormalizedImage {
  readonly data: Buffer;
  readonly mimeType: string;
  readonly width: number;
  readonly height: number;
  readonly originalWidth: number;
  readonly originalHeight: number;
  readonly resized: boolean;
  readonly reencoded: boolean;
}

class Semaphore {
  private readonly limit: number;
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(limit: number) {
    this.limit = Math.max(1, Math.min(MAX_CONCURRENCY, Math.trunc(limit)));
  }

  async run<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted();
    if (this.active >= this.limit) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          const idx = this.waiters.indexOf(release);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        const release = (): void => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        this.waiters.push(release);
      });
    }
    this.active += 1;
    try {
      signal?.throwIfAborted();
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}

export class ImageProcessorService {
  private readonly limiter: Semaphore;

  constructor(concurrency = DEFAULT_CONCURRENCY) {
    this.limiter = new Semaphore(concurrency);
  }

  async normalize(
    buffer: Buffer,
    mimeType: string,
    options?: ImageNormalizeOptions,
  ): Promise<NormalizedImage> {
    const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!SUPPORTED_MIMES.has(normalizedMime)) {
      throw new Error(`Unsupported image type: ${mimeType || "unknown"}`);
    }
    if (buffer.byteLength === 0) {
      throw new Error("Image file is empty");
    }

    const maxWidth = options?.maxWidth ?? DEFAULT_IMAGE_MAX_WIDTH;
    const maxHeight = options?.maxHeight ?? DEFAULT_IMAGE_MAX_HEIGHT;
    const maxBytes = options?.maxBytes ?? DEFAULT_IMAGE_MAX_BYTES;
    const maxPixels = options?.maxPixels ?? DEFAULT_IMAGE_MAX_PIXELS;

    return this.limiter.run(options?.signal, async () => {
      const sharpFn = await loadSharp();
      const metadata = await sharpFn(buffer, {
        failOn: "error",
        limitInputPixels: maxPixels,
      }).metadata();

      const originalWidth = metadata.width;
      const originalHeight = metadata.height;
      if (!originalWidth || !originalHeight) {
        throw new Error("Image dimensions are unavailable");
      }
      if (originalWidth * originalHeight > maxPixels) {
        throw new Error(`Image pixel count exceeds ${maxPixels}`);
      }

      if (canPassThrough(buffer, normalizedMime, metadata, maxWidth, maxHeight, maxBytes)) {
        return {
          data: buffer,
          mimeType: normalizedMime,
          width: originalWidth,
          height: originalHeight,
          originalWidth,
          originalHeight,
          resized: false,
          reencoded: false,
        };
      }

      options?.signal?.throwIfAborted();

      const needsResize = originalWidth > maxWidth || originalHeight > maxHeight;
      let pipeline = sharpFn(buffer, { failOn: "error", limitInputPixels: maxPixels })
        .rotate()
        .toColourspace("srgb");

      if (needsResize) {
        pipeline = pipeline.resize({
          width: maxWidth,
          height: maxHeight,
          fit: "inside",
          withoutEnlargement: true,
        });
      }

      const targetMime = metadata.hasAlpha ? "image/webp" : "image/jpeg";
      let smallest: { data: Buffer; width: number; height: number } | undefined;

      for (const quality of QUALITY_STEPS) {
        options?.signal?.throwIfAborted();
        const encoded =
          targetMime === "image/webp"
            ? await pipeline.clone().webp({ quality, effort: 0 }).toBuffer({ resolveWithObject: true })
            : await pipeline.clone().jpeg({ quality }).toBuffer({ resolveWithObject: true });

        if (!smallest || encoded.data.byteLength < smallest.data.byteLength) {
          smallest = { data: encoded.data, width: encoded.info.width, height: encoded.info.height };
        }
        if (encoded.data.byteLength <= maxBytes) {
          break;
        }
      }

      if (!smallest) {
        throw new Error("Image encoding produced no output");
      }

      return {
        data: smallest.data,
        mimeType: targetMime,
        width: smallest.width,
        height: smallest.height,
        originalWidth,
        originalHeight,
        resized: smallest.width !== originalWidth || smallest.height !== originalHeight,
        reencoded: true,
      };
    });
  }
}

function canPassThrough(
  buffer: Buffer,
  mimeType: string,
  metadata: Metadata,
  maxWidth: number,
  maxHeight: number,
  maxBytes: number,
): boolean {
  if (mimeType === "image/gif") return false;
  if ((metadata.pages ?? 1) > 1) return false;
  if (
    metadata.exif ||
    metadata.xmp ||
    metadata.iptc ||
    metadata.icc ||
    (metadata.orientation !== undefined && metadata.orientation !== 1)
  ) {
    return false;
  }
  if (metadata.depth !== "uchar" || metadata.space !== "srgb") return false;
  if (buffer.byteLength > maxBytes) return false;
  if (!metadata.width || !metadata.height) return false;
  return metadata.width <= maxWidth && metadata.height <= maxHeight;
}
