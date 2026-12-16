/**
 * Pure image optimization URL builder & allowlist helpers (isomorphic — safe in
 * both Server Components and Client Components).
 *
 * Routes allowlisted cloud assets (https://c472808.parspack.net/...) and
 * local raster content images (/images/..., /assets/images/...) through the
 * same-origin HTTP/2+ optimizer at /api/img while leaving unsupported/unknown
 * hosts, data/blob URIs, and SVGs untouched.
 */

export const ALLOWED_IMAGE_WIDTHS = [280, 480, 640, 800, 1024, 1280] as const;
export type AllowedImageWidth = (typeof ALLOWED_IMAGE_WIDTHS)[number];

export const DEFAULT_IMAGE_QUALITY = 78;
export const MIN_IMAGE_QUALITY = 60;
export const MAX_IMAGE_QUALITY = 85;

const LOCAL_OPTIMIZABLE_PREFIXES = ["/images/", "/assets/images/"] as const;
const RASTER_EXT_REGEX = /\.(?:png|jpe?g|webp)$/i;

/** Canonical remote image hostname(s) allowed for /api/img optimization. */
export function getAllowedRemoteHosts(): Set<string> {
  const hosts = new Set<string>(["c472808.parspack.net"]);
  for (const envUrl of [
    process.env.PARSPACK_PUBLIC_URL,
    process.env.PARSPACK_ENDPOINT,
  ]) {
    const trimmed = envUrl?.trim();
    if (!trimmed) continue;
    try {
      const withScheme =
        trimmed.startsWith("http://") || trimmed.startsWith("https://")
          ? trimmed
          : `https://${trimmed}`;
      const host = new URL(withScheme).hostname.toLowerCase();
      if (host === "c472808.parspack.net" || /^[a-z0-9-]+\.parspack\.net$/.test(host)) {
        hosts.add(host);
      }
    } catch {
      // ignore malformed env URL
    }
  }
  return hosts;
}

export function snapImageWidth(requestedWidth: number): AllowedImageWidth {
  for (const w of ALLOWED_IMAGE_WIDTHS) {
    if (w >= requestedWidth) return w;
  }
  return ALLOWED_IMAGE_WIDTHS[ALLOWED_IMAGE_WIDTHS.length - 1];
}

export function clampImageQuality(requestedQuality: number): number {
  const rounded = Math.round(requestedQuality);
  if (rounded < MIN_IMAGE_QUALITY) return MIN_IMAGE_QUALITY;
  if (rounded > MAX_IMAGE_QUALITY) return MAX_IMAGE_QUALITY;
  return rounded;
}

/**
 * Checks if a relative or remote image URL is eligible for optimization via
 * /api/img. Never rewrites SVG, data:, blob:, non-HTTP(S), or non-allowlisted hosts.
 */
export function isOptimizableImageUrl(rawUrl: string | null | undefined): rawUrl is string {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("/api/")
  ) {
    return false;
  }

  // First-party local raster images under /images/ or /assets/images/
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.includes("\\")) return false;
    try {
      const parsedLocal = new URL(trimmed, "https://petrotimes.local");
      if (parsedLocal.origin !== "https://petrotimes.local") return false;
      const pathname = decodeURIComponent(parsedLocal.pathname);
      if (pathname.split("/").some((seg) => seg === ".." || seg === ".")) {
        return false;
      }
      const allowedPrefix = LOCAL_OPTIMIZABLE_PREFIXES.some((p) =>
        pathname.startsWith(p)
      );
      if (!allowedPrefix) return false;
      return RASTER_EXT_REGEX.test(pathname);
    } catch {
      return false;
    }
  }

  // Remote HTTPS asset strictly on the allowlisted ParsPack bucket host
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== "443") return false;
    const host = parsed.hostname.toLowerCase();
    if (!getAllowedRemoteHosts().has(host)) return false;
    const pathname = parsed.pathname.toLowerCase();
    if (pathname.endsWith(".svg")) return false;
    return !pathname.split("/").some((seg) => seg === ".." || seg === ".");
  } catch {
    return false;
  }
}

export function buildOptimizedImageUrl(
  rawUrl: string,
  width: number,
  quality: number = DEFAULT_IMAGE_QUALITY
): string {
  const snapped = snapImageWidth(width);
  const clampedQ = clampImageQuality(quality);
  return `/api/img?url=${encodeURIComponent(rawUrl)}&w=${snapped}&q=${clampedQ}`;
}

export interface OptimizedImageOptions {
  widths: number[];
  sizes: string;
  quality?: number;
}

export interface OptimizedImageProps {
  src: string;
  srcSet?: string;
  sizes?: string;
  fallbackSrc: string;
}

/**
 * Computes responsive `src`, `srcSet`, `sizes`, and `fallbackSrc` for <img>.
 * Guarantees deterministic ordering across SSR and client hydration.
 */
export function getOptimizedImageProps(
  rawUrl: string | null | undefined,
  opts: OptimizedImageOptions
): OptimizedImageProps {
  const trimmed = rawUrl?.trim() ?? "";
  if (!trimmed) {
    return { src: "", fallbackSrc: "" };
  }
  if (!isOptimizableImageUrl(trimmed)) {
    return { src: trimmed, fallbackSrc: trimmed };
  }

  const quality = clampImageQuality(opts.quality ?? DEFAULT_IMAGE_QUALITY);
  const uniqueWidths = Array.from(
    new Set(opts.widths.map((w) => snapImageWidth(w)))
  ).sort((a, b) => a - b);

  if (uniqueWidths.length === 0) {
    uniqueWidths.push(800);
  }

  const srcSet = uniqueWidths
    .map((w) => `${buildOptimizedImageUrl(trimmed, w, quality)} ${w}w`)
    .join(", ");

  // Pick a crisp default `src` (prefer <= 800w when present, else largest)
  const defaultWidth =
    uniqueWidths.find((w) => w >= 800) ?? uniqueWidths[uniqueWidths.length - 1];

  return {
    src: buildOptimizedImageUrl(trimmed, defaultWidth, quality),
    srcSet,
    sizes: opts.sizes,
    fallbackSrc: trimmed,
  };
}

export const HERO_IMAGE_OPTS: OptimizedImageOptions = {
  widths: [480, 640, 800, 1024],
  sizes: "(max-width: 767px) 100vw, (max-width: 1024px) 680px, 790px",
};

export const THUMB_IMAGE_OPTS: OptimizedImageOptions = {
  widths: [280, 480],
  sizes: "(max-width: 640px) 120px, 240px",
};

/**
 * Returns a single optimized URL (e.g., for `<video poster>`), preserving raw
 * URL cleanly if non-optimizable.
 */
export function getOptimizedSingleUrl(
  rawUrl: string | null | undefined,
  width: number = 800,
  quality: number = DEFAULT_IMAGE_QUALITY
): string {
  const trimmed = rawUrl?.trim() ?? "";
  if (!trimmed) return "";
  if (!isOptimizableImageUrl(trimmed)) return trimmed;
  return buildOptimizedImageUrl(trimmed, width, quality);
}
