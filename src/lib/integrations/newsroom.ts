import crypto from "crypto";
import net from "net";
import sharp from "sharp";
import { z } from "zod";
import { db, withDbRetry } from "@/lib/db";
import { detectFileType, uploadLimits } from "@/lib/file-validation";
import { revalidatePublicSite } from "@/lib/revalidate-site";
import { sanitizePostBody } from "@/lib/sanitize";
import { postUrl, siteUrl } from "@/lib/site";
import { uniqueSlug, uniqueTagSlug } from "@/lib/slug";
import { uploadToStorage } from "@/lib/storage";
import { parseVideoEmbed } from "@/lib/video-embed";

/* ------------------------------------------------------------------ config */

export interface NewsroomWebhookConfig {
  token: string | null;
  tokenSource: "env" | "derived" | "unconfigured";
  baseUrl: string;
  defaultStatus: "PUBLISHED" | "DRAFT";
  defaultCategorySlug: string | null;
}

const TOKEN_DERIVE_CONTEXT = "petrotimes:newsroom-webhook:v1";
const DEFAULT_NEWSROOM_BASE_URL = "http://84.234.31.161";

/**
 * Resolves runtime configuration for receiving & pulling Newsroom posts.
 * Priority for token: NEWSROOM_WEBHOOK_TOKEN env var > HMAC-SHA256 derived
 * from SESSION_SECRET (never exposes SESSION_SECRET itself).
 */
export function getNewsroomConfig(): NewsroomWebhookConfig {
  const envToken = process.env.NEWSROOM_WEBHOOK_TOKEN?.trim() || "";
  const sessionSecret = process.env.SESSION_SECRET?.trim() || "";

  let token: string | null = null;
  let tokenSource: NewsroomWebhookConfig["tokenSource"] = "unconfigured";
  if (envToken) {
    token = envToken;
    tokenSource = "env";
  } else if (sessionSecret) {
    token = crypto
      .createHmac("sha256", sessionSecret)
      .update(TOKEN_DERIVE_CONTEXT)
      .digest("hex");
    tokenSource = "derived";
  }

  const baseUrl =
    process.env.NEWSROOM_BASE_URL?.trim().replace(/\/+$/, "") ||
    DEFAULT_NEWSROOM_BASE_URL;

  const defaultStatus =
    process.env.NEWSROOM_DEFAULT_STATUS?.trim().toUpperCase() === "DRAFT"
      ? "DRAFT"
      : "PUBLISHED";

  const defaultCategorySlug =
    process.env.NEWSROOM_DEFAULT_CATEGORY_SLUG?.trim() || null;

  return { token, tokenSource, baseUrl, defaultStatus, defaultCategorySlug };
}

/** Extracts bearer or X-Newsroom-Token header from incoming webhook requests. */
export function extractWebhookToken(req: Request): string {
  const authHeader = req.headers.get("authorization") ?? "";
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (bearerMatch?.[1]) return bearerMatch[1].trim();
  return (req.headers.get("x-newsroom-token") ?? "").trim();
}

/** Constant-time token verification via SHA-256 digests. */
export function verifyNewsroomToken(req: Request): boolean {
  const cfg = getNewsroomConfig();
  if (!cfg.token) return false;
  const provided = extractWebhookToken(req);
  if (!provided) return false;

  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(cfg.token).digest();
  return crypto.timingSafeEqual(a, b);
}

/* ----------------------------------------------------------- recent log --- */

export interface NewsroomIngestLogEntry {
  at: string;
  source: "webhook" | "pull";
  newsroomId: string | number | null;
  title: string;
  outcome: "created" | "duplicate" | "ping" | "error";
  postId?: string;
  slug?: string;
  category?: string;
  error?: string;
}

const MAX_LOG_ENTRIES = 25;
const MAX_RECENT_IDS = 500;

const globalNewsroomState = globalThis as unknown as {
  __newsroomRecentMap?: Map<string, { postId: string; slug: string }>;
  __newsroomLogs?: NewsroomIngestLogEntry[];
};

const recentByNewsroomId = (globalNewsroomState.__newsroomRecentMap ??= new Map());
const ingestLogs = (globalNewsroomState.__newsroomLogs ??= []);

function pushIngestLog(entry: NewsroomIngestLogEntry) {
  ingestLogs.unshift(entry);
  if (ingestLogs.length > MAX_LOG_ENTRIES) {
    ingestLogs.length = MAX_LOG_ENTRIES;
  }
}

export function getNewsroomIngestLogs(): NewsroomIngestLogEntry[] {
  return [...ingestLogs];
}

function rememberNewsroomId(
  newsroomId: string | number | null | undefined,
  postId: string,
  slug: string
) {
  if (newsroomId === null || newsroomId === undefined || newsroomId === "") {
    return;
  }
  const key = String(newsroomId).trim();
  if (!key) return;
  if (recentByNewsroomId.size >= MAX_RECENT_IDS) {
    const oldestKey = recentByNewsroomId.keys().next().value;
    if (oldestKey) recentByNewsroomId.delete(oldestKey);
  }
  recentByNewsroomId.set(key, { postId, slug });
}

/* ------------------------------------------------------------ validation --- */

const nullableString = z.string().optional().nullable();

export const newsroomPayloadSchema = z.object({
  post: z.object({
    rotitle: nullableString,
    title: z.string().trim().min(1, "تیتر خبر الزامی است"),
    lead: nullableString,
    content_html: nullableString,
    content_text: nullableString,
    excerpt: nullableString,
    category: nullableString,
    tags: z.array(z.string()).optional().default([]),
    seo: z
      .object({
        meta_title: nullableString,
        meta_description: nullableString,
        meta_keywords: z
          .union([z.array(z.string()), z.string()])
          .optional()
          .nullable(),
        focus_keyword: nullableString,
        // Accepted if sent by CatchNews, intentionally never applied to Post.slug
        slug: nullableString,
      })
      .optional()
      .nullable(),
    media: z
      .object({
        image_url: nullableString,
        image_alt: nullableString,
        video_url: nullableString,
      })
      .optional()
      .nullable(),
    source: z
      .object({
        url: nullableString,
        name: nullableString,
        domain: nullableString,
        published_at_utc: nullableString,
        language: nullableString,
      })
      .optional()
      .nullable(),
  }),
  meta: z
    .object({
      generated_by: nullableString,
      newsroom_id: z.union([z.number(), z.string()]).optional().nullable(),
      published_at: nullableString,
      quality_score: z.number().optional().nullable(),
    })
    .optional()
    .nullable(),
});

export type NewsroomPayload = z.infer<typeof newsroomPayloadSchema>;

/* ----------------------------------------------------- category mapping --- */

function normalizeFa(input: string): string {
  return input
    .trim()
    .replace(/[\u200c\u200d\u0640]/g, " ")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * Semantic mapping from CatchNews CATEGORY_SUGGESTIONS to PetroTimes categories.
 * Avoids auto-inserting into `Category` because `getMenu()` renders every row
 * directly into the public header navigation bar.
 */
export const NEWSROOM_CATEGORY_PREFERENCES: Record<string, string[]> = {
  "نفت و گاز": ["نفت و گاز", "نفت", "گاز"],
  "پالایش و پخش": ["پالایش و پخش", "نفت"],
  پتروشیمی: ["پتروشیمی", "نفت"],
  "انرژی های تجدیدپذیر": ["انرژی‌های تجدیدپذیر", "انرژی", "برق و شبکه", "گاز", "نفت"],
  "برق و شبکه": ["برق و شبکه", "گاز", "نفت"],
  "اقتصاد کلان": ["اقتصاد کلان", "بین الملل", "نفت"],
  "بازار سرمایه": ["بازار سرمایه", "بین الملل", "نفت"],
  "سیاست انرژی": ["سیاست انرژی", "بین الملل", "نفت"],
  "سیاست و انرژی": ["سیاست انرژی", "بین الملل", "نفت"],
  "فناوری و نوآوری": ["فناوری و نوآوری", "پتروشیمی", "نفت"],
  "حمل و نقل و سوخت": ["حمل‌ونقل و سوخت", "پالایش و پخش", "نفت"],
  "محیط زیست": ["محیط زیست", "گاز", "نفت"],
  "صنعت و معدن": ["صنعت و معدن", "پتروشیمی", "نفت"],
};

const NORMALIZED_PREFERENCES: Record<string, string[]> = Object.fromEntries(
  Object.entries(NEWSROOM_CATEGORY_PREFERENCES).map(([k, list]) => [
    normalizeFa(k),
    list.map(normalizeFa),
  ])
);

export interface ResolvedCategory {
  id: string;
  name: string;
  slug: string;
  matchType: "exact" | "mapped" | "keyword" | "fallback";
}

/** Resolves an incoming category string to an existing PetroTimes category. */
export async function resolveCategoryForNewsroom(
  rawCategory: string | null | undefined,
  defaultCategorySlug: string | null = getNewsroomConfig().defaultCategorySlug
): Promise<ResolvedCategory> {
  const categories = await withDbRetry(() =>
    db.category.findMany({
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, slug: true },
    })
  );
  if (categories.length === 0) {
    throw new Error("هیچ دسته‌بندی در پایگاه داده پتروتایمز تعریف نشده است");
  }

  const byNormName = new Map(categories.map((c) => [normalizeFa(c.name), c]));
  const byNormSlug = new Map(categories.map((c) => [normalizeFa(c.slug), c]));
  const norm = normalizeFa(rawCategory ?? "");

  if (norm) {
    const exact = byNormName.get(norm) ?? byNormSlug.get(norm);
    if (exact) return { ...exact, matchType: "exact" };

    const preferred = NORMALIZED_PREFERENCES[norm];
    if (preferred) {
      for (const candidate of preferred) {
        const hit = byNormName.get(candidate);
        if (hit) return { ...hit, matchType: "mapped" };
      }
    }

    const keywordRules: [string[], string[]][] = [
      [["پتروشیم", "پلیمر", "اوره", "متانول"], ["پتروشیمی"]],
      [["پالایش", "پخش", "بنزین", "گازوئیل", "فرآورده", "سوخت"], ["پالایش و پخش"]],
      [["گاز", "lng", "میدان گازی", "پارس جنوبی"], ["گاز"]],
      [["اوپک", "صادرات", "بین الملل", "جهان", "برنت", "تحریم", "سیاست", "اقتصاد"], ["بین الملل"]],
      [["نفت", "نفتکش", "اوپک پلاس"], ["نفت"]],
    ];
    for (const [needles, targets] of keywordRules) {
      if (needles.some((n) => norm.includes(normalizeFa(n)))) {
        for (const t of targets) {
          const hit = byNormName.get(normalizeFa(t));
          if (hit) return { ...hit, matchType: "keyword" };
        }
      }
    }
  }

  const fallback =
    (defaultCategorySlug ? byNormSlug.get(normalizeFa(defaultCategorySlug)) : undefined) ??
    byNormSlug.get("naft") ??
    categories[0];

  return { ...fallback, matchType: "fallback" };
}

/* ----------------------------------------------------------- media fetch --- */

const MAX_REMOTE_IMAGE_READ_BYTES = 12 * 1024 * 1024;
const REMOTE_FETCH_TIMEOUT_MS = 12_000;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((x) => Number(x));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isDisallowedHost(hostname: string, explicitlyAllowedHosts: Set<string>): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return true;
  if (explicitlyAllowedHosts.has(host)) return false;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4) return isPrivateIpv4(host);
  if (ipVer === 6) {
    return (
      host === "::1" ||
      host === "::" ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80") ||
      host.startsWith("::ffff:127.") ||
      host.startsWith("::ffff:10.") ||
      host.startsWith("::ffff:169.254.") ||
      host.startsWith("::ffff:192.168.")
    );
  }
  return false;
}

function buildAllowedHosts(baseUrl: string): Set<string> {
  const hosts = new Set<string>();
  try {
    hosts.add(new URL(baseUrl).hostname.toLowerCase());
  } catch {
    // ignore invalid base url
  }
  try {
    hosts.add(new URL(siteUrl).hostname.toLowerCase());
  } catch {
    // ignore invalid site url
  }
  return hosts;
}

export function resolveRemoteMediaUrl(rawUrl: string, baseUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = trimmed.startsWith("/") ? new URL(trimmed, baseUrl) : new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (isDisallowedHost(parsed.hostname, buildAllowedHosts(baseUrl))) {
    return null;
  }
  return parsed;
}

async function fetchRemoteBuffer(target: URL, maxBytes: number): Promise<Buffer> {
  const res = await fetch(target, {
    redirect: "follow",
    headers: { "User-Agent": "PetroTimes-Newsroom-Ingest/1.0" },
    signal: AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`خطا در دانلود فایل (${res.status} ${res.statusText})`);
  }
  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (contentLength > maxBytes) {
    throw new Error("حجم فایل ارسالی بیش از حد مجاز است");
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) throw new Error("فایل دریافت‌شده خالی است");
  if (buf.length > maxBytes) throw new Error("حجم فایل دریافت‌شده بیش از حد مجاز است");
  return buf;
}

function isGifBuffer(buf: Buffer): boolean {
  const header = buf.subarray(0, 6).toString("ascii");
  return header === "GIF87a" || header === "GIF89a";
}

async function normalizeImageBuffer(buf: Buffer): Promise<{
  buffer: Buffer;
  mimeType: string;
  ext: string;
  width: number | null;
  height: number | null;
}> {
  const maxBytes = uploadLimits().image;
  const detected = detectFileType(buf);
  let working = buf;
  let finalType = detected?.kind === "image" ? detected : null;

  // CatchNews accepts .gif or images up to 10MB, whereas PetroTimes accepts jpg/png/webp up to 5MB.
  if (!finalType && isGifBuffer(buf)) {
    working = await sharp(buf).rotate().webp({ quality: 88 }).toBuffer();
    finalType = detectFileType(working);
  }
  if (!finalType || finalType.kind !== "image") {
    throw new Error("فایل تصویر معتبر نیست (فقط jpg/png/webp/gif پشتیبانی می‌شود)");
  }

  if (working.length > maxBytes) {
    working = await sharp(working)
      .rotate()
      .resize({ width: 1600, withoutEnlargement: true })
      .webp({ quality: 84 })
      .toBuffer();
    finalType = detectFileType(working);
    if (!finalType || finalType.kind !== "image" || working.length > maxBytes) {
      throw new Error("حجم تصویر پس از فشرده‌سازی همچنان بیش از سقف مجاز است");
    }
  }

  let width: number | null = null;
  let height: number | null = null;
  try {
    const meta = await sharp(working).metadata();
    width = meta.width ?? null;
    height = meta.height ?? null;
  } catch {
    // dimensions are optional metadata
  }

  return {
    buffer: working,
    mimeType: finalType.mimeType,
    ext: finalType.ext,
    width,
    height,
  };
}

/** Downloads an image from Newsroom/remote URL and saves it as a PetroTimes Media row. */
async function ingestRemoteImage(
  rawUrl: string,
  alt: string,
  baseUrl: string
): Promise<{ id: string; url: string }> {
  const target = resolveRemoteMediaUrl(rawUrl, baseUrl);
  if (!target) {
    throw new Error("آدرس تصویر نامعتبر یا غیرمجاز است");
  }

  const rawBuf = await fetchRemoteBuffer(target, MAX_REMOTE_IMAGE_READ_BYTES);
  const norm = await normalizeImageBuffer(rawBuf);

  const key = `${crypto.randomUUID()}.${norm.ext}`;
  const stored = await uploadToStorage(key, norm.buffer, norm.mimeType);

  const media = await withDbRetry(() =>
    db.media.create({
      data: {
        key,
        url: stored.url,
        provider: stored.provider,
        kind: "image",
        mimeType: norm.mimeType,
        size: norm.buffer.length,
        width: norm.width,
        height: norm.height,
        alt: alt.trim().slice(0, 300),
      },
      select: { id: true, url: true },
    })
  );
  return media;
}

async function resolveNewsroomVideo(
  rawUrl: string | null | undefined,
  alt: string,
  baseUrl: string
): Promise<{ videoType: "NONE" | "UPLOAD" | "APARAT" | "YOUTUBE"; videoUrl: string | null }> {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return { videoType: "NONE", videoUrl: null };

  const embed = parseVideoEmbed(trimmed);
  if (embed?.provider === "aparat") return { videoType: "APARAT", videoUrl: trimmed };
  if (embed?.provider === "youtube") return { videoType: "YOUTUBE", videoUrl: trimmed };

  const target = resolveRemoteMediaUrl(trimmed, baseUrl);
  if (!target) {
    throw new Error("آدرس ویدیو نامعتبر یا غیرمجاز است");
  }

  const isCatchnewsRelative = trimmed.startsWith("/api/newsroom/media/");
  const isCatchnewsHost = (() => {
    try {
      return target.hostname.toLowerCase() === new URL(baseUrl).hostname.toLowerCase();
    } catch {
      return false;
    }
  })();

  // HTTPS CSP blocks http:// playback, so local/http video files must be mirrored to storage.
  if (target.protocol === "http:" || isCatchnewsRelative || isCatchnewsHost) {
    const vidBuf = await fetchRemoteBuffer(target, uploadLimits().video);
    const detected = detectFileType(vidBuf);
    if (!detected || detected.kind !== "video") {
      throw new Error("فرمت فایل ویدیو مجاز نیست (فقط mp4/webm یا لینک آپارات/یوتیوب)");
    }
    const key = `${crypto.randomUUID()}.${detected.ext}`;
    const stored = await uploadToStorage(key, vidBuf, detected.mimeType);
    await withDbRetry(() =>
      db.media.create({
        data: {
          key,
          url: stored.url,
          provider: stored.provider,
          kind: "video",
          mimeType: detected.mimeType,
          size: vidBuf.length,
          width: null,
          height: null,
          alt: alt.trim().slice(0, 300),
        },
      })
    );
    return { videoType: "UPLOAD", videoUrl: stored.url };
  }

  return { videoType: "UPLOAD", videoUrl: target.toString() };
}

/* ----------------------------------------------------- content & upsert --- */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function plainTextToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br/>")}</p>`)
    .join("\n");
}

function normalizeKeywords(input: string[] | string | null | undefined): string | null {
  if (!input) return null;
  const arr = Array.isArray(input)
    ? input
    : input.split(/[,،;؛\n]+/);
  const cleaned = [...new Set(arr.map((s) => s.trim()).filter(Boolean))];
  if (cleaned.length === 0) return null;
  // NewsPage JSON-LD splits metaKeywords on ASCII comma
  const joined = cleaned.join(", ");
  return joined.slice(0, 500);
}

function normalizeTags(rawTags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawTags) {
    const clean = raw.trim().slice(0, 60);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

function parsePublishDate(rawIso: string | null | undefined): Date {
  if (rawIso?.trim()) {
    const ms = Date.parse(rawIso);
    if (!Number.isNaN(ms)) return new Date(ms);
  }
  return new Date();
}

export interface IngestNewsroomOptions {
  source: "webhook" | "pull";
  baseUrlOverride?: string | null;
  statusOverride?: "PUBLISHED" | "DRAFT";
  defaultCategorySlugOverride?: string | null;
}

export interface IngestNewsroomResult {
  duplicate: boolean;
  postId: string;
  slug: string;
  status: "PUBLISHED" | "DRAFT";
  url: string;
  category: ResolvedCategory;
  hasImage: boolean;
  warnings: string[];
}

/**
 * Validates and ingests a CatchNews `PublishPayload` into PetroTimes as a Post.
 * Respects user invariants:
 * - Never consumes incoming `seo.slug` (slug is auto-generated from `title` via uniqueSlug).
 * - Leaves manual PostForm fields (`innerImageId`, `ogImageId`, `placements`, etc.) untouched.
 * - Never auto-creates top-level Category rows so navigation menu stays intact.
 */
function sanitizeBaseUrlOverride(
  override: string | null | undefined,
  fallbackBaseUrl: string
): string {
  const trimmed = override?.trim().replace(/\/+$/, "");
  if (!trimmed) return fallbackBaseUrl;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return fallbackBaseUrl;
    }
    // Untrusted/runtime override cannot target private/local hosts unless identical to server env config
    const fallbackHosts = buildAllowedHosts(fallbackBaseUrl);
    if (isDisallowedHost(parsed.hostname, fallbackHosts)) {
      return fallbackBaseUrl;
    }
    return parsed.origin;
  } catch {
    return fallbackBaseUrl;
  }
}

export async function ingestNewsroomPost(
  payload: NewsroomPayload,
  opts: IngestNewsroomOptions
): Promise<IngestNewsroomResult> {
  const cfg = getNewsroomConfig();
  const baseUrl = sanitizeBaseUrlOverride(opts.baseUrlOverride, cfg.baseUrl);
  const targetStatus = opts.statusOverride ?? cfg.defaultStatus;
  const newsroomId = payload.meta?.newsroom_id ?? null;

  const title = payload.post.title.trim().slice(0, 300);
  const kicker = payload.post.rotitle?.trim().slice(0, 200) || null;
  const lead = (
    payload.post.lead?.trim() ||
    payload.post.excerpt?.trim() ||
    payload.post.content_text?.trim().slice(0, 400) ||
    title
  ).slice(0, 1500);

  // 1) Duplicate guard (in-memory newsroomId + recent exact-title DB check)
  if (newsroomId !== null && newsroomId !== "") {
    const cached = recentByNewsroomId.get(String(newsroomId).trim());
    if (cached) {
      const stillExists = await db.post.findUnique({
        where: { id: cached.postId },
        select: { id: true, slug: true, status: true },
      });
      if (stillExists) {
        const category = await resolveCategoryForNewsroom(
          payload.post.category,
          opts.defaultCategorySlugOverride ?? cfg.defaultCategorySlug
        );
        pushIngestLog({
          at: new Date().toISOString(),
          source: opts.source,
          newsroomId,
          title,
          outcome: "duplicate",
          postId: stillExists.id,
          slug: stillExists.slug,
          category: category.name,
        });
        return {
          duplicate: true,
          postId: stillExists.id,
          slug: stillExists.slug,
          status: stillExists.status === "DRAFT" ? "DRAFT" : "PUBLISHED",
          url: postUrl(stillExists.slug),
          category,
          hasImage: true,
          warnings: [],
        };
      }
      recentByNewsroomId.delete(String(newsroomId).trim());
    }
  }

  const fourteenDaysAgo = new Date(Date.now() - 14 * 86_400_000);
  const recentDuplicate = await db.post.findFirst({
    where: {
      title,
      createdAt: { gte: fourteenDaysAgo },
    },
    select: { id: true, slug: true, status: true, homeImageId: true },
  });
  if (recentDuplicate) {
    rememberNewsroomId(newsroomId, recentDuplicate.id, recentDuplicate.slug);
    const category = await resolveCategoryForNewsroom(
      payload.post.category,
      opts.defaultCategorySlugOverride ?? cfg.defaultCategorySlug
    );
    pushIngestLog({
      at: new Date().toISOString(),
      source: opts.source,
      newsroomId,
      title,
      outcome: "duplicate",
      postId: recentDuplicate.id,
      slug: recentDuplicate.slug,
      category: category.name,
    });
    return {
      duplicate: true,
      postId: recentDuplicate.id,
      slug: recentDuplicate.slug,
      status: recentDuplicate.status === "DRAFT" ? "DRAFT" : "PUBLISHED",
      url: postUrl(recentDuplicate.slug),
      category,
      hasImage: Boolean(recentDuplicate.homeImageId),
      warnings: [],
    };
  }

  // 2) Body HTML sanitization
  const rawHtml =
    payload.post.content_html?.trim() ||
    plainTextToHtml(payload.post.content_text ?? "");
  const cleanBody = sanitizePostBody(rawHtml).trim();
  if (!cleanBody) {
    throw new Error("متن (بدنه) خبر خالی یا نامعتبر است");
  }

  // 3) Category resolution & Slug auto-generation strictly from title
  const category = await resolveCategoryForNewsroom(
    payload.post.category,
    opts.defaultCategorySlugOverride ?? cfg.defaultCategorySlug
  );
  const slug = await uniqueSlug(title);

  // 4) Media ingestion (Parspack S3 / local storage + video handling)
  const warnings: string[] = [];
  const imageAlt =
    payload.post.media?.image_alt?.trim().slice(0, 300) || title;
  const rawImageUrl = payload.post.media?.image_url?.trim() || "";
  let media: { id: string; url: string } | null = null;
  if (rawImageUrl) {
    media = await ingestRemoteImage(rawImageUrl, imageAlt, baseUrl);
  } else {
    warnings.push("تصویر شاخص ارسال نشد — پست بدون تصویر اصلی ثبت شد");
  }

  const video = await resolveNewsroomVideo(
    payload.post.media?.video_url,
    title,
    baseUrl
  );

  // 5) Tags & SEO metadata
  const tags = normalizeTags(payload.post.tags ?? []);
  const metaTitle = payload.post.seo?.meta_title?.trim().slice(0, 300) || null;
  const metaDescription =
    payload.post.seo?.meta_description?.trim().slice(0, 500) || null;
  const metaKeywords = normalizeKeywords(payload.post.seo?.meta_keywords);
  const publishedAt = parsePublishDate(payload.meta?.published_at);

  // 6) Persist transactionally (matching POST /api/admin/posts invariants)
  const created = await withDbRetry(() =>
    db.$transaction(async (tx) => {
      const tagIds: string[] = [];
      for (const name of tags) {
        const tag = await tx.tag.upsert({
          where: { name },
          update: {},
          create: { name, slug: await uniqueTagSlug(tx, name) },
        });
        tagIds.push(tag.id);
      }

      return tx.post.create({
        data: {
          slug,
          kicker,
          title,
          lead,
          body: cleanBody,
          hasOwnPage: true,
          status: targetStatus,
          publishedAt,
          category: { connect: { id: category.id } },
          categories: { create: [{ categoryId: category.id }] },
          ...(media
            ? {
                homeImage: { connect: { id: media.id } },
                homeImageAlt: imageAlt,
              }
            : {}),
          videoType: video.videoType,
          videoUrl: video.videoUrl,
          metaTitle,
          metaDescription,
          metaKeywords,
          tags: { create: tagIds.map((tagId) => ({ tagId })) },
        },
        select: { id: true, slug: true, status: true },
      });
    })
  );

  rememberNewsroomId(newsroomId, created.id, created.slug);
  revalidatePublicSite(created.slug);

  pushIngestLog({
    at: new Date().toISOString(),
    source: opts.source,
    newsroomId,
    title,
    outcome: "created",
    postId: created.id,
    slug: created.slug,
    category: category.name,
  });

  return {
    duplicate: false,
    postId: created.id,
    slug: created.slug,
    status: created.status === "DRAFT" ? "DRAFT" : "PUBLISHED",
    url: postUrl(created.slug),
    category,
    hasImage: Boolean(media),
    warnings,
  };
}

export function recordPingLog(source: "webhook" | "pull") {
  pushIngestLog({
    at: new Date().toISOString(),
    source,
    newsroomId: null,
    title: "تست اتصال (Ping)",
    outcome: "ping",
  });
}

export function recordErrorLog(
  source: "webhook" | "pull",
  title: string,
  newsroomId: string | number | null,
  error: string
) {
  pushIngestLog({
    at: new Date().toISOString(),
    source,
    newsroomId,
    title,
    outcome: "error",
    error,
  });
}

/* ----------------------------------------------------- pull API helper --- */

export interface PullPublishedItem {
  id: number;
  headline: string;
  slug: string;
  published_at: string | null;
  payload: unknown;
}

/** Fetches recently published items from CatchNews Pull API (`/api/newsroom/published`). */
export async function fetchPublishedFromCatchnews(params: {
  baseUrl: string;
  token: string;
  limit?: number;
}): Promise<PullPublishedItem[]> {
  const cleanBase = params.baseUrl.trim().replace(/\/+$/, "");
  const target = new URL("/api/newsroom/published", cleanBase);
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error("آدرس پنل تحریریه باید با http:// یا https:// شروع شود");
  }
  if (isDisallowedHost(target.hostname, new Set())) {
    throw new Error("آدرس پنل تحریریه مجاز نیست");
  }

  target.searchParams.set(
    "limit",
    String(Math.min(Math.max(params.limit ?? 20, 1), 100))
  );

  const res = await fetch(target, {
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${params.token}`,
      "X-Newsroom-Token": params.token,
    },
    signal: AbortSignal.timeout(12_000),
  });

  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    items?: PullPublishedItem[];
  } | null;

  if (!res.ok || !data?.ok) {
    throw new Error(
      data?.error || `پاسخ نامعتبر از سرور تحریریه (${res.status})`
    );
  }
  return Array.isArray(data.items) ? data.items : [];
}
