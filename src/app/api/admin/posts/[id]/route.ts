import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAdmin, isErrorResponse } from "@/lib/security";
import { sanitizePostBody } from "@/lib/sanitize";
import { slugify, uniqueSlug, uniqueTagSlug } from "@/lib/slug";
import {
  dedupePlacements,
  resolveSections,
  findConflicts,
  writePlacements,
  writePendingPlacements,
  decodePlacementRecord,
} from "@/lib/placements";
import { badRequest, validatePostPayload, postDataFromInput } from "@/lib/post-service";
import { revalidatePublicSite } from "@/lib/revalidate-site";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const fullInclude = {
  category: true,
  categories: { include: { category: true } },
  tags: { include: { tag: true } },
  homeImage: true,
  innerImage: true,
  ogImage: true,
  placements: {
    orderBy: { position: "asc" as const },
    include: { section: { select: { key: true, name: true } } },
  },
};

export async function GET(req: Request, { params }: Ctx) {
  const guard = await requireAdmin(req);
  if (isErrorResponse(guard)) return guard.response;

  const { id } = await params;
  const post = await db.post.findUnique({ where: { id }, include: fullInclude });
  if (!post) {
    return NextResponse.json(
      { ok: false, error: "پست یافت نشد" },
      { status: 404 }
    );
  }
  return NextResponse.json({
    ok: true,
    post: {
      ...post,
      placements: post.placements.map(decodePlacementRecord),
    },
  });
}

export async function PUT(req: Request, { params }: Ctx) {
  const guard = await requireAdmin(req);
  if (isErrorResponse(guard)) return guard.response;

  const { id } = await params;
  const existing = await db.post.findUnique({
    where: { id },
    select: { id: true, status: true, publishedAt: true },
  });
  if (!existing) {
    return NextResponse.json(
      { ok: false, error: "پست یافت نشد" },
      { status: 404 }
    );
  }

  const result = await validatePostPayload(req);
  if (result.response) return result.response;
  const input = result.input;

  // When publishing a draft whose submitted timestamp still matches its old
  // draft timestamp (rounded to the minute by datetime-local), record the
  // actual publish moment instead of the draft creation time.
  const submittedPublishedAt = new Date(input.publishedAt);
  const isPublishingDraftWithStaleTime =
    existing.status === "DRAFT" &&
    input.status === "PUBLISHED" &&
    Math.abs(submittedPublishedAt.getTime() - existing.publishedAt.getTime()) < 60_000;
  const effectiveInput = isPublishingDraftWithStaleTime
    ? { ...input, publishedAt: new Date().toISOString() }
    : input;

  const placements = dedupePlacements(effectiveInput.placements);
  const { byKey, unknown } = await resolveSections(placements);
  if (unknown.length) {
    return badRequest(`بخش نامعتبر: ${unknown.join(", ")}`);
  }
  const isDraft = effectiveInput.status === "DRAFT";
  if (!isDraft) {
    const conflicts = await findConflicts(byKey, placements, id);
    if (conflicts.length && effectiveInput.placementsMode === "strict") {
      return NextResponse.json(
        { ok: false, error: "placement_conflict", conflicts },
        { status: 409 }
      );
    }
  }

  const slug = await uniqueSlug(
    effectiveInput.slug?.trim() ? slugify(effectiveInput.slug) : effectiveInput.title,
    id
  );
  const cleanBody = sanitizePostBody(effectiveInput.body);

  const post = await db.$transaction(async (tx) => {
    const tagIds: string[] = [];
    for (const name of effectiveInput.tags) {
      const tag = await tx.tag.upsert({
        where: { name },
        update: {},
        create: { name, slug: await uniqueTagSlug(tx, name) },
      });
      tagIds.push(tag.id);
    }

    const updated = await tx.post.update({
      where: { id },
      data: {
        ...postDataFromInput(effectiveInput, slug, cleanBody, true),
        categories: {
          deleteMany: {},
          create: effectiveInput.categories.map((categoryId) => ({ categoryId })),
        },
        tags: {
          deleteMany: {},
          create: tagIds.map((tagId) => ({ tagId })),
        },
      },
    });
    if (isDraft) {
      await writePendingPlacements(tx, byKey, id, placements);
    } else {
      await writePlacements(tx, byKey, id, placements);
    }
    return updated;
  });

  revalidatePublicSite(post.slug);

  return NextResponse.json({ ok: true, id: post.id, slug: post.slug });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const guard = await requireAdmin(req);
  if (isErrorResponse(guard)) return guard.response;

  const { id } = await params;
  const existing = await db.post.findUnique({ where: { id }, select: { id: true, slug: true } });
  if (!existing) {
    return NextResponse.json(
      { ok: false, error: "پست یافت نشد" },
      { status: 404 }
    );
  }

  // placements + tag links cascade via schema; media library items are kept
  await db.post.delete({ where: { id } });
  revalidatePublicSite(existing.slug);
  return NextResponse.json({ ok: true });
}
