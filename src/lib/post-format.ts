// Display formatting helpers for posts on the public site (server-side).

export function faDigits(s: string | number): string {
  return String(s).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[+d]);
}

export function faDate(d: Date): string {
  return d.toLocaleDateString("fa-IR");
}

export function faTime(d: Date): string {
  return d.toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
}

export function faDateLong(d: Date): string {
  return d.toLocaleDateString("fa-IR", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/**
 * "NOV 23, 2026 • 02:59 PM" — the Top News English meta line (en-US short
 * month, 12-hour clock, zero-padded hour, • separator). Rendered
 * server-side in the same timezone the Persian faDate/faTime lines use, so
 * both formats always show the identical wall-clock time.
 */
export function enDateLine(d: Date): string {
  const date = d
    .toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    .toUpperCase();
  const time = d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  return `${date} • ${time}`;
}

export function faViews(n: number): string {
  return n.toLocaleString("fa-IR");
}

const FA_TO_EN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const JALALI_MONTH_NAMES = [
  "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
  "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند",
] as const;

function toEnDigits(s: string): string {
  return s.replace(/[۰-۹]/g, (d) => String(FA_TO_EN_DIGITS.indexOf(d)));
}

/**
 * Format a Date into ISNA Jalali timestamp: "۱۴۰۵-۰۹-۱۰ ۲۲:۱۶"
 * (YYYY-MM-DD HH:MM, Persian numerals).
 */
export function isnaDateFromDate(d: Date): string {
  try {
    const parts = new Intl.DateTimeFormat("en-u-ca-persian-nu-latn", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(d);
    const get = (t: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === t)?.value ?? "";
    const y = get("year");
    const m = get("month").padStart(2, "0");
    const day = get("day").padStart(2, "0");
    const rawH = get("hour");
    const h = (rawH === "24" ? "00" : rawH).padStart(2, "0");
    const min = get("minute").padStart(2, "0");
    if (y && m && day && h && min) {
      return faDigits(`${y}-${m}-${day} ${h}:${min}`);
    }
  } catch {
    /* fallback below */
  }
  return faDateLong(d);
}

/**
 * Convert stored Persian dateText ("۲۹ مرداد ۱۴۰۵ - ۱۵:۲۳") into ISNA format
 * "۱۴۰۵-۰۵-۲۹ ۱۵:۲۳". Returns null only if unparseable.
 */
export function isnaDateLine(dateText: string): string | null {
  const clean = toEnDigits(dateText).trim();
  const isoLike = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})$/);
  if (isoLike) {
    return faDigits(
      `${isoLike[1]}-${isoLike[2].padStart(2, "0")}-${isoLike[3].padStart(2, "0")} ${isoLike[4].padStart(2, "0")}:${isoLike[5]}`
    );
  }
  const m = clean.match(
    /(\d{1,2})\s+([\u0600-\u06FF]+)\s+(\d{3,4})\s*-\s*(\d{1,2}):(\d{2})/
  );
  if (!m) return null;
  const jm = JALALI_MONTH_NAMES.indexOf(m[2] as (typeof JALALI_MONTH_NAMES)[number]);
  if (jm < 0) return null;
  const yyyy = m[3];
  const mm = String(jm + 1).padStart(2, "0");
  const dd = m[1].padStart(2, "0");
  const hh = m[4].padStart(2, "0");
  const min = m[5];
  return faDigits(`${yyyy}-${mm}-${dd} ${hh}:${min}`);
}

/** seconds -> "m:ss" in Persian digits */
export function faDuration(seconds: number | null | undefined): string | null {
  if (seconds == null || seconds <= 0) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return faDigits(`${m}:${String(s).padStart(2, "0")}`);
}
