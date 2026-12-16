import type sharp from "sharp";
import { detectFileType, type DetectedFileType } from "@/lib/file-validation";

type SharpFn = typeof sharp;
let cachedSharp: SharpFn | null = null;

async function loadSharp(): Promise<SharpFn> {
  if (!cachedSharp) {
    const mod = (await import("sharp")) as unknown as SharpFn & {
      default?: SharpFn;
    };
    cachedSharp = mod.default ?? mod;
  }
  return cachedSharp;
}

export interface OptimizedUploadResult {
  buffer: Buffer;
  mimeType: string;
  ext: string;
  width: number | null;
  height: number | null;
}

const MAX_UPLOAD_DIMENSION = 1600;
const UPLOAD_WEBP_QUALITY = 84;

/**
 * Downscales large raster images (max 1600px) and converts non-animated
 * uploads to WebP when smaller than the original buffer. Fail-open if sharp
 * cannot re-encode and `forceConvert` is false.
 */
export async function optimizeUploadedImage(
  buffer: Buffer,
  detected: DetectedFileType,
  opts: { forceConvert?: boolean } = {}
): Promise<OptimizedUploadResult> {
  let width: number | null = null;
  let height: number | null = null;
  let pages = 1;
  let format: string | undefined;

  let sharpFn: SharpFn;
  try {
    sharpFn = await loadSharp();
    const meta = await sharpFn(buffer, { limitInputPixels: 40_000_000 }).metadata();
    width = meta.width ?? null;
    height = meta.height ?? null;
    pages = meta.pages ?? 1;
    format = meta.format;
  } catch {
    return {
      buffer,
      mimeType: detected.mimeType,
      ext: detected.ext,
      width,
      height,
    };
  }

  // Skip animated / vector formats
  if (pages > 1 || format === "gif" || format === "svg") {
    return {
      buffer,
      mimeType: detected.mimeType,
      ext: detected.ext,
      width,
      height,
    };
  }

  try {
    const optimizedBuf = await sharpFn(buffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({
        width: MAX_UPLOAD_DIMENSION,
        height: MAX_UPLOAD_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: UPLOAD_WEBP_QUALITY, effort: 4, smartSubsample: true })
      .toBuffer();

    const outType = detectFileType(optimizedBuf);
    const shouldUseOptimized =
      outType &&
      outType.kind === "image" &&
      (opts.forceConvert || optimizedBuf.length < buffer.length);

    if (shouldUseOptimized && outType) {
      const outMeta = await sharpFn(optimizedBuf).metadata().catch(() => null);
      return {
        buffer: optimizedBuf,
        mimeType: outType.mimeType,
        ext: outType.ext,
        width: outMeta?.width ?? width,
        height: outMeta?.height ?? height,
      };
    }
  } catch {
    if (opts.forceConvert) {
      throw new Error("بهینه‌سازی تصویر ناموفق بود");
    }
  }

  return {
    buffer,
    mimeType: detected.mimeType,
    ext: detected.ext,
    width,
    height,
  };
}
