import { NextRequest, NextResponse } from "next/server";
import {
  getNewsroomConfig,
  ingestNewsroomPost,
  newsroomPayloadSchema,
  recordErrorLog,
  recordPingLog,
  verifyNewsroomToken,
} from "@/lib/integrations/newsroom";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/newsroom-webhook — non-sensitive readiness probe.
 */
export async function GET() {
  const cfg = getNewsroomConfig();
  return NextResponse.json({
    ok: true,
    service: "petrotimes-newsroom-webhook",
    configured: Boolean(cfg.token),
  });
}

/**
 * POST /api/newsroom-webhook — receives ping tests and published articles
 * from CatchNews Editorial Newsroom.
 *
 * Authentication: Authorization: Bearer <token> or X-Newsroom-Token: <token>
 */
export async function POST(req: NextRequest) {
  const cfg = getNewsroomConfig();
  if (!cfg.token) {
    return NextResponse.json(
      { ok: false, error: "توکن وب‌هوک روی سرور تنظیم نشده است" },
      { status: 503 }
    );
  }

  if (!verifyNewsroomToken(req)) {
    return NextResponse.json(
      { ok: false, error: "توکن احراز هویت نامعتبر است" },
      { status: 401 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "بدنه JSON نامعتبر است" },
      { status: 400 }
    );
  }

  if (
    body &&
    typeof body === "object" &&
    "ping" in body &&
    Boolean((body as { ping?: unknown }).ping)
  ) {
    recordPingLog("webhook");
    return NextResponse.json({
      ok: true,
      pong: true,
      service: "petrotimes-newsroom-webhook",
      timestamp: new Date().toISOString(),
    });
  }

  const parsed = newsroomPayloadSchema.safeParse(body);
  if (!parsed.success) {
    const firstMsg = parsed.error.issues[0]?.message ?? "ساختار داده خبر نامعتبر است";
    return NextResponse.json(
      {
        ok: false,
        error: firstMsg,
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 }
    );
  }

  const payload = parsed.data;
  const newsroomId = payload.meta?.newsroom_id ?? null;

  try {
    const headerBaseUrl = req.headers.get("x-newsroom-base-url")?.trim() || null;
    const result = await ingestNewsroomPost(payload, {
      source: "webhook",
      baseUrlOverride: headerBaseUrl,
    });

    return NextResponse.json(
      {
        ok: true,
        duplicate: result.duplicate,
        post_id: result.postId,
        id: result.postId,
        slug: result.slug,
        status: result.status,
        url: result.url,
        category: {
          id: result.category.id,
          name: result.category.name,
          slug: result.category.slug,
        },
        has_image: result.hasImage,
        ...(result.warnings.length ? { warnings: result.warnings } : {}),
      },
      { status: result.duplicate ? 200 : 201 }
    );
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "خطا در ثبت خبر دریافتی";
    console.error("[api/newsroom-webhook] ingest error:", err);
    recordErrorLog("webhook", payload.post.title, newsroomId, msg);
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
