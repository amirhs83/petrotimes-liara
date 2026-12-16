import { createHash, randomUUID } from "crypto";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import type sharp from "sharp";
import {
  ALLOWED_IMAGE_WIDTHS,
  clampImageQuality,
  DEFAULT_IMAGE_QUALITY,
  getAllowedRemoteHosts,
} from "@/lib/image-optimizer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type SharpFn = typeof sharp;
let sharpModule: SharpFn | null = null;

async function loadSharp(): Promise<SharpFn> {
  if (!sharpModule) {
    const mod = (await import("sharp")) as unknown as SharpFn & {
      default?: SharpFn;
    };
    sharpModule = mod.default ?? mod;
    // Keep libvips memory bounded cleanly on 1–2 GB RAM containers
    sharpModule.cache(false);
    sharpModule.concurrency(1);
  }
  return sharpModule;
}

const ALLOWED_WIDTH_SET = new Set<number>(ALLOWED_IMAGE_WIDTHS);
const UPSTREAM_HEADER_TIMEOUT_MS = 6000;
const UPSTREAM_TOTAL_TIMEOUT_MS = 20_000;
const MAX_UPSTREAM_BYTES = 15 * 1024 * 1024;
const MAX_SHARP_CONCURRENCY = 3;
const MAX_CACHE_BYTES = 500 * 1024 * 1024;
const MAX_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const EVICT_MIN_INTERVAL_MS = 5 * 60 * 1000;
const PUBLIC_ROOT = path.resolve(process.cwd(), "public");
const ALLOWED_LOCAL_DIRS = [
  path.resolve(PUBLIC_ROOT, "images"),
  path.resolve(PUBLIC_ROOT, "assets", "images"),
];

type OutputFormat = "webp" | "jpeg";

interface CacheEntry {
  buffer: Buffer;
  contentType: string;
  etag: string;
}

// Single-flight map so concurrent cold requests for the same (url, w, q, fmt)
// trigger only ONE upstream fetch + ONE sharp resize.
const inFlight = new Map<string, Promise<CacheEntry>>();

// Simple bounded semaphore protecting sharp CPU/RAM under load
let activeTransforms = 0;
const waitQueue: Array<() => void> = [];

async function withTransformSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeTransforms >= MAX_SHARP_CONCURRENCY) {
    await new Promise<void>((resolve) => waitQueue.push(resolve));
  }
  activeTransforms++;
  try {
    return await fn();
  } finally {
    activeTransforms--;
    const next = waitQueue.shift();
    if (next) next();
  }
}

function getCacheDir(): string {
  const configured = process.env.IMG_CACHE_DIR?.trim();
  return configured || path.join(os.tmpdir(), "petro-img-cache");
}

let lastEvictAt = 0;
let evictRunning = false;

async function evictCacheIfNeeded(cacheDir: string): Promise<void> {
  const now = Date.now();
  if (evictRunning || now - lastEvictAt < EVICT_MIN_INTERVAL_MS) return;
  evictRunning = true;
  lastEvictAt = now;

  try {
    const entries = await fs.readdir(cacheDir, { withFileTypes: true });
    const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
    let totalBytes = 0;

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name.endsWith(".tmp")) {
        // Clean stale temp files older than 10 minutes
        const tmpPath = path.join(cacheDir, entry.name);
        try {
          const st = await fs.stat(tmpPath);
          if (now - st.mtimeMs > 10 * 60 * 1000) {
            await fs.unlink(tmpPath).catch(() => {});
          }
        } catch {
          // ignore
        }
        continue;
      }

      const filePath = path.join(cacheDir, entry.name);
      try {
        const st = await fs.stat(filePath);
        if (now - st.mtimeMs > MAX_CACHE_TTL_MS) {
          await fs.unlink(filePath).catch(() => {});
          continue;
        }
        totalBytes += st.size;
        files.push({ path: filePath, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // ignore concurrently removed file
      }
    }

    if (totalBytes > MAX_CACHE_BYTES) {
      files.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const f of files) {
        if (totalBytes <= MAX_CACHE_BYTES) break;
        await fs.unlink(f.path).catch(() => {});
        totalBytes -= f.size;
      }
    }
  } catch {
    // non-fatal cleanup failure
  } finally {
    evictRunning = false;
  }
}

type ValidatedTarget =
  | { ok: true; kind: "remote"; url: string }
  | { ok: true; kind: "local"; publicUrl: string; diskPath: string }
  | { ok: false; status: 400 | 403; error: string };

function validateImageUrl(rawUrl: string): ValidatedTarget {
  if (!rawUrl || rawUrl.length > 2048) {
    return { ok: false, status: 400, error: "Invalid image url parameter" };
  }
  if (/[\x00-\x1f\x7f\\]/.test(rawUrl)) {
    return { ok: false, status: 400, error: "Illegal characters in url" };
  }

  // 1) Local first-party raster images under /images/... or /assets/images/...
  if (rawUrl.startsWith("/")) {
    if (rawUrl.startsWith("//")) {
      return { ok: false, status: 403, error: "Protocol-relative URLs are forbidden" };
    }
    let parsedLocal: URL;
    let decodedPath: string;
    try {
      parsedLocal = new URL(rawUrl, "https://petrotimes.local");
      if (parsedLocal.origin !== "https://petrotimes.local") {
        return { ok: false, status: 403, error: "Invalid local URL origin" };
      }
      decodedPath = decodeURIComponent(parsedLocal.pathname);
    } catch {
      return { ok: false, status: 400, error: "Malformed local image path" };
    }

    if (
      decodedPath.includes("..") ||
      decodedPath.includes("\\") ||
      decodedPath.includes("\0")
    ) {
      return { ok: false, status: 403, error: "Path traversal rejected" };
    }
    if (!/\.(?:png|jpe?g|webp)$/i.test(decodedPath)) {
      return { ok: false, status: 400, error: "Unsupported local image extension" };
    }

    const diskPath = path.resolve(PUBLIC_ROOT, decodedPath.slice(1));
    const insideAllowedDir = ALLOWED_LOCAL_DIRS.some(
      (dir) => diskPath.startsWith(dir + path.sep)
    );
    if (!insideAllowedDir) {
      return { ok: false, status: 403, error: "Local path outside allowed directories" };
    }

    return {
      ok: true,
      kind: "local",
      publicUrl: parsedLocal.pathname,
      diskPath,
    };
  }

  // 2) Remote URL validation (strict SSRF guard)
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, status: 400, error: "Invalid URL syntax" };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, status: 403, error: "Only HTTPS URLs are permitted" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, status: 403, error: "URL credentials are forbidden" };
  }
  if (parsed.port && parsed.port !== "443") {
    return { ok: false, status: 403, error: "Non-standard ports are forbidden" };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!getAllowedRemoteHosts().has(hostname)) {
    return { ok: false, status: 403, error: "Host is not in allowlist" };
  }

  const pathname = parsed.pathname;
  if (pathname.split("/").some((seg) => seg === ".." || seg === ".")) {
    return { ok: false, status: 403, error: "Path traversal rejected" };
  }
  if (pathname.toLowerCase().endsWith(".svg")) {
    return { ok: false, status: 400, error: "SVG optimization is disabled" };
  }

  return { ok: true, kind: "remote", url: parsed.toString() };
}

function parseWidth(rawW: string | null): number | null {
  if (rawW === null || rawW.trim() === "") return 800;
  if (!/^\d+$/.test(rawW.trim())) return null;
  const parsed = Number(rawW.trim());
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  if (ALLOWED_WIDTH_SET.has(parsed)) return parsed;
  // Snap any valid positive integer onto our strict whitelist to prevent cache explosion
  for (const w of ALLOWED_IMAGE_WIDTHS) {
    if (w >= parsed) return w;
  }
  return ALLOWED_IMAGE_WIDTHS[ALLOWED_IMAGE_WIDTHS.length - 1];
}

function parseQuality(rawQ: string | null): number | null {
  if (rawQ === null || rawQ.trim() === "") return DEFAULT_IMAGE_QUALITY;
  if (!/^\d+$/.test(rawQ.trim())) return null;
  const parsed = Number(rawQ.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) return null;
  return clampImageQuality(parsed);
}

function negotiateFormat(acceptHeader: string | null): OutputFormat {
  if (!acceptHeader) return "webp";
  const lower = acceptHeader.toLowerCase();
  if (lower.includes("image/webp") || lower.includes("*/*")) {
    return "webp";
  }
  return "jpeg";
}

async function readUpstreamWithCap(res: Response, maxBytes: number): Promise<Buffer> {
  const declaredLength = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error("Upstream image exceeds max size limit");
  }
  if (!res.body) {
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length === 0 || buf.length > maxBytes) {
      throw new Error("Invalid upstream body size");
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error("Upstream stream exceeded max bytes");
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) throw new Error("Empty upstream body");
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
}

async function loadSourceBuffer(target: Extract<ValidatedTarget, { ok: true }>): Promise<Buffer> {
  if (target.kind === "local") {
    const resolvedReal = await fs.realpath(target.diskPath);
    const stillInside = ALLOWED_LOCAL_DIRS.some((dir) =>
      resolvedReal.startsWith(dir + path.sep)
    );
    if (!stillInside) {
      throw new Error("Symlink escape rejected");
    }
    const stat = await fs.stat(resolvedReal);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_UPSTREAM_BYTES) {
      throw new Error("Invalid local asset");
    }
    return fs.readFile(resolvedReal);
  }

  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), UPSTREAM_HEADER_TIMEOUT_MS);

  try {
    const upstream = await fetch(target.url, {
      redirect: "error",
      headers: {
        "User-Agent": "PetroTimes-ImageOptimizer/1.0",
        Accept: "image/*",
      },
      signal: controller.signal,
    });

    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), UPSTREAM_TOTAL_TIMEOUT_MS);

    if (!upstream.ok) {
      throw new Error(`Upstream returned HTTP ${upstream.status}`);
    }

    const ct = (upstream.headers.get("content-type") ?? "").toLowerCase();
    if (
      ct &&
      !ct.startsWith("image/") &&
      !ct.includes("application/octet-stream")
    ) {
      throw new Error(`Unexpected upstream Content-Type: ${ct}`);
    }
    if (ct.includes("image/svg")) {
      throw new Error("SVG payload rejected");
    }

    return await readUpstreamWithCap(upstream, MAX_UPSTREAM_BYTES);
  } finally {
    clearTimeout(timer);
  }
}

async function generateAndCache(
  target: Extract<ValidatedTarget, { ok: true }>,
  width: number,
  quality: number,
  format: OutputFormat,
  cacheKey: string,
  cachePath: string,
  cacheDir: string
): Promise<CacheEntry> {
  const sourceBuf = await loadSourceBuffer(target);

  const optimizedBuf = await withTransformSlot(async () => {
    const sharpFn = await loadSharp();
    const pipeline = sharpFn(sourceBuf, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({
        width,
        withoutEnlargement: true,
        fit: "inside",
      });

    if (format === "webp") {
      return pipeline
        .webp({
          quality,
          effort: 4,
          smartSubsample: true,
        })
        .toBuffer();
    }

    return pipeline
      .jpeg({
        quality,
        mozjpeg: true,
      })
      .toBuffer();
  });

  const contentType = format === "webp" ? "image/webp" : "image/jpeg";
  const etag = `"${cacheKey}"`;

  // Atomic disk write so concurrent readers never observe a half-written image
  await fs.mkdir(cacheDir, { recursive: true });
  const tmpPath = path.join(cacheDir, `${cacheKey}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(tmpPath, optimizedBuf);
    await fs.rename(tmpPath, cachePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }

  void evictCacheIfNeeded(cacheDir);

  return {
    buffer: optimizedBuf,
    contentType,
    etag,
  };
}

function buildImageResponse(
  entry: CacheEntry,
  cacheStatus: "HIT" | "MISS"
): Response {
  return new Response(new Uint8Array(entry.buffer), {
    status: 200,
    headers: {
      "Content-Type": entry.contentType,
      "Content-Length": String(entry.buffer.length),
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: entry.etag,
      Vary: "Accept",
      "X-Content-Type-Options": "nosniff",
      "X-Img-Cache": cacheStatus,
    },
  });
}

function failOpenRedirect(fallbackUrl: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: fallbackUrl,
      "Cache-Control": "no-store",
      Vary: "Accept",
      "X-Img-Fallback": "fail-open",
    },
  });
}

export async function GET(req: NextRequest) {
  const rawUrl = req.nextUrl.searchParams.get("url")?.trim() ?? "";
  const validated = validateImageUrl(rawUrl);
  if (!validated.ok) {
    return NextResponse.json(
      { ok: false, error: validated.error },
      { status: validated.status }
    );
  }

  const width = parseWidth(req.nextUrl.searchParams.get("w"));
  if (width === null) {
    return NextResponse.json(
      { ok: false, error: "Invalid width parameter" },
      { status: 400 }
    );
  }

  const quality = parseQuality(req.nextUrl.searchParams.get("q"));
  if (quality === null) {
    return NextResponse.json(
      { ok: false, error: "Invalid quality parameter" },
      { status: 400 }
    );
  }

  const format = negotiateFormat(req.headers.get("accept"));
  const canonicalUrl =
    validated.kind === "remote" ? validated.url : validated.publicUrl;
  const cacheKey = createHash("sha256")
    .update(`${canonicalUrl}|w=${width}|q=${quality}|fmt=${format}`)
    .digest("hex");
  const etag = `"${cacheKey}"`;

  const cacheDir = getCacheDir();
  const cachePath = path.join(cacheDir, `${cacheKey}.${format}`);

  // 1) Fast path: serve from bounded disk cache
  try {
    const stat = await fs.stat(cachePath);
    if (stat.isFile() && Date.now() - stat.mtimeMs <= MAX_CACHE_TTL_MS) {
      if (req.headers.get("if-none-match") === etag) {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: etag,
            "Cache-Control": "public, max-age=31536000, immutable",
            Vary: "Accept",
            "X-Img-Cache": "HIT",
          },
        });
      }
      const cachedBuffer = await fs.readFile(cachePath);
      return buildImageResponse(
        {
          buffer: cachedBuffer,
          contentType: format === "webp" ? "image/webp" : "image/jpeg",
          etag,
        },
        "HIT"
      );
    }
  } catch {
    // cache miss — continue to single-flight fetch & transform
  }

  // 2) Single-flight coalesced fetch + sharp transform
  let task = inFlight.get(cacheKey);
  if (!task) {
    task = generateAndCache(
      validated,
      width,
      quality,
      format,
      cacheKey,
      cachePath,
      cacheDir
    ).finally(() => {
      inFlight.delete(cacheKey);
    });
    inFlight.set(cacheKey, task);
  }

  try {
    const result = await task;
    return buildImageResponse(result, "MISS");
  } catch {
    // Fail-open guarantee: upstream error/timeout/corrupt bytes seamlessly redirect to original asset
    return failOpenRedirect(canonicalUrl);
  }
}
