import type { Article } from '@/lib/content';
import {
  getOptimizedImageProps,
  HERO_IMAGE_OPTS,
  THUMB_IMAGE_OPTS,
} from '@/lib/image-optimizer';
import { OptimizedImage } from './OptimizedImage';
import { EnglishDateLine, Icon, PostMeta } from './Primitives';

/**
 * Standard small post card — 110px thumb + title/date.
 * Thumb renders on the right (RTL start) exactly like the live DOM order.
 * Title sizes measured on live: 17px/600 (sidebar, playlist, energy subs,
 * footer) and 15px/600 (hero secondary duo cards) — via `size` prop.
 */
export function SmallPostCard({
  article,
  size = 'm',
  playlist = false,
  clamp = true,
  englishDate = false,
  showDate = true,
}: {
  article: Article;
  /** m = 17px (default), s = 15px (hero secondary) */
  size?: 'm' | 's';
  playlist?: boolean;
  /** 2-line clamp (limit-lines) — sidebar/playlist/footer yes, duo cards no */
  clamp?: boolean;
  /** also render the Top News English date line (.pt-en-date, phones ≤767
   *  only via CSS) — TV playlist uses it to match the Top News meta; the
   *  meta slot itself always carries the English line (PostMeta) */
  englishDate?: boolean;
  /** show date meta underneath the card title (omitted for TV playlist) */
  showDate?: boolean;
}) {
  const thumbProps = article.image
    ? getOptimizedImageProps(article.image, THUMB_IMAGE_OPTS)
    : null;

  return (
    <article className={`pt-small-post ${size === 's' ? 'pt-t-s' : ''} ${clamp ? 'pt-clamp' : ''}`}>
      <div className="pt-media">
        <a href={article.url} className="pt-media-link" title={article.title} aria-label={article.title}>
          <span className="pt-media-ratio pt-ratio-thumb">
            {thumbProps ? (
              <OptimizedImage
                className="pt-bg-cover"
                src={thumbProps.src}
                srcSet={thumbProps.srcSet}
                sizes={thumbProps.sizes}
                fallbackSrc={thumbProps.fallbackSrc}
                alt=""
                aria-hidden="true"
                loading="lazy"
                decoding="async"
              />
            ) : null}
          </span>
          {playlist ? (
            <span className="pt-thumb-play">
              <Icon name="play" />
            </span>
          ) : null}
        </a>
      </div>
      <div className="pt-content">
        <h4 className="pt-post-title">
          <a href={article.url}>{article.title}</a>
        </h4>
        {showDate ? (
          <PostMeta category={null} categoryUrl={null} dateText={article.dateText} />
        ) : null}
        {showDate && englishDate ? <EnglishDateLine dateText={article.dateText} /> : null}
      </div>
    </article>
  );
}

/**
 * Highlights hero (SmartMag block-highlights): article + empty second loop
 * (26px) + block margin-bottom 55px → widget height includes 81px trailing
 * space, exactly as the live widget box.
 */
export function HighlightsHero({
  article,
  weight = '900',
  className = 'pt-hero-post',
  titleSize,
  kicker = false,
  englishDate = false,
  priority = false,
}: {
  article: Article;
  weight?: string;
  className?: string;
  titleSize?: string;
  /** render the post's روتیتر (kicker) as a gray one-line eyebrow above the
   *  title — the desktop duo hero (mobile/tablet FeaturedNews has its own) */
  kicker?: boolean;
  englishDate?: boolean;
  /** true on homepage desktop duo hero so src/srcSet/sizes match FeaturedNews */
  priority?: boolean;
}) {
  const rawImg = priority
    ? (article.imageFull ?? article.image ?? null)
    : (article.image ?? null);
  const heroProps = rawImg
    ? getOptimizedImageProps(
        rawImg,
        priority
          ? HERO_IMAGE_OPTS
          : { widths: [480, 640, 800, 1024], sizes: '(max-width: 767px) 100vw, 790px' }
      )
    : null;

  return (
    <div className="pt-block-wrap-mb pt-block-mb">
      <article className={`pt-grid-post ${className}`}>
        <div className="pt-media">
          <a href={article.url} className="pt-image-link" title={article.title} aria-label={article.title}>
            <span className="pt-media-ratio pt-ratio-16-9">
              {heroProps ? (
                <OptimizedImage
                  className="pt-bg-cover"
                  src={heroProps.src}
                  srcSet={heroProps.srcSet}
                  sizes={heroProps.sizes}
                  fallbackSrc={heroProps.fallbackSrc}
                  alt=""
                  aria-hidden="true"
                  loading={priority ? 'eager' : 'lazy'}
                  fetchPriority={priority ? 'high' : undefined}
                  decoding="async"
                />
              ) : null}
            </span>
          </a>
        </div>
        <div className="pt-content">
          {kicker && article.eyebrow ? (
            <p className="pt-featured-eyebrow">{article.eyebrow}</p>
          ) : null}
          <h2
            className="pt-post-title"
            style={weight !== '700' ? { fontWeight: weight } : undefined}
          >
            <a href={article.url}>{article.title}</a>
          </h2>
          <PostMeta
            category={article.category}
            categoryUrl={article.categoryUrl}
            dateText={article.dateText}
          />
          {englishDate ? <EnglishDateLine dateText={article.dateText} /> : null}
          {article.excerpt ? (
            <div className="pt-excerpt">
              <p>{article.excerpt}</p>
            </div>
          ) : null}
        </div>
      </article>
      <div className="pt-loop-small-space" aria-hidden="true" />
    </div>
  );
}
