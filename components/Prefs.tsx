"use client";
import { LazyMotion, MotionConfig } from "motion/react";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { Key, Lang, Vars } from "@/lib/i18n";
import { LANGS, htmlLang, setCurrentWords, word, type Dict } from "@/lib/words";

interface P {
  lang: Lang;
  t: (k: Key, v?: Vars) => string;
  calm: boolean;
  setCalm: (v: boolean) => void;
  setLang: (l: Lang) => void;
  dark: boolean;
  toggleTheme: () => void;
  lite: boolean;
  fast: boolean;
}

/** Has this phone already finished a split? Then intros are skipped and scenes move quicker. */
function readFast() {
  try {
    return (JSON.parse(localStorage.getItem("kp_finals") || "[]") as string[]).length >= 1;
  } catch {
    return false;
  }
}
const Ctx = createContext<P | null>(null);
export const usePrefs = () => useContext(Ctx)!;

export function Prefs({ lang: initial, dict: initialDict, children }: { lang: Lang; dict: Dict; children: React.ReactNode }) {
  const [lang, setL] = useState<Lang>(initial);
  const [dict, setDict] = useState<Dict>(initialDict);
  useEffect(() => setCurrentWords(dict), [dict]);
  const [calm, setC] = useState(false);
  const [lite, setLite] = useState(false);
  const [fast, setFast] = useState(false);
  const [dark, setDark] = useState(false);
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem("kp_lite");
    } catch {}
    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    setLite(saved === "1" || (typeof mem === "number" && mem <= 2));
    const f = readFast();
    setFast(f);
    document.documentElement.toggleAttribute("data-fast", f);
    const root = document.documentElement;
    setDark(root.dataset.theme ? root.dataset.theme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches);
  }, []);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    let saved: string | null = null;
    try {
      saved = localStorage.getItem("kp_calm");
    } catch {}
    setC(mq.matches || saved === "1");
  }, []);
  // the service worker keeps the bill pages working offline and catches shared bill photos
  useEffect(() => {
    if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw.js").catch(() => {});
    const keep = (e: Event) => {
      e.preventDefault();
      (window as unknown as { __kpInstall?: Event }).__kpInstall = e;
      window.dispatchEvent(new Event("kp-install"));
    };
    window.addEventListener("beforeinstallprompt", keep);
    return () => window.removeEventListener("beforeinstallprompt", keep);
  }, []);
  const setLang = (l: Lang) => {
    document.cookie = `kp_lang=${l}; path=/; max-age=31536000; samesite=lax`;
    // the other language's words come from the server only when asked for
    fetch(`/i18n/${l}`)
      .then((r) => (r.ok ? (r.json() as Promise<Dict>) : Promise.reject()))
      .then((d) => {
        document.documentElement.lang = htmlLang(l);
        document.documentElement.dataset.lang = l;
        setDict(d);
        setL(l);
      })
      .catch(() => window.location.reload());
  };
  const setCalm = (v: boolean) => {
    try {
      localStorage.setItem("kp_calm", v ? "1" : "0");
    } catch {}
    setC(v);
  };
  const toggleTheme = useCallback(() => {
    const root = document.documentElement;
    const isDark = root.dataset.theme ? root.dataset.theme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
    const next = isDark ? "light" : "dark";
    root.dataset.theme = next;
    document.cookie = `kp_theme=${next}; path=/; max-age=31536000; samesite=lax`;
    setDark(!isDark);
  }, []);
  return (
    <Ctx.Provider value={{ lang, t: (k, v) => word(k, v, dict), calm, setCalm, setLang, dark, toggleTheme, lite, fast }}>
      <LazyMotion features={loadMotion}>
        <MotionConfig reducedMotion={calm ? "always" : "never"}>{children}</MotionConfig>
      </LazyMotion>
    </Ctx.Provider>
  );
}

const LANG_NAME: Record<Lang, string> = { en: "English", hi: "हिन्दी", hinglish: "Hinglish" };

/** The language picker everyone already knows: a plain select, always in the header. */
/** Sheets and toasts animate with features fetched after first paint; until then they simply appear. */
const loadMotion = () => import("./motionFeatures").then((r) => r.default);

export function LangSelect({ className = "" }: { className?: string }) {
  const { lang, setLang, t } = usePrefs();
  return (
    <label className={`relative inline-flex shrink-0 items-center ${className}`}>
      <span className="sr-only">{t("settings.lang")}</span>
      {/* below 360px the globe gives its room to the app's name */}
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="pointer-events-none absolute left-2.5 opacity-70 max-[359px]:hidden">
        <circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M1.8 8h12.4M8 1.7c-2 2-2 10.6 0 12.6M8 1.7c2 2 2 10.6 0 12.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      </svg>
      <select value={lang} onChange={(e) => setLang(e.target.value as Lang)} className="field-select tap rounded-full border border-current bg-transparent py-0 pl-8 pr-7 text-sm font-semibold max-[359px]:pl-3">
        {LANGS.map((l) => (
          <option key={l} value={l}>{LANG_NAME[l]}</option>
        ))}
      </select>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="pointer-events-none absolute right-2.5 opacity-70"><path d="m2 3.5 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
    </label>
  );
}

function Toggle({ on, label, sub, onClick }: { on: boolean; label: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={onClick} className="tap flex w-full items-center justify-between gap-3 rounded-lg px-3 py-1.5 text-left hover:bg-[var(--hover)]">
      <span className="min-w-0">
        <span className="block font-semibold">{label}</span>
        <span className="block text-sm text-[var(--muted)]">{sub}</span>
      </span>
      <span className={`flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 ${on ? "bg-[var(--green)]" : "bg-[var(--line-strong)]"}`} aria-hidden="true">
        <span className={`size-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-4" : ""}`} />
      </span>
    </button>
  );
}

/** One menu button: Groups, dark mode and less motion. */
export function SettingsMenu() {
  const { t, calm, setCalm, dark, toggleTheme } = usePrefs();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" aria-expanded={open} aria-haspopup="true" aria-label={t("menu")} onClick={() => setOpen(!open)} className="tap grid place-items-center rounded-full border border-current">
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M3 5h12M3 9h12M3 13h12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
      </button>
      {open && (
        <div className="card absolute right-0 top-full z-50 mt-2 w-[min(18rem,calc(100vw-2rem))] p-2 text-[var(--text)] shadow-xl">
          <Link href="/khata" onClick={() => setOpen(false)} className="tap flex items-center justify-between rounded-lg px-3 font-semibold hover:bg-[var(--hover)]">
            {t("nav.khata")}
            <span className="text-sm font-normal text-[var(--muted)]">{t("nav.khataSub")}</span>
          </Link>
          <Link href="/bills" onClick={() => setOpen(false)} className="tap flex items-center justify-between rounded-lg px-3 font-semibold hover:bg-[var(--hover)]">
            {t("nav.bills")}
            <span className="text-sm font-normal text-[var(--muted)]">{t("nav.billsSub")}</span>
          </Link>
          <Link href="/" onClick={() => setOpen(false)} className="tap flex items-center rounded-lg px-3 font-semibold hover:bg-[var(--hover)]">{t("nav.newBill")}</Link>
          <div className="my-1 border-t border-[var(--line)]" />
          <Toggle on={dark} label={t("theme")} sub={t("theme.sub")} onClick={toggleTheme} />
          <Toggle on={calm} label={t("calm")} sub={t("calm.sub")} onClick={() => setCalm(!calm)} />
        </div>
      )}
    </div>
  );
}
