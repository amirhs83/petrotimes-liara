import type { ReactNode } from 'react';
import { isnaDateLine } from '@/lib/post-format';

/** ts-icons glyph (SmartMag icon font, v3.2 codepoints) */
export function Tsi({ code, className = '', label }: { code: string; className?: string; label?: string }) {
  return (
    <i
      className={`pt-icon ${className}`}
      aria-hidden={label ? undefined : true}
      aria-label={label}
    >
      {String.fromCodePoint(parseInt(code, 16))}
    </i>
  );
}

export const Icons = {
  search: 'f002',
  times: 'f00d',
  play: 'f04b',
  angleLeft: 'f104',
  angleRight: 'f105',
  envelopeO: 'f003',
  facebook: 'f09a',
  twitter: 'e90a',
  youtubePlay: 'f16a',
  telegram: 'e903',
  instagram: 'f16d',
  linkedin: 'f0e1',
  pictureO: 'f03e',
} as const;

export type IconName = keyof typeof Icons;

export function Icon({ name, className = '', label }: { name: IconName; className?: string; label?: string }) {
  return <Tsi code={Icons[name]} className={className} label={label} />;
}

/** Minimal outline clock matching ISNA date stamps (12×12). */
export function ClockIcon() {
  return (
    <svg
      className="pt-date-clock"
      viewBox="0 0 24 24"
      width={12}
      height={12}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 14" />
    </svg>
  );
}

/**
 * ISNA-style Persian timestamp ("۱۴۰۵-۰۹-۱۰ ۲۲:۱۶" + right-side clock icon).
 * Splits date and time spans inside RTL inline-flex so time consistently
 * appears on the left, date in the middle, and clock icon on the right.
 */
export function PersianDate({ text, className }: { text: string; className?: string }) {
  const parts = text.trim().split(/\s+/);
  const hasDateAndTime = parts.length === 2;
  return (
    <span className={className ? `pt-fa-date ${className}` : 'pt-fa-date'} dir="rtl">
      <ClockIcon />
      {hasDateAndTime ? (
        <>
          <span className="pt-fa-date-day" dir="ltr">{parts[0]}</span>
          <span className="pt-fa-date-time" dir="ltr">{parts[1]}</span>
        </>
      ) : (
        <span className="pt-fa-date-text">{text}</span>
      )}
    </span>
  );
}

/**
 * Persian Jalali date/time line for TV-section cards (.pt-en-date slot on
 * phones ≤767, keeping exact slot placement while matching ISNA timestamp).
 */
export function EnglishDateLine({ dateText, className = '' }: { dateText: string; className?: string }) {
  const line = isnaDateLine(dateText) ?? (dateText || null);
  if (!line) return null;
  return (
    <p className={`pt-en-date${className ? ` ${className}` : ''}`} dir="rtl">
      <PersianDate text={line} />
    </p>
  );
}

/** category chip (نفت / بین الملل / magazine …) */
export function CategoryChip({ label, href }: { label: string; href: string | null }) {
  const cls = 'pt-cat-chip';
  if (!href) return <span className={cls}>{label}</span>;
  return (
    <a href={href} className={cls} rel="category">
      {label}
    </a>
  );
}

/** meta row: category — date (the — separator is drawn by CSS ::before) */
export function PostMeta({
  category,
  categoryUrl,
  dateText,
  variant = 'light',
  above = false,
}: {
  category: string | null;
  categoryUrl: string | null;
  dateText: string;
  variant?: 'light' | 'dark';
  above?: boolean;
}) {
  const faLine = isnaDateLine(dateText) ?? dateText;
  return (
    <div className={`pt-post-meta ${variant === 'dark' ? 'pt-meta-dark' : ''}`}>
      {above && category ? (
        <div className="meta-above">
          <span className="meta-item cat-labels">
            <CategoryChip label={category} href={categoryUrl} />
          </span>
        </div>
      ) : null}
      <div className="meta-below meta-below-row">
        {category && !above ? (
          <span className="meta-item post-cat">
            <a href={categoryUrl ?? '#'} className="post-cat-link" rel="category">
              {category}
            </a>
          </span>
        ) : null}
        {' '}
        <span className="meta-item date">
          <span className="date-link">
            <time className="post-date">
              <PersianDate text={faLine} />
            </time>
          </span>
        </span>
      </div>
    </div>
  );
}

export function MetaSlot({ children }: { children: ReactNode }) {
  return <div className="meta-below meta-below-row">{children}</div>;
}
