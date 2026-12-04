import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import {
  fetchPublishedFromCatchnews,
  getNewsroomConfig,
  getNewsroomIngestLogs,
  ingestNewsroomPost,
  NEWSROOM_CATEGORY_PREFERENCES,
  newsroomPayloadSchema,
  recordErrorLog,
  recordPingLog,
  resolveCategoryForNewsroom,
} from "@/lib/integrations/newsroom";
import { isErrorResponse, requireAdmin } from "@/lib/security";
import { postUrl } from "@/lib/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pullListSchema = z.object({
  action: z.literal("pull_list"),
  baseUrl: z.string().trim().min(1, "آدرس پنل تحریریه الزامی است"),
  token: z.string().trim().min(1, "توکن پنل تحریریه الزامی است"),
  limit: z.number().int().min(1).max(100).optional(),
});

const pullImportSchema = z.object({
  action: z.literal("pull_import"),
  baseUrl: z.string().trim().optional(),
  status: z.enum(["PUBLISHED", "DRAFT"]).optional(),
  categorySlug: z.string().trim().optional().nullable(),
  payload: newsroomPayloadSchema,
});

const pingSchema = z.object({
  action: z.literal("test_ping"),
});

const adminActionSchema = z.discriminatedUnion("action", [
  pingSchema,
  pullListSchema,
  pullImportSchema,
]);

/**
 * GET /api/admin/integrations/newsroom — returns webhook setup, live category
 * mapping preview and recent ingest telemetry for authenticated admins.
 */
export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (isErrorResponse(guard)) return guard.response;

  const cfg = getNewsroomConfig();
  const categories = await db.category.findMany({
    orderBy: [{ order: "asc" }, { name: "asc" }],
    select: { id: true, name: true, slug: true },
  });

  const sampleIncoming = [
    ...new Set([
      ...categories.map((c) => c.name),
      ...Object.keys(NEWSROOM_CATEGORY_PREFERENCES),
    ]),
  ];
  const categoryMapPreview = await Promise.all(
    sampleIncoming.map(async (incoming) => {
      const resolved = await resolveCategoryForNewsroom(incoming);
      return {
        incoming,
        targetName: resolved.name,
        targetSlug: resolved.slug,
        matchType: resolved.matchType,
      };
    })
  );

  return NextResponse.json({
    ok: true,
    configured: Boolean(cfg.token),
    token: cfg.token,
    tokenSource: cfg.tokenSource,
    baseUrl: cfg.baseUrl,
    defaultStatus: cfg.defaultStatus,
    webhookPath: "/api/newsroom-webhook",
    categories,
    categoryMapPreview,
    logs: getNewsroomIngestLogs(),
  });
}

/**
 * POST /api/admin/integrations/newsroom — executes admin actions:
 * test_ping, pull_list (from CatchNews Pull API), pull_import.
 */
export async function POST(req: Request) {
  const guard = await requireAdmin(req);
  if (isErrorResponse(guard)) return guard.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "بدنه درخواست نامعتبر است" },
      { status: 400 }
    );
  }

  const parsed = adminActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "درخواست نامعتبر است",
      },
      { status: 400 }
    );
  }

  const data = parsed.data;

  if (data.action === "test_ping") {
    const cfg = getNewsroomConfig();
    if (!cfg.token) {
      return NextResponse.json(
        { ok: false, error: "توکن روی سرور تنظیم نشده است" },
        { status: 503 }
      );
    }
    await db.$queryRaw`SELECT 1`;
    recordPingLog("webhook");
    return NextResponse.json({
      ok: true,
      message: "درگاه وب‌هوک و پایگاه داده آماده دریافت خبر هستند",
      logs: getNewsroomIngestLogs(),
    });
  }

  if (data.action === "pull_list") {
    try {
      const rawItems = await fetchPublishedFromCatchnews({
        baseUrl: data.baseUrl,
        token: data.token,
        limit: data.limit ?? 20,
      });

      const titles = rawItems
        .map((it) => {
          const p = newsroomPayloadSchema.safeParse(it.payload);
          return p.success ? p.data.post.title.trim() : it.headline.trim();
        })
        .filter(Boolean);

      const fourteenDaysAgo = new Date(Date.now() - 14 * 86_400_000);
      const existingPosts = titles.length
        ? await db.post.findMany({
            where: {
              title: { in: titles },
              createdAt: { gte: fourteenDaysAgo },
            },
            select: { id: true, title: true, slug: true, status: true },
          })
        : [];
      const existingByTitle = new Map(existingPosts.map((p) => [p.title, p]));

      const items = rawItems.map((it) => {
        const parsedPayload = newsroomPayloadSchema.safeParse(it.payload);
        const title = parsedPayload.success
          ? parsedPayload.data.post.title.trim()
          : it.headline.trim();
        const existing = existingByTitle.get(title);
        return {
          id: it.id,
          headline: title,
          publishedAt: it.published_at,
          valid: parsedPayload.success,
          alreadyImported: Boolean(existing),
          existingPostId: existing?.id ?? null,
          existingSlug: existing?.slug ?? null,
          existingUrl: existing ? postUrl(existing.slug) : null,
          payload: it.payload,
        };
      });

      return NextResponse.json({ ok: true, items });
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : "خطا در ارتباط با پنل تحریریه",
        },
        { status: 502 }
      );
    }
  }

  // action === "pull_import"
  const newsroomId = data.payload.meta?.newsroom_id ?? null;
  try {
    const result = await ingestNewsroomPost(data.payload, {
      source: "pull",
      baseUrlOverride: data.baseUrl,
      statusOverride: data.status ?? "PUBLISHED",
      defaultCategorySlugOverride: data.categorySlug || null,
    });
    return NextResponse.json(
      {
        ok: true,
        result,
        logs: getNewsroomIngestLogs(),
      },
      { status: result.duplicate ? 200 : 201 }
    );
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "خطا در درج خبر در سایت";
    recordErrorLog("pull", data.payload.post.title, newsroomId, msg);
    return NextResponse.json(
      { ok: false, error: msg, logs: getNewsroomIngestLogs() },
      { status: 500 }
    );
  }
}
