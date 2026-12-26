import type { Prisma } from "@prisma/client";
import { db } from "./db";
import type { placementInputSchema } from "./validators";
import type { z } from "zod";

export type PlacementInput = z.infer<typeof placementInputSchema>;

/**
 * Draft posts reserve their desired homepage position inside SectionPlacement
 * without touching active slots (1..99) or needing a DB schema migration:
 *   pending position = 1000 + desiredPosition * 100 + seq (0..99)
 * Active placements always satisfy `position < PENDING_POSITION_BASE`.
 */
export const PENDING_POSITION_BASE = 1000;
const PENDING_POSITION_STRIDE = 100;

export function isPendingPosition(position: number): boolean {
  return position >= PENDING_POSITION_BASE;
}

export function decodePlacementPosition(position: number): number {
  if (!isPendingPosition(position)) return position;
  return Math.floor((position - PENDING_POSITION_BASE) / PENDING_POSITION_STRIDE);
}

export function decodePlacementRecord<T extends { position: number }>(pl: T) {
  return {
    ...pl,
    position: decodePlacementPosition(pl.position),
    pending: isPendingPosition(pl.position),
  };
}

export interface PlacementConflict {
  sectionKey: string;
  sectionName: string;
  position: number;
  occupiedById: string;
  occupiedByTitle: string;
}

type Tx = Prisma.TransactionClient;

/** Within one request, the same (section, position) may be sent twice — keep the last. */
export function dedupePlacements(placements: PlacementInput[]): PlacementInput[] {
  const map = new Map<string, PlacementInput>();
  for (const p of placements) map.set(`${p.sectionKey}:${p.position}`, p);
  return [...map.values()];
}

export async function resolveSections(placements: PlacementInput[]) {
  const keys = [...new Set(placements.map((p) => p.sectionKey))];
  const sections = await db.homeSection.findMany({ where: { key: { in: keys } } });
  const byKey = new Map(sections.map((s) => [s.key, s]));
  const unknown = keys.filter((k) => !byKey.has(k));
  return { byKey, unknown };
}

/** Positions already occupied by OTHER posts. */
export async function findConflicts(
  byKey: Map<string, { id: string; key: string; name: string }>,
  placements: PlacementInput[],
  excludePostId?: string
): Promise<PlacementConflict[]> {
  const conflicts: PlacementConflict[] = [];
  for (const p of placements) {
    const section = byKey.get(p.sectionKey);
    if (!section) continue;
    const occupant = await db.sectionPlacement.findFirst({
      where: {
        sectionId: section.id,
        position: p.position,
        ...(excludePostId ? { postId: { not: excludePostId } } : {}),
      },
      include: { post: { select: { id: true, title: true } } },
    });
    if (occupant) {
      conflicts.push({
        sectionKey: section.key,
        sectionName: section.name,
        position: p.position,
        occupiedById: occupant.post.id,
        occupiedByTitle: occupant.post.title,
      });
    }
  }
  return conflicts;
}

/**
 * Replaces a post's placements (inside the caller's transaction).
 * Evicts any other posts sitting on the requested positions (force semantics).
 */
export async function writePlacements(
  tx: Tx,
  byKey: Map<string, { id: string }>,
  postId: string,
  placements: PlacementInput[]
): Promise<void> {
  await tx.sectionPlacement.deleteMany({ where: { postId } });
  if (placements.length === 0) return;

  await tx.sectionPlacement.deleteMany({
    where: {
      OR: placements.map((p) => ({
        sectionId: byKey.get(p.sectionKey)!.id,
        position: p.position,
      })),
    },
  });

  await tx.sectionPlacement.createMany({
    data: placements.map((p) => ({
      postId,
      sectionId: byKey.get(p.sectionKey)!.id,
      position: p.position,
    })),
  });
}

/**
 * Saves a DRAFT post's desired placements in the reserved range (>= 1000) so
 * existing published/active posts in slots 1..99 are never evicted before publish.
 * Also removes any previously held active placement belonging to this post.
 */
export async function writePendingPlacements(
  tx: Tx,
  byKey: Map<string, { id: string }>,
  postId: string,
  placements: PlacementInput[]
): Promise<void> {
  await tx.sectionPlacement.deleteMany({ where: { postId } });
  if (placements.length === 0) return;

  for (const p of placements) {
    const sectionId = byKey.get(p.sectionKey)!.id;
    const rangeStart = PENDING_POSITION_BASE + p.position * PENDING_POSITION_STRIDE;
    const rangeEnd = rangeStart + PENDING_POSITION_STRIDE;
    const existing = await tx.sectionPlacement.findMany({
      where: {
        sectionId,
        position: { gte: rangeStart, lt: rangeEnd },
      },
      select: { position: true },
    });
    const used = new Set(existing.map((r) => r.position));
    let slot = rangeStart;
    while (used.has(slot) && slot < rangeEnd) slot += 1;
    if (slot >= rangeEnd) {
      throw new Error("تعداد پیش‌نویس‌های رزروشده در این جایگاه به سقف مجاز رسیده است");
    }
    await tx.sectionPlacement.create({
      data: { postId, sectionId, position: slot },
    });
  }
}
