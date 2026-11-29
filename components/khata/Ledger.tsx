"use client";
// One tiffin's khata: the red-cloth ledger. Balances in Kalam, red threads for settle-up, the bahi of entries.
// Every write shows on the page first and syncs behind it. "Kaat do" strikes an entry out for everyone, with
// who did it; it stops counting but stays on the page until someone allowed to brings it back or erases it.
import { AnimatePresence, m } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { GroupFull } from "@/lib/db/tenant";
import { api, fmtDate, fmtWhen } from "@/lib/client";
import { amountParam, toPaise } from "@/lib/money";
import { upiName } from "@/lib/upi";
import { applyEntry, ledgerPlan, splitExpense, type LedgerEntry, type Person, type SplitMode } from "@/lib/money/ledger";
import { Money, Pattern } from "../art";
import { usePrefs } from "../Prefs";
import { useSheet } from "../useSheet";
import { Bookmark, Tiffin, tiffinInk } from "./art";
import { KIND_LABEL } from "./Home";

const snap = { type: "spring", stiffness: 520, damping: 34 } as const;
const soft = { type: "spring", stiffness: 380, damping: 38 } as const;
/** Ink on cream paper stays dark in both themes, so the ledger reads the same at night. */
const PAPER_INK = ["#A61E1E", "#1B1A17", "#1D6B3E", "#B0306A", "#6B3E26", "#176B6B"];
const paperInk = (seat: number) => PAPER_INK[(seat - 1) % 6];
const PLUS = "#1D6B3E";
const MINUS = "#A61E1E";

type Row = LedgerEntry & { state?: "pending" | "failed" };
type Change = { by: string; at: string } | undefined;
type NewEntry = Pick<LedgerEntry, "kind" | "payerId" | "description" | "total" | "shares">;
type Toast = { key: number; text: string; undo?: () => void; error?: boolean } | null;

export function Ledger({ initial }: { initial: GroupFull }) {
  const { t, calm } = usePrefs();
  const router = useRouter();
  const [g, setG] = useState(initial);
  const [rows, setRows] = useState<Row[]>(initial.entries);
  const [net, setNet] = useState<Record<string, number>>(initial.net);
  const [toast, setToast] = useState<Toast>(null);
  const [sheet, setSheet] = useState<null | "expense" | { person: Person | null }>(null);
  const [threads, setThreads] = useState(false);
  const [turning, setTurning] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const gid = g.id;

  const person = (id: string) => g.people.find((p) => p.id === id);
  const nameOf = (id: string) => person(id)?.name ?? "?";
  const plan = useMemo(() => ledgerPlan(net), [net]);
  const live = rows.filter((r) => !r.deletedAt && r.state !== "failed");

  // toasts fade on their own; an undo that is not used simply lets the action stand
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast((cur) => (cur?.key === toast.key ? null : cur)), toast.error ? 6000 : 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  // the page turns to a fresh sheet the moment the last thread is settled
  const prevPlan = useRef(plan.length);
  useEffect(() => {
    if (prevPlan.current > 0 && plan.length === 0) {
      setTurning(true);
      setThreads(false);
      setTimeout(() => setTurning(false), calm ? 500 : 1150);
    }
    prevPlan.current = plan.length;
  }, [plan.length, calm]);

  const bump = (e: Pick<LedgerEntry, "payerId" | "total" | "shares">, sign: 1 | -1) =>
    setNet((n) => {
      const x = { ...n };
      applyEntry(x, e, sign);
      return x;
    });

  const post = async (row: Row): Promise<boolean> => {
    try {
      const r = await api<{ entry: LedgerEntry }>(`/api/groups/${gid}/entries`, "POST", { id: row.id, kind: row.kind, payerId: row.payerId, description: row.description, total: row.total, shares: row.shares });
      setRows((rs) => rs.map((x): Row => (x.id === row.id ? (x.deletedAt ? { ...r.entry, deletedAt: x.deletedAt, deletedBy: x.deletedBy } : r.entry) : x)));
      return true;
    } catch (err) {
      setRows((rs) => rs.map((x): Row => (x.id === row.id ? { ...x, state: "failed" } : x)));
      bump(row, -1);
      setToast({ key: Date.now(), text: (err as Error).message, error: true });
      return false;
    }
  };

  /** Write an entry: it is on the page and in the balances at once, then saved. */
  const add = (e: NewEntry) => {
    const row: Row = { ...e, id: crypto.randomUUID(), createdAt: new Date().toISOString(), roomCode: null, dishes: null, state: "pending" };
    setRows((rs) => [row, ...rs]);
    bump(row, 1);
    return { row, saved: post(row) };
  };
  const retry = (row: Row) => {
    setRows((rs) => rs.map((x): Row => (x.id === row.id ? { ...x, state: "pending" } : x)));
    bump(row, 1);
    post(row);
  };

  const myName = (g.me && person(g.me)?.name) || "Tu";
  /** Bring a struck entry back: it counts again at once, and the server is told behind it. */
  const restore = async (row: Row) => {
    setRows((rs) => rs.map((x): Row => (x.id === row.id ? { ...x, deletedAt: null, deletedBy: null } : x)));
    bump(row, 1);
    setToast(null);
    try {
      const r = await api<{ entry: LedgerEntry }>(`/api/groups/${gid}/entries/${row.id}`, "PATCH", { restore: true });
      setRows((rs) => rs.map((x): Row => (x.id === row.id ? r.entry : x)));
    } catch (err) {
      setRows((rs) => rs.map((x): Row => (x.id === row.id ? { ...x, deletedAt: row.deletedAt ?? new Date().toISOString(), deletedBy: row.deletedBy ?? myName } : x)));
      bump(row, -1);
      setToast({ key: Date.now(), text: (err as Error).message, error: true });
    }
  };
  /** "Kaat do": crossed through for everyone with who did it, out of the balances, still on the page. */
  const strike = async (row: Row) => {
    if (row.state === "failed") return setRows((rs) => rs.filter((x) => x.id !== row.id));
    const struck: Row = { ...row, deletedAt: new Date().toISOString(), deletedBy: myName, canRestore: true };
    setRows((rs) => rs.map((x): Row => (x.id === row.id ? struck : x)));
    bump(row, -1);
    setOpen(null);
    setToast({ key: Date.now(), text: `${titleOf(row, nameOf)}: ${t("khata.deleted").toLowerCase()}`, undo: () => restore(struck) });
    try {
      const r = await api<{ entry: LedgerEntry }>(`/api/groups/${gid}/entries/${row.id}`, "DELETE");
      setRows((rs) => rs.map((x): Row => (x.id === row.id && x.deletedAt ? r.entry : x)));
    } catch (err) {
      setRows((rs) => rs.map((x): Row => (x.id === row.id ? { ...x, deletedAt: null, deletedBy: null } : x)));
      bump(row, 1);
      setToast({ key: Date.now(), text: (err as Error).message, error: true });
    }
  };
  /** Erase for good: only for whoever wrote it, or the owner. A struck entry no longer counts, so no balance moves. */
  const purge = async (row: Row) => {
    try {
      await api(`/api/groups/${gid}/entries/${row.id}?hard=1`, "DELETE");
      setRows((rs) => rs.filter((x) => x.id !== row.id));
      if (!row.deletedAt) bump(row, -1);
    } catch (err) {
      setToast({ key: Date.now(), text: (err as Error).message, error: true });
    }
  };

  const settle = (tr: { from: string; to: string; amount: number }) => {
    const { row, saved } = add({ kind: "settlement", payerId: tr.from, description: "Hisaab barabar", total: tr.amount, shares: [{ personId: tr.to, owed: tr.amount }] });
    setToast({
      key: Date.now(),
      text: `${nameOf(tr.from)} ne ${nameOf(tr.to)} ko ₹${amountParam(tr.amount)} diye`,
      // a settlement tapped by mistake was written by this phone, so it can simply be erased
      undo: async () => {
        setToast(null);
        if (!(await saved)) return;
        setRows((rs) => rs.filter((x) => x.id !== row.id));
        bump(row, -1);
        api(`/api/groups/${gid}/entries/${row.id}?hard=1`, "DELETE").catch((err) => {
          setRows((rs) => [row, ...rs]);
          bump(row, 1);
          setToast({ key: Date.now(), text: (err as Error).message, error: true });
        });
      },
    });
  };

  const rename = async (name: string) => {
    const before = g.name;
    if (!name || name === before) return;
    setG((x) => ({ ...x, name }));
    try {
      await api(`/api/groups/${gid}`, "PATCH", { name });
    } catch (err) {
      setG((x) => ({ ...x, name: before }));
      setToast({ key: Date.now(), text: (err as Error).message, error: true });
    }
  };

  const savePerson = async (p: { id?: string; name: string; vpa: string | null }) => {
    const before = g.people;
    const old = p.id ? person(p.id) : undefined;
    if (p.id) setG((x) => ({ ...x, people: x.people.map((y) => (y.id === p.id ? { ...y, name: p.name, vpa: p.vpa } : y)) }));
    try {
      const r = await api<{ people: Person[] }>(`/api/groups/${gid}/people`, "POST", { people: [p] });
      // the server wrote the change down; show it here too, the way everyone else will see it
      const noted = !!old && (old.vpa ?? null) !== (p.vpa ?? null) && !(old.vpa == null && old.id === g.me);
      setG((x) => ({ ...x, people: r.people, vpaChanges: noted && p.id ? { ...x.vpaChanges, [p.id]: { by: myName, at: new Date().toISOString() } } : x.vpaChanges }));
      return null;
    } catch (err) {
      setG((x) => ({ ...x, people: before }));
      return (err as Error).message;
    }
  };

  const openSheet = (s: "expense" | { person: Person | null }) => {
    trigger.current = document.activeElement as HTMLElement | null;
    setSheet(s);
  };
  const closeSheet = () => {
    setSheet(null);
    setTimeout(() => trigger.current?.focus?.(), 60);
  };

  const people = [...g.people].sort((a, b) => a.seat - b.seat);
  const allEven = plan.length === 0;
  const tiers = g.kind === "trip" ? 2 : g.kind === "lunch" ? 4 : 3;

  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-32 pt-4">
      <header className="flex items-center justify-between">
        <Link href="/khata" className="tap press inline-flex items-center gap-1 text-sm font-semibold">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          {t("khata.shelf")}
        </Link>
        <a href={`/api/groups/${gid}/export.csv`} download className="tap press inline-flex items-center gap-1.5 rounded-md border border-current px-3 text-sm font-semibold">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8m-3-3 3 3 3-3M3 13h10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          {t("khata.export")}
        </a>
      </header>

      <section className="mt-3 flex items-end gap-3">
        <m.div initial={{ y: -30, rotate: -4, opacity: 0 }} animate={{ y: 0, rotate: 0, opacity: 1 }} transition={snap}>
          <Tiffin n={tiffinInk(g.id)} tiers={tiers} size={76} />
        </m.div>
        <div className="min-w-0 flex-1 pb-1">
          <Title name={g.name} onSave={rename} />
          <p className="text-sm opacity-80">{KIND_LABEL[g.kind]} · {people.length} {t("khata.ppl")} · {g.role === "owner" ? t("khata.mine") : t("khata.sharedIn")}</p>
        </div>
      </section>

      <MySummary me={g.me} net={net} plan={plan} nameOf={nameOf} hasEntries={live.length > 0} />
      {g.me && !person(g.me)?.vpa && plan.some((tr) => tr.to === g.me) && (
        <button type="button" onClick={() => openSheet({ person: person(g.me!) ?? null })} className="tap press mt-2 w-full rounded-md border-2 border-dashed border-current px-3 text-sm font-semibold">
          + {t("khata.addMyVpa")}
        </button>
      )}

      {/* the ledger: red cloth binding, cream ruled pages, red double margin */}
      <section className="cloth relative mt-4 rounded-md p-2 pt-3 shadow-xl" aria-label={t("khata.title")}>
        <Bookmark className="absolute -top-1 right-8 z-10" />
        <div className="ledger relative overflow-hidden rounded-sm pb-3 pt-1">
          <h2 className="display ledger-row pl-[60px] pr-3 text-2xl">{t("khata.balances")}</h2>
          <AnimatePresence mode="wait" initial={false}>
            {allEven ? (
              <m.div key="even" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="relative pl-[60px] pr-3">
                <p className="hand ledger-row text-xl">{live.length ? t("khata.allEven") : t("khata.emptyBook")}</p>
                {live.length > 0 && (
                  <m.span initial={{ scale: 1.8, opacity: 0, rotate: -16 }} animate={{ scale: 1, opacity: 0.85, rotate: -8 }} transition={{ ...snap, delay: calm ? 0 : 0.5 }} className="display mt-1 inline-block rounded-md border-[3px] px-3 text-2xl uppercase" style={{ color: PLUS, borderColor: PLUS }}>
                    Barabar
                  </m.span>
                )}
              </m.div>
            ) : (
              <m.ul key="list" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                {people.map((p) => {
                  const n = net[p.id] ?? 0;
                  return (
                    <li key={p.id} className="ledger-row flex items-center gap-2 pr-3">
                      <span className="grid w-[46px] shrink-0 place-items-center"><Pattern seat={p.seat} size={16} /></span>
                      <span className="flex min-w-0 flex-1 items-center gap-1 pl-2">
                        <span className="hand min-w-0 truncate text-xl font-bold" style={{ color: paperInk(p.seat) }}>{p.name}</span>
                        {p.id === g.me && <YouPill t={t} />}
                      </span>
                      {n === 0 ? (
                        <span className="hand text-lg opacity-70">{t("khata.even")}</span>
                      ) : (
                        <m.span key={n} initial={{ y: -6, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="shrink-0 text-right leading-none" style={{ color: n > 0 ? PLUS : MINUS }}>
                          <Money p={n} sign className="hand text-lg font-bold" />
                          <span className="block text-[11px] font-semibold">{n > 0 ? t("khata.gets") : t("khata.owes")}</span>
                        </m.span>
                      )}
                    </li>
                  );
                })}
              </m.ul>
            )}
          </AnimatePresence>
          <p className="sr-only" aria-live="polite">{allEven ? t("khata.allEven") : people.map((p) => `${p.name} ${(net[p.id] ?? 0) >= 0 ? "plus" : "minus"} ${Math.abs((net[p.id] ?? 0) / 100).toFixed(2)}`).join(", ")}</p>

          {!allEven && (
            <div className="mt-2 pl-[60px] pr-3">
              {!threads ? (
                <>
                  <p className="text-sm leading-8 opacity-80">{t("khata.planHint")}</p>
                  <button type="button" onClick={() => setThreads(true)} className="tap press flex w-full items-center justify-center gap-2 rounded-md bg-[#A61E1E] text-lg font-semibold text-[#F6EED9] shadow">
                    <svg width="22" height="14" viewBox="0 0 22 14" aria-hidden="true"><path d="M1 7q5-6 10 0t10 0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
                    {t("settle.cta")}
                  </button>
                </>
              ) : (
                <p className="hand ledger-row text-base">{plan.length} {plan.length === 1 ? "transfer" : "transfers"}, {t("khata.fewest")}</p>
              )}
            </div>
          )}
          <AnimatePresence initial={false}>
            {threads && !allEven && (
              <m.ul key="threads" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="mt-1 pl-[54px] pr-2">
                <AnimatePresence initial={true}>
                  {plan.map((tr, i) => (
                    <Thread key={`${tr.from}>${tr.to}`} i={i} from={person(tr.from)} to={person(tr.to)} me={g.me} amount={tr.amount} groupName={g.name} change={g.vpaChanges?.[tr.to]} onDone={() => settle(tr)} />
                  ))}
                </AnimatePresence>
              </m.ul>
            )}
          </AnimatePresence>

          <h2 className="display ledger-row mt-4 pl-[60px] pr-3 text-2xl">{t("khata.entries")}</h2>
          {rows.length === 0 ? (
            <div className="pl-[60px] pr-3">
              <p className="hand text-lg leading-8">{t("khata.emptyBook")}</p>
              <EmptyPencil />
            </div>
          ) : (
            <ul>
              <AnimatePresence initial={false}>
                {rows.map((r) => (
                  <EntryRow key={r.id} r={r} nameOf={nameOf} seatOf={(id) => person(id)?.seat ?? 1} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} onStrike={() => strike(r)} onRestore={() => restore(r)} onPurge={() => purge(r)} onRetry={() => retry(r)} />
                ))}
              </AnimatePresence>
            </ul>
          )}
        </div>
        <AnimatePresence>{turning && <PageTurn calm={calm} />}</AnimatePresence>
      </section>

      <People people={people} me={g.me} changes={g.vpaChanges ?? {}} onEdit={(p) => openSheet({ person: p })} onAdd={() => openSheet({ person: null })} canAdd={people.length < 20} />

      {g.role === "owner" && g.inviteCode && <Invite gid={gid} code={g.inviteCode} name={g.name} onCode={(code) => setG((x) => ({ ...x, inviteCode: code }))} onError={(text) => setToast({ key: Date.now(), text, error: true })} />}

      {g.role === "owner" && <Danger gid={gid} onGone={() => { router.push("/khata"); router.refresh(); }} onError={(text) => setToast({ key: Date.now(), text, error: true })} />}

      <div className="fixed inset-x-0 bottom-0 z-30 mx-auto flex max-w-xl gap-2 px-4 pb-4 pt-6" style={{ background: "linear-gradient(transparent, var(--bg) 35%)" }}>
        <Link href={`/?tiffin=${gid}`} className="tap press kot flex items-center gap-1.5 rounded-md px-3 text-sm font-semibold shadow">
          <ReceiptGlyph />
          {t("khata.newBill")}
        </Link>
        <button type="button" onClick={() => openSheet("expense")} className="tap press flex flex-1 items-center justify-center gap-2 rounded-md bg-[#A61E1E] text-lg font-semibold text-[#F6EED9] shadow-lg">
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M3 15 13 5l2 2L5 17H3zM11 7l2 2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          {t("khata.addExpense")}
        </button>
      </div>

      <AnimatePresence>
        {toast && (
          <m.div key={toast.key} role={toast.error ? "alert" : "status"} initial={{ y: 60, opacity: 0, rotate: -2 }} animate={{ y: 0, opacity: 1, rotate: -1 }} exit={{ y: 60, opacity: 0 }} transition={snap} className={`fixed inset-x-4 bottom-24 z-40 mx-auto flex max-w-md items-center gap-3 overflow-hidden rounded-sm px-3 py-2 shadow-2xl ${toast.error ? "bg-[#A61E1E] text-[#F6EED9]" : "kot"}`}>
            <span className="hand flex-1 text-lg font-bold leading-snug">{toast.text}</span>
            {toast.undo && <button type="button" onClick={toast.undo} className="tap press rounded-md bg-[#1B1A17] px-3 font-semibold text-[#F6EED9]">{t("undo")}</button>}
            {!toast.error && <m.span className="absolute inset-x-0 bottom-0 h-1 origin-left bg-[#A61E1E]" initial={{ scaleX: 1 }} animate={{ scaleX: 0 }} transition={{ duration: 5, ease: "linear" }} />}
          </m.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {sheet === "expense" && <ExpenseSheet key="exp" people={people} me={g.me} onClose={closeSheet} onSave={(e) => { add(e); closeSheet(); }} />}
        {sheet && sheet !== "expense" && <PersonSheet key="person" person={sheet.person} locked={!!sheet.person?.userId && sheet.person.id !== g.me} onClose={closeSheet} onSave={savePerson} />}
      </AnimatePresence>
    </main>
  );
}

/** The one line that matters most to whoever is holding the phone: do I get money, or do I owe it, and to whom. */
function MySummary({ me, net, plan, nameOf, hasEntries }: { me: string | null; net: Record<string, number>; plan: { from: string; to: string; amount: number }[]; nameOf: (id: string) => string; hasEntries: boolean }) {
  const { t, lang } = usePrefs();
  if (!me || !hasEntries) return null;
  const n = net[me] ?? 0;
  const mine = n > 0 ? plan.filter((x) => x.to === me) : plan.filter((x) => x.from === me);
  const who = (id: string) => (n > 0 ? (lang === "en" ? `from ${nameOf(id)}` : lang === "hi" ? `${nameOf(id)} से` : `${nameOf(id)} se`) : lang === "en" ? `to ${nameOf(id)}` : lang === "hi" ? `${nameOf(id)} को` : `${nameOf(id)} ko`);
  const color = n > 0 ? PLUS : n < 0 ? MINUS : "#2C6B5E";
  return (
    <m.section layout initial={{ y: 10, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={soft} aria-live="polite" className="kot mt-3 rounded-sm px-4 py-3 shadow-md" style={{ transform: "rotate(-0.5deg)" }}>
      {n === 0 ? (
        <p className="flex items-center gap-2 text-lg font-semibold" style={{ color }}>
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M6 10.5l2.6 2.6L14 7.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          {t("khata.youEven")}
        </p>
      ) : (
        <>
          <p className="text-sm font-semibold" style={{ color }}>{n > 0 ? t("khata.youGet") : t("khata.youOwe")}</p>
          <p className="display text-4xl leading-tight" style={{ color }}><Money p={Math.abs(n)} /></p>
          {mine.length > 0 && (
            <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
              {mine.map((x) => (
                <li key={`${x.from}>${x.to}`} className="hand text-lg leading-snug">
                  {who(n > 0 ? x.from : x.to)} <Money p={x.amount} className="font-bold" />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </m.section>
  );
}

function YouPill({ t }: { t: (k: "khata.you") => string }) {
  return <span className="shrink-0 rounded-full bg-[#1B1A17] px-1.5 text-[11px] font-semibold leading-5 text-[#F6EED9]">{t("khata.you")}</span>;
}

function titleOf(r: Row, nameOf: (id: string) => string) {
  if (r.kind === "settlement") return `${nameOf(r.payerId)} → ${nameOf(r.shares[0]?.personId ?? "")}`;
  return r.description || (r.kind === "bill" ? "Bill" : "Kharcha");
}

/** The group name, written by hand; tap to correct it. */
function Title({ name, onSave }: { name: string; onSave: (n: string) => void }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  const cancel = useRef(false);
  useEffect(() => setV(name), [name]);
  useEffect(() => {
    if (edit) ref.current?.select();
  }, [edit]);
  // Enter and Escape both just blur; the one blur handler decides, so a save never runs twice
  const done = () => {
    if (!edit) return;
    setEdit(false);
    if (cancel.current) {
      cancel.current = false;
      setV(name);
      return;
    }
    onSave(v.trim().slice(0, 40));
  };
  return edit ? (
    <input ref={ref} value={v} maxLength={40} aria-label="Tiffin ka naam" onChange={(e) => setV(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { cancel.current = true; e.currentTarget.blur(); } }} className="display tap w-full border-b-2 border-current bg-transparent text-4xl outline-none" />
  ) : (
    <button type="button" onClick={() => setEdit(true)} className="display block max-w-full truncate text-left text-4xl leading-tight" aria-label={`${name}: naam badlo`}>
      {name}
    </button>
  );
}

/** A red thread pulled from the one who owes to the one who is owed. "Ho gaya" snaps it. */
function Thread({ i, from, to, me, amount, groupName, change, onDone }: { i: number; from?: Person; to?: Person; me: string | null; amount: number; groupName: string; change: Change; onDone: () => void }) {
  const { t, lang } = usePrefs();
  const [copied, setCopied] = useState(false);
  if (!from || !to) return null;
  const upi = to.vpa ? `upi://pay?pa=${encodeURIComponent(to.vpa)}&pn=${encodeURIComponent(upiName(to.name))}&am=${amountParam(amount)}&cu=INR&tn=${encodeURIComponent(upiName(`KhayaPiya ${groupName}`))}` : null;
  const toMe = to.id === me;
  const fromMe = from.id === me;
  // who pays whom, in words, without guessing anyone's gender
  const line =
    lang === "en"
      ? `${fromMe ? "You pay" : `${from.name} pays`} ${toMe ? "you" : to.name}`
      : lang === "hi"
        ? `${fromMe ? "तुझसे" : `${from.name} से`} ${toMe ? "तुझे" : `${to.name} को`}`
        : `${fromMe ? "Tujhse" : `${from.name} se`} ${toMe ? "tujhe" : `${to.name} ko`}`;
  // a WhatsApp nudge to whoever has to pay, with the UPI ID they should pay to
  const remind = `https://wa.me/?text=${encodeURIComponent(`${from.name}, ${groupName} ka hisaab: ₹${amountParam(amount)} ${toMe ? "mujhe" : `${to.name} ko`} bhejna hai.${to.vpa ? ` UPI: ${to.vpa}` : ""} (KhayaPiya)`)}`;
  const ask = async () => {
    const text = `${to.name}, ${groupName} ka hisaab: ${from.name} tujhe ₹${amountParam(amount)} bhejega. Apna UPI ID bhej de.`;
    try {
      await navigator.clipboard.writeText(text);
    } catch {}
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };
  const half = { gone: { rotate: 0, y: 26, opacity: 0, transition: { duration: 0.3, ease: "easeIn" as const } } };
  return (
    <m.li
      initial="hidden"
      animate="shown"
      exit="gone"
      variants={{ hidden: { opacity: 0, height: 0 }, shown: { opacity: 1, height: "auto", transition: { duration: 0.25, delay: i * 0.08 } }, gone: { opacity: 0, height: 0, transition: { when: "afterChildren", duration: 0.22 } } }}
      className="overflow-hidden"
    >
      <p className="pt-2 text-sm font-semibold leading-tight text-[#1B1A17]">{line}</p>
      <div className="relative flex items-center justify-between gap-1 pt-1">
        <span className="hand z-10 line-clamp-2 min-w-0 max-w-[36%] rounded-sm bg-[#f7f0dc] pr-1 text-lg font-bold leading-tight [overflow-wrap:anywhere]" style={{ color: paperInk(from.seat) }}>{from.name}</span>
        <svg className="pointer-events-none absolute inset-x-0 top-3 h-10 w-full" viewBox="0 0 300 40" preserveAspectRatio="none" aria-hidden="true">
          <m.g variants={{ gone: { ...half.gone, rotate: -16 } }} style={{ originX: 0, originY: 0.5 }}>
            <m.path d="M10 14 Q 80 34 150 22" fill="none" stroke="#C62020" strokeWidth="2.4" strokeLinecap="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.45, delay: 0.1 + i * 0.08, ease: "easeOut" }} />
          </m.g>
          <m.g variants={{ gone: { ...half.gone, rotate: 16 } }} style={{ originX: 1, originY: 0.5 }}>
            <m.path d="M150 22 Q 220 10 290 14" fill="none" stroke="#C62020" strokeWidth="2.4" strokeLinecap="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.3, delay: 0.4 + i * 0.08, ease: "easeOut" }} />
            {/* which way the money goes: an arrowhead tied on near the one who gets it */}
            <m.path d="M228 6 L246 12 L230 22" fill="none" stroke="#C62020" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.7 + i * 0.08, duration: 0.15 }} />
          </m.g>
        </svg>
        <m.span variants={{ gone: { scale: 0.6, opacity: 0, transition: { duration: 0.2 } } }} className="z-10 inline-flex min-h-11 items-center rounded-full border-2 border-[#C62020] bg-[#fffaf0] px-3 text-base font-bold text-[#1B1A17] shadow">
          <Money p={amount} />
        </m.span>
        <span className="hand z-10 line-clamp-2 min-w-0 max-w-[36%] rounded-sm bg-[#f7f0dc] pl-1 text-right text-lg font-bold leading-tight [overflow-wrap:anywhere]" style={{ color: paperInk(to.seat) }}>{to.name}</span>
      </div>
      <div className="mt-1 flex gap-2 pb-2 text-sm font-semibold">
        {toMe ? (
          <a href={remind} target="_blank" rel="noopener" className="tap press grid flex-1 place-items-center rounded-md border-2 border-[#1B1A17] px-2 text-[#1B1A17]">{t("khata.remind")}</a>
        ) : fromMe && upi ? (
          <a href={upi} className="tap press grid flex-1 place-items-center rounded-md border-2 border-[#1B1A17] px-2 text-[#1B1A17]">{t("khata.payUpi")}</a>
        ) : !fromMe && to.vpa ? (
          <a href={remind} target="_blank" rel="noopener" className="tap press grid flex-1 place-items-center rounded-md border-2 border-[#1B1A17] px-2 text-[#1B1A17]">{t("khata.remind")}</a>
        ) : (
          <button type="button" onClick={ask} className="tap press flex-1 rounded-md border-2 border-dashed border-[#1B1A17] px-2 text-[#1B1A17]">{copied ? t("khata.copiedAsk") : t("khata.askVpa")}</button>
        )}
        <button type="button" onClick={onDone} className="tap press flex items-center gap-1.5 rounded-md bg-[#1D6B3E] px-3 text-[#F6EED9]">
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 7.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          {t("khata.done")}
        </button>
      </div>
      {/* the button never says where the money goes, so the page does: the real UPI ID, and who last changed it */}
      {fromMe && upi && <p className="mono -mt-1 pb-1 text-[11px] text-[#1B1A17] [overflow-wrap:anywhere]">{t("khata.payTo")}: <b>{to.vpa}</b></p>}
      {change && <VpaNote change={change} className="pb-2" />}
    </m.li>
  );
}

/** "UPI ID badla: Priya ne, 29 Nov 9:41 pm" in red pencil, wherever that person's UPI ID is used. */
function VpaNote({ change, className = "" }: { change: NonNullable<Change>; className?: string }) {
  const { t } = usePrefs();
  return (
    <p className={`hand flex items-start gap-1 text-sm leading-tight text-[#A61E1E] ${className}`}>
      <svg width="13" height="13" viewBox="0 0 14 14" className="mt-0.5 shrink-0" aria-hidden="true"><path d="M2 12l1-3.5L10 1.5l2.5 2.5L5.5 11zM8.5 3l2.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
      <span>{t("khata.vpaChanged")}: {change.by} ne, {fmtWhen(change.at)}</span>
    </p>
  );
}

function EntryRow({ r, nameOf, seatOf, open, onToggle, onStrike, onRestore, onPurge, onRetry }: { r: Row; nameOf: (id: string) => string; seatOf: (id: string) => number; open: boolean; onToggle: () => void; onStrike: () => void; onRestore: () => void; onPurge: () => void; onRetry: () => void }) {
  const { t } = usePrefs();
  const struck = !!r.deletedAt;
  const sub = struck
    ? `${t("khata.struckBy")}: ${r.deletedBy ?? "Kisi"} ne, ${fmtWhen(r.deletedAt!)}`
    : r.kind === "settlement" ? "hisaab barabar" : r.kind === "bill" ? `${nameOf(r.payerId)} ne bill bhara · ${r.shares.length} log${r.roomCode ? ` · room ${r.roomCode}` : ""}` : `${nameOf(r.payerId)} ne diye · ${r.shares.length} log`;
  return (
    <m.li layout initial={{ opacity: 0, x: -14 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, height: 0 }} transition={soft} className="overflow-hidden">
      {/* only the struck line fades; its Wapas lao / mitao buttons stay at full strength */}
      <button type="button" onClick={onToggle} aria-expanded={open} className={`flex w-full items-start gap-2 pr-3 text-left transition-opacity hover:bg-[#1B1A170a] ${struck ? "opacity-60" : ""}`}>
        <span className="mono ledger-row w-[46px] shrink-0 text-center text-[11px] text-[#A61E1E]">{fmtDate(r.createdAt)}</span>
        <span className="relative min-w-0 flex-1 pl-2">
          <span className="hand ledger-row block truncate text-lg font-bold">
            {r.kind === "bill" && <ReceiptGlyph />}
            {titleOf(r, nameOf)}
          </span>
          <span className={`-mt-2 block truncate pb-1 text-xs ${struck ? "font-semibold text-[#A61E1E]" : "opacity-70"}`}>{sub}</span>
          {struck && <m.span aria-hidden="true" className="absolute left-1 right-0 top-4 h-[2px] origin-left bg-[#A61E1E]" initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.28 }} />}
        </span>
        <span className="ledger-row shrink-0 text-right">
          <Money p={r.total} className={`text-sm ${struck ? "line-through opacity-60" : r.kind === "settlement" ? "text-[#1D6B3E]" : ""}`} />
          <span className="ml-1 inline-block size-2 rounded-full align-middle" title={r.state === "pending" ? "bhej raha hai" : r.state === "failed" ? "nahi gaya" : "saved"} style={{ background: r.state === "pending" ? "#999" : r.state === "failed" ? "#D62828" : "transparent" }} />
        </span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <m.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden pl-[60px] pr-3">
            <ul className="text-sm">
              {r.shares.map((s) => (
                <li key={s.personId} className="flex justify-between leading-7">
                  <span className="hand text-base" style={{ color: paperInk(seatOf(s.personId)) }}>{nameOf(s.personId)} {r.kind === "settlement" ? "ko mila" : "ka hissa"}</span>
                  <Money p={s.owed} />
                </li>
              ))}
            </ul>
            {r.dishes && <p className="mt-1 text-xs opacity-70">{r.dishes}</p>}
            <div className="mt-1 flex flex-wrap gap-2 pb-2">
              {r.state === "failed" && <button type="button" onClick={onRetry} className="tap press rounded-md bg-[#1B1A17] px-3 text-sm font-semibold text-[#F6EED9]">Phir bhejo</button>}
              {!struck && r.state !== "pending" && <button type="button" onClick={onStrike} className="tap press rounded-md border-2 border-[#A61E1E] px-3 text-sm font-semibold text-[#A61E1E]">Kaat do</button>}
              {struck && r.canRestore && <button type="button" onClick={onRestore} className="tap press rounded-md bg-[#1D6B3E] px-3 text-sm font-semibold text-[#F6EED9]">{t("khata.restore")}</button>}
              {struck && r.canPurge && <button type="button" onClick={onPurge} className="tap press rounded-md border-2 border-dashed border-[#A61E1E] px-3 text-sm font-semibold text-[#A61E1E]">{t("khata.purge")}</button>}
              {struck && !r.canRestore && <p className="text-xs leading-snug opacity-75">Wapas sirf likhne wala, kaatne wala ya group banane wala la sakta hai.</p>}
            </div>
          </m.div>
        )}
      </AnimatePresence>
      {r.state === "failed" && !open && (
        <p className="pb-1 pl-[60px] text-xs font-semibold text-[#A61E1E]">
          Nahi gaya. <button type="button" onClick={onRetry} className="tap underline">Phir bhejo</button>
        </p>
      )}
    </m.li>
  );
}

function ReceiptGlyph() {
  return (
    <svg width="14" height="16" viewBox="0 0 14 16" className="mr-1 inline-block align-[-2px]" aria-label="restaurant bill">
      <path d="M2 1h10v14l-2-1.5L8 15l-1-1.5L6 15l-2-1.5L2 15z M4.5 5h5M4.5 8h5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function EmptyPencil() {
  return (
    <svg width="120" height="40" viewBox="0 0 120 40" className="mt-1 opacity-70" aria-hidden="true">
      <path d="M8 30q20-14 40-4t40-6" fill="none" stroke="#1B1A17" strokeWidth="1.5" strokeDasharray="3 4" strokeLinecap="round" />
      <g transform="rotate(-24 100 20)">
        <rect x="84" y="15" width="30" height="7" rx="1.5" fill="#F4B400" stroke="#1B1A17" strokeWidth="1.5" />
        <path d="M84 15l-7 3.5 7 3.5z" fill="#e8c98a" stroke="#1B1A17" strokeWidth="1.5" strokeLinejoin="round" />
        <rect x="110" y="15" width="4" height="7" fill="#D62828" stroke="#1B1A17" strokeWidth="1.5" />
      </g>
    </svg>
  );
}

/** The last thread settled: the page lifts and turns over to a fresh ruled sheet (a fade in calm mode). */
function PageTurn({ calm }: { calm: boolean }) {
  return (
    <m.div className="pointer-events-none absolute inset-2 top-3 z-20" style={{ perspective: 1400 }} initial={{ opacity: 1 }} exit={{ opacity: 0 }} aria-hidden="true">
      {calm ? (
        <m.div className="ledger absolute inset-0 rounded-sm" initial={{ opacity: 0 }} animate={{ opacity: [0, 1, 0] }} transition={{ duration: 0.5 }} />
      ) : (
        <m.div
          className="ledger absolute inset-0 rounded-sm shadow-2xl"
          style={{ transformOrigin: "left center", backfaceVisibility: "hidden" }}
          initial={{ rotateY: 0 }}
          animate={{ rotateY: -178, boxShadow: ["0 0 0 rgba(0,0,0,0)", "30px 0 60px rgba(0,0,0,.45)", "0 0 0 rgba(0,0,0,0)"] }}
          transition={{ duration: 1.05, ease: [0.65, 0, 0.35, 1] }}
        >
          <div className="absolute inset-0 bg-gradient-to-l from-black/25 to-transparent" />
        </m.div>
      )}
    </m.div>
  );
}

function People({ people, me, changes, onEdit, onAdd, canAdd }: { people: Person[]; me: string | null; changes: Record<string, { by: string; at: string }>; onEdit: (p: Person) => void; onAdd: () => void; canAdd: boolean }) {
  const { t } = usePrefs();
  return (
    <section className="kot mt-6 rounded-sm p-3 shadow-lg" style={{ transform: "rotate(-0.6deg)" }}>
      <h2 className="display text-2xl">{t("khata.people")}</h2>
      <ul className="mt-2 grid grid-cols-2 gap-2">
        {people.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onEdit(p)} className="tap press flex w-full items-center gap-2 rounded-md border border-[#1B1A1740] px-2 py-1 text-left">
              <Pattern seat={p.seat} size={20} />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1">
                  <span className="hand line-clamp-2 min-w-0 text-lg font-bold leading-tight [overflow-wrap:anywhere]" style={{ color: paperInk(p.seat) }}>{p.name}</span>
                  {p.id === me && <YouPill t={t} />}
                </span>
                <span className="mono block text-[10px] opacity-70 [overflow-wrap:anywhere]">{p.vpa ?? "UPI ID nahi"}{p.userId && p.id !== me ? " · khate mein" : ""}</span>
                {changes[p.id] && <VpaNote change={changes[p.id]} className="mt-0.5 text-xs" />}
              </span>
            </button>
          </li>
        ))}
        {canAdd && (
          <li>
            <button type="button" onClick={onAdd} className="tap press hand h-full w-full rounded-md border-2 border-dashed border-[#1B1A1760] text-lg font-bold text-[#A61E1E]">{t("khata.addPerson")}</button>
          </li>
        )}
      </ul>
    </section>
  );
}

function Invite({ gid, code, name, onCode, onError }: { gid: string; code: string; name: string; onCode: (c: string) => void; onError: (t: string) => void }) {
  const { t } = usePrefs();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const link = `${origin}/g/${code}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
    } catch {}
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  const rotate = async () => {
    setBusy(true);
    try {
      onCode((await api<{ code: string }>(`/api/groups/${gid}/invite`, "POST", {})).code);
    } catch (e) {
      onError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <section className="mt-6 rounded-sm border-2 border-dashed border-current p-3">
      <h2 className="hand text-xl font-bold">{t("khata.invite")}</h2>
      <p className="text-sm opacity-80">{t("khata.inviteHow")}</p>
      <p className="mono mt-2 rounded bg-[#00000010] px-2 py-2 text-xs [overflow-wrap:anywhere]">{origin ? link : `/g/${code}`}</p>
      <div className="mt-2 flex flex-wrap gap-2 text-sm font-semibold">
        <button type="button" onClick={copy} className="tap press rounded-md border border-current px-3">{copied ? t("khata.copied") : t("khata.copyLink")}</button>
        <a href={`https://wa.me/?text=${encodeURIComponent(`${name} ke khate mein aa ja: ${link}`)}`} target="_blank" rel="noopener" className="tap press grid place-items-center rounded-md border border-current px-3">WhatsApp</a>
        <button type="button" disabled={busy} onClick={rotate} className="tap press rounded-md border border-current px-3 disabled:opacity-50" title="Purana link band ho jayega">{busy ? "..." : t("khata.newLink")}</button>
      </div>
    </section>
  );
}

function Danger({ gid, onGone, onError }: { gid: string; onGone: () => void; onError: (t: string) => void }) {
  const { t } = usePrefs();
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api(`/api/groups/${gid}`, "DELETE");
      onGone();
    } catch (e) {
      onError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <section className="mt-6 text-sm">
      {!sure ? (
        <button type="button" onClick={() => setSure(true)} className="tap press rounded-md px-1 font-semibold underline underline-offset-4 opacity-80">{t("khata.deleteGroup")}</button>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{t("khata.deleteSure")}</span>
          <button type="button" disabled={busy} onClick={go} className="tap press rounded-md bg-[#A61E1E] px-3 font-semibold text-[#F6EED9] disabled:opacity-50">{busy ? "..." : t("khata.deleteYes")}</button>
          <button type="button" onClick={() => setSure(false)} className="tap press rounded-md border border-current px-3">{t("khata.no")}</button>
        </div>
      )}
    </section>
  );
}

/* --------------------------- Kharcha jodo --------------------------- */
function ExpenseSheet({ people, me, onClose, onSave }: { people: Person[]; me: string | null; onClose: () => void; onSave: (e: NewEntry) => void }) {
  const { t } = usePrefs();
  const [desc, setDesc] = useState("");
  const [amt, setAmt] = useState("");
  const [payer, setPayer] = useState(me ?? people[0]?.id ?? "");
  const [picked, setPicked] = useState<string[]>(people.map((p) => p.id));
  const [mode, setMode] = useState<SplitMode>("equal");
  const [weights, setWeights] = useState<Record<string, number>>({});
  const [exact, setExact] = useState<Record<string, string>>({});
  const [tried, setTried] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const ref = useSheet<HTMLDivElement>(onClose);
  const total = toPaise(amt) ?? 0;
  const chosen = people.filter((p) => picked.includes(p.id));
  const split = splitExpense(total, chosen.map((p) => ({ id: p.id, seat: p.seat, weight: weights[p.id] ?? 1, amount: toPaise(exact[p.id] ?? "") ?? 0 })), mode);
  const shareOf = (id: string) => split.shares.find((s) => s.personId === id)?.owed ?? 0;
  const problem = !total ? "Kitne diye? Rakam likho." : split.error;
  const save = () => {
    setTried(true);
    if (problem || !payer) return;
    onSave({ kind: "expense", payerId: payer, description: desc.trim().slice(0, 80) || "Kharcha", total, shares: split.shares });
  };
  const toggle = (id: string) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));

  return (
    <m.div className="fixed inset-0 z-50 flex items-end bg-[#0008]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <m.div ref={ref} role="dialog" aria-modal="true" aria-label={t("khata.addExpense")} tabIndex={-1} className="ledger mx-auto max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-2xl pb-6 pr-4 pt-3 outline-none [background-attachment:local] [background-position:0_12px]" initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={soft} onClick={(e) => e.stopPropagation()}>
        <h2 className="display ledger-row pl-[60px] text-3xl">{t("khata.addExpense")}</h2>
        {/* every row is a whole number of the ledger's 32 px bands, so writing sits between the rules */}
        <label className="block pl-[60px] text-sm font-semibold leading-8">{t("khata.what")}
          <input ref={first} data-autofocus value={desc} maxLength={80} placeholder="Kirana, bijli ka bill, cab..." onChange={(e) => setDesc(e.target.value)} className="hand block h-8 w-full border-b-2 border-[#1B1A17] bg-transparent text-xl leading-7 outline-none" />
        </label>
        <label className="block pl-[60px] text-sm font-semibold leading-8">{t("khata.amount")}
          <span className="flex h-8 items-center gap-1 border-b-2 border-[#1B1A17]">
            <span className="rupee text-2xl leading-none">₹</span>
            <input inputMode="decimal" value={amt} placeholder="0.00" onChange={(e) => setAmt(e.target.value.replace(/[^\d.]/g, "").slice(0, 10))} onKeyDown={(e) => e.key === "Enter" && save()} className="mono h-7 w-full bg-transparent text-2xl leading-7 outline-none" />
          </span>
        </label>

        <p className="ledger-row pl-[60px] text-sm font-semibold">{t("khata.whoPaid")}</p>
        <div className="flex flex-wrap gap-x-2 pl-[60px]" role="radiogroup" aria-label={t("khata.whoPaid")}>
          {people.map((p) => (
            <button key={p.id} type="button" role="radio" aria-checked={payer === p.id} onClick={() => setPayer(p.id)} className={`tap press my-[10px] flex items-center gap-1 rounded-full border-2 px-3 ${payer === p.id ? "border-[#1B1A17] bg-[#1B1A17] text-[#F6EED9]" : "border-[#1B1A1760] bg-[#f7f0dc]"}`}>
              <Pattern seat={p.seat} size={16} /> <span className="hand text-lg">{p.name}</span>
            </button>
          ))}
        </div>

        <p className="ledger-row pl-[60px] text-sm font-semibold">{t("khata.forWhom")}</p>
        <div className="flex flex-wrap gap-x-2 pl-[60px]" role="tablist" aria-label="Kaise baante">
          {(["equal", "shares", "exact"] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={`tap press my-[10px] rounded-md border-b-4 bg-[#f7f0dc] px-3 text-sm font-bold ${mode === k ? "border-[#A61E1E] text-[#A61E1E]" : "border-transparent opacity-70"}`}>
              {k === "equal" ? t("khata.equal") : k === "shares" ? t("khata.shares") : t("khata.exact")}
            </button>
          ))}
        </div>
        <ul className="pl-[54px]">
          {people.map((p) => {
            const on = picked.includes(p.id);
            return (
              <li key={p.id} className="flex h-8 items-center gap-2">
                <label className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={on} onChange={() => toggle(p.id)} className="size-5 accent-[#A61E1E]" />
                  <span className="hand truncate text-lg" style={{ color: paperInk(p.seat) }}>{p.name}</span>
                </label>
                {on && mode === "shares" && (
                  <span className="flex items-center gap-1">
                    <button type="button" aria-label={`${p.name} ka hissa kam`} className="press grid size-7 place-items-center rounded border border-[#1B1A17] bg-[#f7f0dc]" onClick={() => setWeights((w) => ({ ...w, [p.id]: Math.max(1, (w[p.id] ?? 1) - 1) }))}>−</button>
                    <span className="mono w-5 text-center">{weights[p.id] ?? 1}</span>
                    <button type="button" aria-label={`${p.name} ka hissa zyada`} className="press grid size-7 place-items-center rounded border border-[#1B1A17] bg-[#f7f0dc]" onClick={() => setWeights((w) => ({ ...w, [p.id]: Math.min(12, (w[p.id] ?? 1) + 1) }))}>+</button>
                  </span>
                )}
                {on && mode === "exact" ? (
                  <span className="flex items-center border-b border-[#1B1A17]">
                    <span className="rupee">₹</span>
                    <input inputMode="decimal" aria-label={`${p.name} ki rakam`} value={exact[p.id] ?? ""} placeholder="0.00" onChange={(e) => setExact((x) => ({ ...x, [p.id]: e.target.value.replace(/[^\d.]/g, "").slice(0, 10) }))} className="mono h-7 w-20 bg-transparent text-right outline-none" />
                  </span>
                ) : (
                  on && <Money p={shareOf(p.id)} className="w-24 text-right text-sm" />
                )}
              </li>
            );
          })}
        </ul>
        {(tried || mode === "exact") && problem && total > 0 && <p role="alert" className="pl-[60px] text-sm font-semibold leading-8 text-[#A61E1E]">{problem}</p>}
        {tried && !total && <p role="alert" className="pl-[60px] text-sm font-semibold leading-8 text-[#A61E1E]">{problem}</p>}
        {total > 0 && !problem && (() => {
          const owed = split.shares.map((s) => s.owed);
          const lo = Math.min(...owed);
          const hi = Math.max(...owed);
          return (
            <p className="pl-[60px] text-base leading-8" aria-live="polite">
              <span className="hand text-lg font-bold">{people.find((p) => p.id === payer)?.name}</span> {t("khata.paid")} <Money p={total} className="font-semibold" />
              {mode === "equal" && owed.length > 0 && (
                <>
                  {" · "}{owed.length} {t("khata.eachEqual")} <Money p={lo} className="font-semibold" />
                  {hi !== lo && <> / <Money p={hi} className="font-semibold" /></>}
                </>
              )}
            </p>
          );
        })()}
        <div className="mt-4 flex gap-2 pl-[60px]">
          <button type="button" onClick={onClose} className="tap press rounded-md border border-[#1B1A17] px-4 font-semibold">{t("pay.no")}</button>
          <button type="button" onClick={save} className="tap press flex-1 rounded-md bg-[#A61E1E] text-lg font-semibold text-[#F6EED9]">{t("khata.save")}</button>
        </div>
      </m.div>
    </m.div>
  );
}

function PersonSheet({ person, locked, onClose, onSave }: { person: Person | null; locked: boolean; onClose: () => void; onSave: (p: { id?: string; name: string; vpa: string | null }) => Promise<string | null> }) {
  const { t } = usePrefs();
  const [name, setName] = useState(person?.name ?? "");
  const [vpa, setVpa] = useState(person?.vpa ?? "");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useSheet<HTMLDivElement>(onClose);
  const save = async () => {
    if (!name.trim()) return setErr("Naam likho.");
    setBusy(true);
    const e = await onSave({ id: person?.id, name: name.trim().slice(0, 24), vpa: vpa.trim() || null });
    setBusy(false);
    if (e) return setErr(e);
    onClose();
  };
  return (
    <m.div className="fixed inset-0 z-50 flex items-end bg-[#0008]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <m.div ref={ref} role="dialog" aria-modal="true" aria-label={person ? "Naam badlo" : "Naya naam"} tabIndex={-1} className="pad mx-auto w-full max-w-xl rounded-t-2xl px-5 pb-6 pt-3 outline-none" initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={soft} onClick={(e) => e.stopPropagation()}>
        <p className="display flex h-[54px] items-end pb-2 text-2xl text-[#A61E1E]">{person ? person.name : "Naya naam"}</p>
        {locked && person ? (
          // they joined with their own passkey: their name and UPI ID are theirs to change
          <div>
            <p className="hand text-xl leading-9">{person.name}</p>
            <p className="mono text-sm leading-9 [overflow-wrap:anywhere]">{person.vpa ?? "UPI ID nahi"}</p>
            <p className="text-sm leading-9">{person.name} {t("khata.lockedPerson")}</p>
            <button type="button" data-autofocus onClick={onClose} className="tap press mt-3 w-full rounded-md bg-[#1B1A17] text-lg font-semibold text-[#F6EED9]">Theek hai</button>
          </div>
        ) : (
          <>
            <label className="block text-sm font-semibold leading-9">Naam
              <input data-autofocus value={name} maxLength={24} onChange={(e) => setName(e.target.value)} className="tap hand block h-9 w-full border-b-2 border-[#1B1A17] bg-transparent text-2xl leading-9 outline-none" />
            </label>
            <label className="block text-sm font-semibold leading-9">UPI ID (optional)
              <input value={vpa} placeholder="naam@okicici" onChange={(e) => setVpa(e.target.value.trim())} onKeyDown={(e) => e.key === "Enter" && save()} className="tap mono block h-9 w-full border-b-2 border-[#1B1A17] bg-transparent text-sm leading-9 outline-none" />
            </label>
            <p className="text-xs leading-9 opacity-70">UPI ID ho to hisaab barabar karte waqt seedha UPI app khulega.</p>
            {err && <p role="alert" className="text-sm font-semibold leading-snug text-[#A61E1E]">{err}</p>}
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={onClose} className="tap press rounded-md border border-[#1B1A17] px-4 font-semibold">Abhi nahi</button>
              <button type="button" disabled={busy} onClick={save} className="tap press flex-1 rounded-md bg-[#1B1A17] text-lg font-semibold text-[#F6EED9] disabled:opacity-60">{busy ? "..." : "Likh do"}</button>
            </div>
          </>
        )}
      </m.div>
    </m.div>
  );
}
