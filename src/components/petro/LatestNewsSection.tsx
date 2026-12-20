import type { Article } from '@/lib/content';
import '@/app/ln-latest-news.css';

/**
 * LATEST NEWS — ln- scoped, surgical copy of the legacy «مهمترین عناوین روز»
 * section (client-approved reconstruction from the 393px reference raster),
 * appended as the LAST content section of the homepage, immediately before
 * the footer.
 *
 * Exactly three intentional deviations from the reference raster (client
 * brief §2): the title box reads "Latest News" (English, isolated LTR span),
 * the header bar background is pure #000000, and the row diamonds are pure
 * #000000. The client later requested further removals: the red «جدید»
 * badges AND the three quick tabs (قیمت چند؟ / فوتبال / خواندنی‌ها) are
 * GONE — the red title box is now the bar's ONLY element, hugging its
 * RIGHT edge (RTL start) with the exact measured reference insets
 * (right 9-10px, top 19px, bottom 9-10px — NOT centered; the client
 * explicitly reverted an earlier centering attempt). On phones (≤767)
 * the section's page-edge insets are narrowed to the reference's ~10px
 * (measured bar/rows inset L 10-11 / R 9) instead of the shared 19.5px
 * container padding. Everything else — bar/box geometry, alternating
 * white/#EAEAEA rows, typography, spacing — reproduces the measured
 * raster (see ln-latest-news.css header comment).
 *
 * Data: fed from the chronologically newest published posts (`latestHeadlines`,
 * falling back to `footer.latest` in snapshot mode). Rows are real links to
 * the live posts.
 *
 * Isolation: every class is ln- prefixed and every CSS selector is scoped
 * under .ln-latest-news; there are NO ids. ZERO JavaScript — the former
 * client click-guard island (LatestNewsTabs.tsx) was deleted together with
 * the tabs it served, so this is a pure server component. Removing this
 * component + its CSS file + the page.tsx additions restores the page
 * (rollback).
 */
export function LatestNewsSection({ articles }: { articles: Article[] }) {
  const rows = articles.slice(0, 17);
  if (rows.length === 0) return null;

  return (
    <section className="ln-latest-news" aria-label="Latest News">
      <div className="pt-container">
        <div className="ln-inner">
          <header className="ln-head">
            <h2 className="ln-title-box">
              <span className="ln-title-text" dir="ltr">Latest News</span>
            </h2>
          </header>
          <ul className="ln-list">
            {rows.map((a) => (
              <li className="ln-row" key={a.url}>
                <a className="ln-row-link" href={a.url}>
                  <span className="ln-diamond" aria-hidden="true" />
                  <span className="ln-row-text">{a.title}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
