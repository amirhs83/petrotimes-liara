"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Cable,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  AlertCircle,
} from "lucide-react";
import { apiFetch } from "@/lib/csrf-client";
import { Input } from "@/components/ui/input";

interface CategoryItem {
  id: string;
  name: string;
  slug: string;
}

interface CategoryMapRow {
  incoming: string;
  targetName: string;
  targetSlug: string;
  matchType: "exact" | "mapped" | "keyword" | "fallback";
}

interface LogEntry {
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

interface IntegrationInfo {
  configured: boolean;
  token: string | null;
  tokenSource: "env" | "derived" | "unconfigured";
  baseUrl: string;
  defaultStatus: "PUBLISHED" | "DRAFT";
  webhookPath: string;
  categories: CategoryItem[];
  categoryMapPreview: CategoryMapRow[];
  logs: LogEntry[];
}

interface PullListItem {
  id: number;
  headline: string;
  publishedAt: string | null;
  valid: boolean;
  alreadyImported: boolean;
  existingPostId: string | null;
  existingSlug: string | null;
  existingUrl: string | null;
  payload: unknown;
}

const MATCH_LABEL: Record<CategoryMapRow["matchType"], string> = {
  exact: "تطابق دقیق",
  mapped: "نگاشت استاندارد",
  keyword: "تطابق کلیدواژه",
  fallback: "دسته پیش‌فرض",
};

const OUTCOME_META: Record<
  LogEntry["outcome"],
  { label: string; cls: string }
> = {
  created: { label: "ثبت موفق", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  duplicate: { label: "تکراری (جلوگیری شد)", cls: "bg-amber-50 text-amber-700 border-amber-200" },
  ping: { label: "تست اتصال", cls: "bg-sky-50 text-sky-700 border-sky-200" },
  error: { label: "خطا", cls: "bg-red-50 text-red-700 border-red-200" },
};

function formatDateFa(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("fa-IR", {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const subscribeNoop = () => () => {};

export default function NewsroomIntegrationPanel() {
  const [info, setInfo] = useState<IntegrationInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [showToken, setShowToken] = useState(false);
  const [testing, setTesting] = useState(false);

  // Pull Sync states
  const [pullBaseUrl, setPullBaseUrl] = useState("http://84.234.31.161");
  const [pullToken, setPullToken] = useState("");
  const [pullStatus, setPullStatus] = useState<"PUBLISHED" | "DRAFT">("PUBLISHED");
  const [pullCategorySlug, setPullCategorySlug] = useState("");
  const [pullLoading, setPullLoading] = useState(false);
  const [pullItems, setPullItems] = useState<PullListItem[]>([]);
  const [importingId, setImportingId] = useState<number | null>(null);

  const origin = useSyncExternalStore(
    subscribeNoop,
    () => window.location.origin,
    () => ""
  );

  const fetchIntegrationInfo = useCallback(async () => {
    const res = await fetch("/api/admin/integrations/newsroom", {
      cache: "no-store",
    });
    const data = await res.json();
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error ?? "خطا در بارگذاری اطلاعات اتصال");
    }
    return data as IntegrationInfo & { ok: true };
  }, []);

  const applyIntegrationInfo = useCallback(
    (data: IntegrationInfo) => {
      setInfo(data);
      setPullBaseUrl((prev) => prev || data.baseUrl || "http://84.234.31.161");
      setPullStatus(data.defaultStatus ?? "PUBLISHED");
    },
    []
  );

  const loadInfo = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchIntegrationInfo();
      applyIntegrationInfo(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "خطا در بارگذاری");
    } finally {
      setLoading(false);
    }
  }, [applyIntegrationInfo, fetchIntegrationInfo]);

  useEffect(() => {
    let active = true;
    fetchIntegrationInfo()
      .then((data) => {
        if (active) applyIntegrationInfo(data);
      })
      .catch((err) => {
        if (active) {
          toast.error(err instanceof Error ? err.message : "خطا در بارگذاری");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyIntegrationInfo, fetchIntegrationInfo]);

  const webhookUrl = origin
    ? `${origin}${info?.webhookPath ?? "/api/newsroom-webhook"}`
    : info?.webhookPath ?? "/api/newsroom-webhook";

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} کپی شد`);
    } catch {
      toast.error("کپی انجام نشد");
    }
  }

  async function runPingTest() {
    setTesting(true);
    try {
      const res = await apiFetch("/api/admin/integrations/newsroom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_ping" }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error ?? "تست ناموفق بود");
      }
      toast.success(data.message || "درگاه وب‌هوک آماده است");
      if (data.logs) {
        setInfo((prev) => (prev ? { ...prev, logs: data.logs } : prev));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "تست ناموفق بود");
    } finally {
      setTesting(false);
    }
  }

  async function fetchPullList() {
    if (!pullBaseUrl.trim() || !pullToken.trim()) {
      toast.error("آدرس پنل تحریریه و توکن را وارد کنید");
      return;
    }
    setPullLoading(true);
    try {
      const res = await apiFetch("/api/admin/integrations/newsroom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "pull_list",
          baseUrl: pullBaseUrl.trim(),
          token: pullToken.trim(),
          limit: 20,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error ?? "دریافت لیست ناموفق بود");
      }
      setPullItems(data.items ?? []);
      toast.success(`${(data.items ?? []).length} خبر آماده از تحریریه دریافت شد`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "خطا در ارتباط با سرور تحریریه");
    } finally {
      setPullLoading(false);
    }
  }

  async function importPullItem(item: PullListItem) {
    setImportingId(item.id);
    try {
      const res = await apiFetch("/api/admin/integrations/newsroom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "pull_import",
          baseUrl: pullBaseUrl.trim(),
          status: pullStatus,
          categorySlug: pullCategorySlug || null,
          payload: item.payload,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error ?? "درج خبر ناموفق بود");
      }
      const r = data.result;
      if (r.duplicate) {
        toast.info("این خبر قبلاً در سایت ثبت شده بود");
      } else {
        toast.success(
          r.status === "PUBLISHED"
            ? "خبر با موفقیت دریافت و روی سایت منتشر شد"
            : "خبر به صورت پیش‌نویس در پنل ادمین ذخیره شد"
        );
      }
      if (Array.isArray(r.warnings) && r.warnings.length > 0) {
        toast.warning(r.warnings.join(" | "));
      }
      setPullItems((prev) =>
        prev.map((x) =>
          x.id === item.id
            ? {
                ...x,
                alreadyImported: true,
                existingPostId: r.postId,
                existingSlug: r.slug,
                existingUrl: r.url,
              }
            : x
        )
      );
      if (data.logs) {
        setInfo((prev) => (prev ? { ...prev, logs: data.logs } : prev));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "خطا در درج خبر");
    } finally {
      setImportingId(null);
    }
  }

  if (loading && !info) {
    return (
      <div className="flex items-center justify-center py-20 text-zinc-500">
        <Loader2 className="w-6 h-6 animate-spin ml-2" />
        در حال بارگذاری تنظیمات اتصال…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-zinc-900 flex items-center gap-2">
            <Cable className="w-6 h-6 text-petro-brand" />
            اتصال پنل تحریریه (CatchNews)
          </h1>
          <p className="text-sm text-zinc-500 mt-1">
            دریافت مستقیم خبرهای تولیدشده از پنل سرور بدون تغییر در روند ثبت دستی خبر
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={runPingTest}
            disabled={testing || !info?.configured}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {testing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <PlugZap className="w-3.5 h-3.5" />
            )}
            تست آمادگی درگاه
          </button>
          <button
            type="button"
            onClick={loadInfo}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            بروزرسانی
          </button>
        </div>
      </div>

      {/* Safety Invariants Banner */}
      <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 text-xs leading-6 text-emerald-950 flex flex-wrap gap-4">
        <div className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
          تضمین‌های فعال در این درگاه:
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-emerald-900">
          <span>• بخش بارگذاری دستی خبر (`/admin/posts/new`) کاملاً دست‌نخورده است</span>
          <span>• اسلاگ خبر از پنل گرفته نمی‌شود و خودکار از تیتر ساخته می‌شود</span>
          <span>• تصاویر روی فضای ابری پتروتایمز ذخیره می‌شوند</span>
          <span>• منوی بالای سایت با دسته‌های جدید شلوغ نمی‌شود</span>
        </div>
      </div>

      {/* Card 1: Webhook Push */}
      <section className="bg-white border border-zinc-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-zinc-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-petro-brand" />
              روش ۱: ارسال خودکار از پنل سرور (Webhook)
            </h2>
            <p className="text-xs text-zinc-500 mt-0.5">
              این دو مقدار را در پنل تحریریه ← «تنظیمات انتشار» وارد و ذخیره کنید تا با هر بار زدن دکمه «ایجاد پست»، خبر مستقیم داخل سایت بنشیند.
            </p>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full text-[11px] font-medium border ${
              info?.configured
                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                : "bg-red-50 text-red-700 border-red-200"
            }`}
          >
            {info?.configured
              ? info.tokenSource === "env"
                ? "فعال (توکن اختصاصی سرور)"
                : "فعال (توکن امن خودکار)"
              : "تنظیم‌نشده"}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-700">
              آدرس endpoint سایت مقصد (Webhook URL)
            </label>
            <div className="flex gap-2">
              <Input
                value={webhookUrl}
                readOnly
                dir="ltr"
                className="text-left text-xs font-mono bg-zinc-50"
              />
              <button
                type="button"
                onClick={() => copyText(webhookUrl, "آدرس وب‌هوک")}
                className="inline-flex items-center gap-1 px-3 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-700 hover:bg-zinc-50 shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
                کپی
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-700">
              توکن احراز هویت (Bearer Token)
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Input
                  value={info?.token ?? ""}
                  readOnly
                  type={showToken ? "text" : "password"}
                  dir="ltr"
                  className="text-left text-xs font-mono bg-zinc-50 pr-9"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-800"
                  aria-label="نمایش یا مخفی کردن توکن"
                >
                  {showToken ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
              <button
                type="button"
                disabled={!info?.token}
                onClick={() => info?.token && copyText(info.token, "توکن")}
                className="inline-flex items-center gap-1 px-3 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
                کپی
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Card 2: Pull Sync */}
      <section className="bg-white border border-zinc-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-zinc-900 flex items-center gap-2">
              <Download className="w-4 h-4 text-petro-brand" />
              روش ۲: دریافت مستقیم از پنل تحریریه (Pull)
            </h2>
            <p className="text-xs text-zinc-500 mt-0.5">
              اگر زمانی ارسال خودکار وصل نبود، می‌توانید مستقیم خبرهای آماده‌شده را از پنل سرور بخوانید و با یک کلیک درج کنید.
            </p>
          </div>
          {info?.token && (
            <button
              type="button"
              onClick={() => setPullToken(info.token ?? "")}
              className="text-[11px] text-petro-brand-ink hover:underline"
            >
              پر کردن با توکن وب‌هوک بالا
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              آدرس پنل تحریریه
            </label>
            <Input
              value={pullBaseUrl}
              onChange={(e) => setPullBaseUrl(e.target.value)}
              placeholder="http://84.234.31.161"
              dir="ltr"
              className="text-left text-xs"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              توکن ثبت‌شده در پنل سرور
            </label>
            <Input
              value={pullToken}
              onChange={(e) => setPullToken(e.target.value)}
              type="password"
              placeholder="Secret token"
              dir="ltr"
              className="text-left text-xs"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              وضعیت پس از درج
            </label>
            <select
              value={pullStatus}
              onChange={(e) =>
                setPullStatus(e.target.value === "DRAFT" ? "DRAFT" : "PUBLISHED")
              }
              className="h-9 w-full rounded-md border border-zinc-200 bg-white px-2.5 text-xs text-zinc-800"
            >
              <option value="PUBLISHED">منتشرشده روی سایت</option>
              <option value="DRAFT">پیش‌نویس در پنل ادمین</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              دسته جایگزین (در صورت نبود تطابق)
            </label>
            <select
              value={pullCategorySlug}
              onChange={(e) => setPullCategorySlug(e.target.value)}
              className="h-9 w-full rounded-md border border-zinc-200 bg-white px-2.5 text-xs text-zinc-800"
            >
              <option value="">تشخیص خودکار</option>
              {(info?.categories ?? []).map((c) => (
                <option key={c.id} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={fetchPullList}
            disabled={pullLoading}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium bg-petro-brand text-white hover:bg-petro-brand-bright disabled:opacity-50"
          >
            {pullLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            دریافت لیست خبرهای آماده
          </button>
        </div>

        {pullItems.length > 0 && (
          <div className="border border-zinc-200 rounded-lg divide-y divide-zinc-100">
            {pullItems.map((it) => (
              <div
                key={it.id}
                className="p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-600 font-mono text-[11px]">
                      #{it.id}
                    </span>
                    <span className="font-semibold text-zinc-900 truncate">
                      {it.headline || "بدون تیتر"}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-500">
                    انتشار در تحریریه: {formatDateFa(it.publishedAt)}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {it.alreadyImported ? (
                    <>
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3 h-3" />
                        درج‌شده
                      </span>
                      {it.existingPostId && (
                        <Link
                          href={`/admin/posts/${it.existingPostId}/edit`}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 text-[11px] text-zinc-700 hover:bg-zinc-50"
                        >
                          <Pencil className="w-3 h-3" />
                          ویرایش
                        </Link>
                      )}
                      {it.existingSlug && (
                        <Link
                          href={`/news/${encodeURIComponent(it.existingSlug)}`}
                          target="_blank"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-200 text-[11px] text-zinc-700 hover:bg-zinc-50"
                        >
                          <ExternalLink className="w-3 h-3" />
                          مشاهده
                        </Link>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={!it.valid || importingId === it.id}
                      onClick={() => importPullItem(it)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-50"
                    >
                      {importingId === it.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      درج در سایت
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Bottom 2 columns: Category mapping & Recent telemetry */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Category Map */}
        <section className="bg-white border border-zinc-200 rounded-xl p-5 space-y-3">
          <div>
            <h2 className="text-sm font-bold text-zinc-900">
              جدول نگاشت خودکار دسته‌بندی‌ها
            </h2>
            <p className="text-xs text-zinc-500 mt-0.5">
              دسته‌های پنل سرور به دسته‌های فعلی سایت وصل می‌شوند تا ساختار منوی بالای سایت تغییر نکند.
            </p>
          </div>
          <div className="max-h-72 overflow-y-auto border border-zinc-100 rounded-lg divide-y divide-zinc-100 text-xs">
            {(info?.categoryMapPreview ?? []).map((row) => (
              <div
                key={row.incoming}
                className="px-3 py-2 flex items-center justify-between gap-2"
              >
                <span className="text-zinc-700 font-medium">{row.incoming}</span>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-zinc-400">
                    ({MATCH_LABEL[row.matchType]})
                  </span>
                  <span className="px-2 py-0.5 rounded bg-zinc-100 text-zinc-800 font-medium">
                    ← {row.targetName}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Recent Logs */}
        <section className="bg-white border border-zinc-200 rounded-xl p-5 space-y-3">
          <div>
            <h2 className="text-sm font-bold text-zinc-900">
              گزارش آخرین دریافت‌ها (در حافظه فعلی سرور)
            </h2>
            <p className="text-xs text-zinc-500 mt-0.5">
              رویدادهای تست اتصال، ثبت خبر و خطاهای احتمالی در این بخش دیده می‌شوند.
            </p>
          </div>

          {(info?.logs ?? []).length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-400 border border-dashed border-zinc-200 rounded-lg">
              هنوز رویدادی در این نشست ثبت نشده است.
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto border border-zinc-100 rounded-lg divide-y divide-zinc-100 text-xs">
              {(info?.logs ?? []).map((log, i) => {
                const meta = OUTCOME_META[log.outcome];
                return (
                  <div key={`${log.at}-${i}`} className="p-3 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${meta.cls}`}
                      >
                        {meta.label} ({log.source === "webhook" ? "وب‌هوک" : "دستی"})
                      </span>
                      <span className="text-[11px] text-zinc-400">
                        {formatDateFa(log.at)}
                      </span>
                    </div>
                    <div className="font-medium text-zinc-800 line-clamp-1">
                      {log.title}
                    </div>
                    {log.error ? (
                      <div className="text-[11px] text-red-600 flex items-center gap-1">
                        <AlertCircle className="w-3 h-3 shrink-0" />
                        {log.error}
                      </div>
                    ) : log.slug ? (
                      <div className="flex items-center gap-3 text-[11px] text-zinc-500">
                        {log.category && <span>دسته: {log.category}</span>}
                        {log.postId && (
                          <Link
                            href={`/admin/posts/${log.postId}/edit`}
                            className="text-petro-brand-ink hover:underline"
                          >
                            ویرایش در پنل
                          </Link>
                        )}
                        <Link
                          href={`/news/${encodeURIComponent(log.slug)}`}
                          target="_blank"
                          className="text-petro-brand-ink hover:underline"
                        >
                          مشاهده خبر
                        </Link>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
