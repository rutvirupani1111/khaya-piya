"use client";
// The bills this phone has started: the newest unfinished one as a card on the home page, and all of them on /bills.
import Link from "next/link";
import { useEffect, useState } from "react";
import { deleteDraft, listDrafts, saveDraft, type Draft } from "@/lib/draft";
import { computeBill, rupees } from "@/lib/money";
import { usePrefs } from "../Prefs";
import { AppHeader, useSnack } from "../ui";

const money = (p: number) => `₹${rupees(p)}`;
const totalOf = (d: Draft) => d.printedTotal ?? computeBill({ members: d.members, items: d.items, charges: d.charges, claims: [], printedTotal: null }).computedTotal;
/** A bill not yet sent goes back to step 1; one sent to friends opens its live page. */
const hrefOf = (d: Draft) => (d.roomCode ? `/r/${d.roomCode}` : `/bill/${encodeURIComponent(d.id)}/edit`);

function useDrafts() {
  const [list, setList] = useState<Draft[] | null>(null);
  useEffect(() => {
    listDrafts().then(setList).catch(() => setList([]));
  }, []);
  return [list, setList] as const;
}

/** "Continue your bill: Shree Sagar, ₹1,071.00", under the home page's buttons, for a bill left half done. */
export function ContinueBill() {
  const { t } = usePrefs();
  const [list] = useDrafts();
  const open = list?.find((d) => !d.roomCode);
  if (!list?.length) return null;
  return (
    <section className="mt-6 sm:max-w-md">
      {open && (
        <Link href={hrefOf(open)} className="card tap flex items-center gap-3 px-4 py-3 hover:bg-[var(--hover)]">
          <span className="min-w-0 flex-1">
            <span className="block font-bold">{t("bills.continue")}</span>
            <span className="wrap-any block text-[15px] text-[var(--muted)]">{open.restaurant.trim() || t("bills.untitled")} · {money(totalOf(open))}</span>
          </span>
          <Chevron />
        </Link>
      )}
      <Link href="/bills" className="btn btn-quiet mt-1 px-0">{t("bills.all")}</Link>
    </section>
  );
}

/** /bills: every bill on this phone, newest first, each one tap away. */
export function BillsPage() {
  const { t } = usePrefs();
  const [list, setList] = useDrafts();
  const snack = useSnack();
  const remove = async (d: Draft) => {
    await deleteDraft(d.id).catch(() => {});
    setList((cur) => (cur ?? []).filter((x) => x.id !== d.id));
    snack.show(t("bills.removed"), () => {
      saveDraft(d).catch(() => {});
      setList((cur) => [d, ...(cur ?? [])].sort((a, b) => b.updatedAt - a.updatedAt));
    });
  };
  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-16">
      <AppHeader />
      <h1 className="display mt-6 text-3xl">{t("bills.title")}</h1>
      <p className="mt-1 text-[var(--muted)]">{t("bills.sub")}</p>
      {/* the list lives in this phone's storage: a moment's placeholder while it is read */}
      {!list && (
        <div className="card mt-5 divide-y divide-[var(--line)]" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="px-4 py-3"><div className="ph h-5 w-1/2" /><div className="ph mt-2 h-4 w-1/3" /></div>
          ))}
        </div>
      )}
      {list && !list.length && (
        <div className="card mt-5 p-4">
          <p className="text-lg">{t("bills.empty")}</p>
          <Link href="/" className="btn btn-primary mt-3 w-full">{t("nav.newBill")}</Link>
        </div>
      )}
      {!!list?.length && (
        <ul className="card mt-5 divide-y divide-[var(--line)]">
          {list.map((d) => (
            <li key={d.id} className="flex items-center gap-2 pr-2">
              <Link href={hrefOf(d)} className="tap flex min-w-0 flex-1 items-center gap-3 px-4 py-3 hover:bg-[var(--hover)]">
                <span className="min-w-0 flex-1">
                  <span className="wrap-any block font-semibold">{d.restaurant.trim() || t("bills.untitled")}</span>
                  <span className="block text-[15px] text-[var(--muted)]">{money(totalOf(d))} · {d.roomCode ? t("bills.sent") : t("bills.draft")}</span>
                </span>
                <Chevron />
              </Link>
              {!d.roomCode && <button type="button" onClick={() => remove(d)} className="btn btn-quiet btn-sm shrink-0">{t("bills.remove")}</button>}
            </li>
          ))}
        </ul>
      )}
      {snack.node}
    </main>
  );
}

function Chevron() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 opacity-70">
      <path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
