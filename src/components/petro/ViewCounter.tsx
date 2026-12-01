'use client';

import { useEffect } from 'react';

/**
 * Background view tracker — records POST /api/view/[slug] once per mount
 * without rendering any visible view count on news pages.
 */
export function ViewCounter({ slug }: { slug: string; initialViews?: number }) {
  useEffect(() => {
    fetch(`/api/view/${encodeURIComponent(slug)}`, { method: 'POST' }).catch(() => {
      /* counter is non-critical — network failures must never surface */
    });
  }, [slug]);

  return null;
}
