"use client";
// The plain building blocks every screen shares: header, step bar, sheet, confirm, snackbar and the person badge.
import { AnimatePresence, m } from "motion/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { PLACEHOLDER, isPlaceholder } from "@/lib/draft";
import { ink } from "./art";
import { LangSelect, SettingsMenu, usePrefs } from "./Prefs";
import { useSheet } from "./useSheet";

const snap = { type: "spring", stiffness: 520, damping: 40 } as const;

/** The first letter as a person sees it: a whole emoji or a whole Devanagari syllable, never half of one. */
export function firstGrapheme(name: string) {
  const s = name.trim();
  if (!s) return "?";
  try {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const it = seg.segment(s)[Symbol.iterator]().next();
    if (!it.done) return it.value.segment.toUpperCase();
  } catch {}
  return (Array.from(s)[0] ?? "?").toUpperCase();
}

/** Badges for a table: one letter each, or two where two people would otherwise share a letter. */
export function badgesFor(people: { id: string; name: string }[]): Record<string, string> {
  // the host's unnamed seat shows as "You", so its letter is Y, whatever older versions stored ("Main")
  people = people.map((p) => (isPlaceholder(p.name) ? { ...p, name: PLACEHOLDER } : p));
  const first = (n: string) => firstGrapheme(n);
  const two = (n: string) => {
    const words = n.trim().split(/\s+/).filter(Boolean);
    if (words.length > 1) return first(words[0]) + first(words[1]);
    const g = (() => {
      try {
        return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(n.trim())].map((x) => x.segment);
      } catch {
        return Array.from(n.trim());
      }
    })();
    return (g[0] ?? "?").toUpperCase() + (g[1] ?? "").toLowerCase();
  };
  const count = new Map<string, number>();
  for (const p of people) count.set(first(p.name), (count.get(first(p.name)) ?? 0) + 1);
  return Object.fromEntries(people.map((p) => [p.id, (count.get(first(p.name)) ?? 0) > 1 ? two(p.name) : first(p.name)]));
}

/** A round seat-coloured badge with the person's letter. Decorative: the name is always written next to it. */
export function PersonBadge({ seat, label, size = 28 }: { seat: number; label: string; size?: number }) {
  const c = ink(seat);
  return (
    <span aria-hidden="true" className="inline-grid shrink-0 place-items-center rounded-full font-bold leading-none" style={{ width: size, height: size, background: c.badge, color: c.on, fontSize: label.length > 1 ? size * 0.38 : size * 0.46 }}>
      {label}
    </span>
  );
}

/** The app bar: the name (home), the language picker, and the menu. */
export function AppHeader({ className = "" }: { className?: string }) {
  return (
    <header className={`flex items-center justify-between gap-2 py-2 ${className}`}>
      {/* on a phone the mark steps aside, so the name never runs under the language picker */}
      <Link href="/" className="tap inline-flex min-w-0 items-center gap-2 rounded-lg pr-1">
        <span className="shrink-0 max-[399px]:hidden"><Logo /></span>
        <span className="display min-w-0 truncate text-2xl leading-[1.25] max-[359px]:text-[1.375rem]">KhayaPiya</span>
      </Link>
      <div className="flex shrink-0 items-center gap-2">
        <LangSelect />
        <SettingsMenu />
      </div>
    </header>
  );
}

/** A plate with a small receipt on it: the app's mark. */
export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="17" r="13.5" fill="#b8c2c6" stroke="#1B1A17" strokeWidth="1.5" />
      <circle cx="16" cy="17" r="9.5" fill="none" stroke="#5F6B70" strokeWidth="1" />
      <path d="M10.5 6h11v16l-1.8-1.3-1.9 1.3-1.8-1.3-1.9 1.3-1.8-1.3-1.8 1.3z" fill="#fffaf0" stroke="#1B1A17" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M13 10h6M13 13h6M13 16h4" stroke="#A61E1E" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

export type Step = 1 | 2 | 3 | 4;
const STEPS = ["step.bill", "step.who", "step.charges", "step.collect"] as const;

/** "Step 2 of 4 · Who had what", four bars, and Back. */
export function StepHeader({ step, back, backLabel }: { step: Step; back?: string; backLabel?: string }) {
  const { t } = usePrefs();
  return (
    <nav aria-label={t("step.nav")} className="mt-1">
      <div className="flex items-center justify-between gap-3">
        {back ? (
          <Link href={back} className="tap -ml-2 inline-flex items-center gap-1 rounded-lg px-2 font-semibold">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
            {backLabel ?? t("back")}
          </Link>
        ) : (
          <span />
        )}
        <p className="text-sm font-semibold text-[var(--muted)]">{t("step.of", { n: step })} · {t(STEPS[step - 1])}</p>
      </div>
      <ol className="mt-1 grid grid-cols-4 gap-1.5" aria-hidden="true">
        {STEPS.map((k, i) => (
          <li key={k} className={`h-1.5 rounded-full ${i + 1 <= step ? "bg-[var(--primary)]" : "bg-[var(--line)]"}`} />
        ))}
      </ol>
    </nav>
  );
}

/** A bar pinned to the bottom of a phone screen for the page's one main action; it sits in the flow on a laptop. */
export function BottomBar({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`fixed inset-x-0 bottom-0 z-30 border-t border-[var(--line)] bg-[var(--bg)] px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 lg:static lg:mt-6 lg:border-0 lg:bg-transparent lg:p-0 ${className}`}>
      {/* the same width as the page column above it (max-w-xl less its px-4) */}
      <div className="mx-auto flex max-w-[34rem] items-stretch gap-2 lg:max-w-none">{children}</div>
    </div>
  );
}

/** A bottom sheet with a title. Escape, the backdrop and Cancel all close it. */
export function Sheet({ title, onClose, children, labelledBy }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; labelledBy?: string }) {
  const ref = useSheet<HTMLDivElement>(onClose);
  const id = labelledBy ?? "kp-sheet-title";
  return (
    <m.div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <m.div ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
        className="card max-h-[92dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-b-none px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-4 text-[var(--text)] shadow-2xl outline-none sm:rounded-b-[14px]"
        initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} transition={snap} onClick={(e: React.MouseEvent) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <h2 id={id} className="wrap-any min-w-0 text-xl font-bold leading-tight">{title}</h2>
          <CloseButton onClick={onClose} />
        </div>
        {children}
      </m.div>
    </m.div>
  );
}

export function CloseButton({ onClick }: { onClick: () => void }) {
  const { t } = usePrefs();
  return (
    <button type="button" onClick={onClick} aria-label={t("close")} className="tap -mr-2 -mt-2 grid shrink-0 place-items-center rounded-full hover:bg-[var(--hover)]">
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M4 4l10 10M14 4 4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
    </button>
  );
}

/** "Are you sure?" with the consequence spelled out. Cancel is where the keyboard lands. */
export function Confirm({ title, body, yes, danger, onYes, onClose, children }: { title: string; body?: React.ReactNode; yes: string; danger?: boolean; onYes: () => void; onClose: () => void; children?: React.ReactNode }) {
  const { t } = usePrefs();
  return (
    <Sheet title={title} onClose={onClose} labelledBy="kp-confirm-title">
      {body && <div className="mt-2 leading-snug">{body}</div>}
      {children}
      <div className="mt-5 flex flex-wrap-reverse gap-2">
        <button type="button" data-autofocus onClick={onClose} className="btn btn-secondary flex-1">{t("cancel")}</button>
        <button type="button" onClick={() => { onYes(); onClose(); }} className={`btn flex-1 ${danger ? "btn-primary" : "btn-primary"}`}>{yes}</button>
      </div>
    </Sheet>
  );
}

/** "Keema Pav removed. Undo" along the bottom, for six seconds. */
export function Snackbar({ text, onUndo, onDone }: { text: string; onUndo?: () => void; onDone: () => void }) {
  const { t } = usePrefs();
  useEffect(() => {
    const timer = setTimeout(onDone, 6000);
    return () => clearTimeout(timer);
  }, [text, onDone]);
  return (
    <m.div role="status" initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 30, opacity: 0 }} transition={snap}
      className="fixed inset-x-4 bottom-24 z-[60] mx-auto flex max-w-md items-center gap-3 rounded-xl bg-[var(--chip-on)] px-4 py-2 text-[var(--chip-on-text)] shadow-xl lg:bottom-6">
      <span className="wrap-any min-w-0 flex-1 font-semibold">{text}</span>
      {onUndo && <button type="button" onClick={() => { onUndo(); onDone(); }} className="tap shrink-0 rounded-lg px-3 font-bold underline underline-offset-4">{t("undo")}</button>}
    </m.div>
  );
}

export function useSnack() {
  const [snack, setSnack] = useState<{ text: string; undo?: () => void; k: number } | null>(null);
  const node = (
    <AnimatePresence>{snack && <Snackbar key={snack.k} text={snack.text} onUndo={snack.undo} onDone={() => setSnack((s) => (s?.k === snack.k ? null : s))} />}</AnimatePresence>
  );
  return { show: (text: string, undo?: () => void) => setSnack({ text, undo, k: Date.now() }), node };
}

const DEMO_STEPS = ["demo.try1", "demo.try2", "demo.try3", "demo.try4"] as const;

/**
 * The demo's guide. On the first screen: what this is in one line and the four steps, matching the step bar.
 * After that it shrinks to one line with the current step, so the task itself stays on the first screen.
 * `children` is the step's own button (step 4: see what a friend sees).
 */
export function DemoGuide({ at, onReset, done = false, children }: { at: 1 | 2 | 3 | 4; onReset: () => void; done?: boolean; children?: React.ReactNode }) {
  const { t } = usePrefs();
  const reset = <button type="button" onClick={onReset} className="btn-quiet tap -my-2 -ml-2 shrink-0 text-sm min-[400px]:ml-0">{t("demo.reset")}</button>;
  if (at > 1) {
    return (
      <section aria-label={t("demo.label")} className="notice notice-warn mt-3">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <p className="min-w-0 flex-[1_1_100%] min-[400px]:flex-1"><b>{t("demo.tryThis")}</b> {done ? t("demo.doneNext") : t(DEMO_STEPS[at - 1])}</p>
          {reset}
        </div>
        {children}
      </section>
    );
  }
  return (
    <section aria-label={t("demo.label")} className="notice notice-warn mt-3">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 flex-[1_1_100%] font-semibold min-[400px]:flex-1">{t("demo.banner")}</p>
        {reset}
      </div>
      <ol className="mt-1.5 space-y-1 text-[15px]">
        {DEMO_STEPS.map((k, i) => {
          const now = i === 0;
          return (
            <li key={k} className="flex items-start gap-2" aria-current={now ? "step" : undefined}>
              <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-xs font-bold ${now ? "bg-[var(--warn-text)] text-[var(--warn-bg)]" : "border border-current"}`}>{i + 1}</span>
              <span className={now ? "font-semibold" : ""}>
                {now && <span className="sr-only">{t("demo.now")} </span>}
                {t(k)}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** A link to a bill that lives on another phone: say so plainly, and offer the two ways on. */
export function MissingDraft() {
  const { t } = usePrefs();
  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-16">
      <AppHeader />
      <section className="card mt-6 p-5">
        <h1 className="text-2xl font-bold leading-tight">{t("missing.title")}</h1>
        <p className="mt-2 text-[var(--muted)]">{t("missing.body")}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link href="/" className="btn btn-primary flex-1">{t("missing.new")}</Link>
          <Link href="/demo" className="btn btn-secondary flex-1">{t("missing.demo")}</Link>
        </div>
      </section>
    </main>
  );
}

/** A tick in a circle for "done" lines. */
export function Tick({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
      <circle cx="9" cy="9" r="8" fill="currentColor" opacity=".16" />
      <path d="M5 9.4 7.8 12 13 6.4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Under a name field: once the name reaches the 24-letter limit, say so, so it is never cut off without a word. */
/** A name over the limit: a paste is cut at the last whole word that fits, typing simply stops at the limit. */
export function fitName(next: string, prev: string, max = 24) {
  if (next.length <= max) return next;
  if (next.length - prev.length <= 1) return next.slice(0, max);
  const cut = next.slice(0, max + 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > 0 ? cut.slice(0, sp) : next.slice(0, max)).trim();
}

export function NameLimit({ value, max = 24 }: { value: string; max?: number }) {
  const { t } = usePrefs();
  if (value.length < max) return null;
  return <p role="status" className="mt-1 text-sm text-[var(--muted)]">{t("name.max")}</p>;
}
