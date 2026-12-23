"use client";
// One group's running tab: what each person gets back or owes, who pays whom to settle up, and every expense.
// Every write shows on the page first and syncs behind it. "Strike out" crosses an entry out for everyone, with
// who did it; it stops counting but stays on the page until someone allowed to brings it back or erases it.
import { AnimatePresence, m } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { GroupFull } from "@/lib/db/tenant";
import { api, fmtDate, fmtWhen } from "@/lib/client";
import { amountParam, rupees, toPaise } from "@/lib/money";
import { upiName } from "@/lib/upi";
import { applyEntry, ledgerPlan, splitExpense, type LedgerEntry, type Person, type SplitMode } from "@/lib/money/ledger";
import { Money } from "../art";
import { usePrefs } from "../Prefs";
import { AppHeader, Confirm, PersonBadge, Sheet, Tick, firstGrapheme } from "../ui";

/** A person's letter in their seat colour, the same mark the bill screens use. */
function Who({ p, size = 28 }: { p: { seat: number; name: string }; size?: number }) {
  return <PersonBadge seat={p.seat} label={firstGrapheme(p.name || "?")} size={size} />;
}

const snap = { type: "spring", stiffness: 520, damping: 34 } as const;
const soft = { type: "spring", stiffness: 380, damping: 38 } as const;
const money = (p: number) => `₹${rupees(p)}`;
/** The server writes "Kharcha" when an expense has no name: show it in the reader's own words. */
const expenseTitle = (description: string, fallback: string) => (!description.trim() || description.trim() === "Kharcha" ? fallback : description);

type Row = LedgerEntry & { state?: "pending" | "failed" };
type Change = { by: string; at: string } | undefined;
type NewEntry = Pick<LedgerEntry, "kind" | "payerId" | "description" | "total" | "shares">;
type Toast = { key: number; text: string; undo?: () => void; error?: boolean } | null;
type T = ReturnType<typeof usePrefs>["t"];

export function Ledger({ initial }: { initial: GroupFull }) {
  const { t } = usePrefs();
  const router = useRouter();
  const [g, setG] = useState(initial);
  const [rows, setRows] = useState<Row[]>(initial.entries);
  const [net, setNet] = useState<Record<string, number>>(initial.net);
  const [toast, setToast] = useState<Toast>(null);
  const [sheet, setSheet] = useState<null | "expense" | { person: Person | null }>(null);
  const [threads, setThreads] = useState(false);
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

  // once the last payment is marked, the list of who pays whom closes: everyone is settled
  const prevPlan = useRef(plan.length);
  useEffect(() => {
    if (prevPlan.current > 0 && plan.length === 0) setThreads(false);
    prevPlan.current = plan.length;
  }, [plan.length]);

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

  const myName = (g.me && person(g.me)?.name) || t("you");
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
  /** Strike out: crossed through for everyone with who did it, out of the balances, still on the page. */
  const strike = async (row: Row) => {
    if (row.state === "failed") return setRows((rs) => rs.filter((x) => x.id !== row.id));
    const struck: Row = { ...row, deletedAt: new Date().toISOString(), deletedBy: myName, canRestore: true };
    setRows((rs) => rs.map((x): Row => (x.id === row.id ? struck : x)));
    bump(row, -1);
    setOpen(null);
    setToast({ key: Date.now(), text: t("khata.struckToast", { name: titleOf(row, nameOf, t) }), undo: () => restore(struck) });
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
    const { row, saved } = add({ kind: "settlement", payerId: tr.from, description: t("khata.settled"), total: tr.amount, shares: [{ personId: tr.to, owed: tr.amount }] });
    setToast({
      key: Date.now(),
      text: t("khata.paidTo", { from: nameOf(tr.from), to: nameOf(tr.to), amount: money(tr.amount) }),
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
  const balanceWords = (n: number) => (n === 0 ? t("khata.even") : `${n > 0 ? t("khata.gets") : t("khata.owes")} ${money(Math.abs(n))}`);

  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-36">
      <AppHeader />
      <nav className="mt-1 flex items-center justify-between gap-2">
        <Link href="/khata" className="tap -ml-2 inline-flex min-w-0 items-center gap-1 rounded-lg px-2 font-semibold">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span className="min-w-0 truncate">{t("khata.shelf")}</span>
        </Link>
        <a href={`/api/groups/${gid}/export.csv`} download className="btn btn-secondary btn-sm shrink-0">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0"><path d="M8 2v8m-3-3 3 3 3-3M3 13h10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          {t("khata.export")}
        </a>
      </nav>

      <section className="mt-3">
        <Title name={g.name} onSave={rename} />
        <p className="mt-1 text-[15px] text-[var(--muted)]">
          {t(`khata.kind.${g.kind}`)} · {t(people.length === 1 ? "group.peopleOne" : "group.people", { n: people.length })} · {g.role === "owner" ? t("khata.mine") : t("khata.sharedIn")}
        </p>
      </section>

      <MySummary me={g.me} net={net} plan={plan} nameOf={nameOf} hasEntries={live.length > 0} />
      {g.me && !person(g.me)?.vpa && plan.some((tr) => tr.to === g.me) && (
        <button type="button" onClick={() => openSheet({ person: person(g.me!) ?? null })} className="btn btn-secondary mt-2 w-full">
          + {t("khata.addMyVpa")}
        </button>
      )}

      <section className="card mt-4" aria-labelledby="kp-bal">
        <h2 id="kp-bal" className="px-4 pt-3 text-lg font-bold">{t("khata.balances")}</h2>
        {allEven ? (
          <p className="px-4 pb-3 pt-1 text-[var(--muted)]">{live.length ? t("khata.allEven") : t("khata.nothingYet")}</p>
        ) : (
          <ul className="mt-1 divide-y divide-[var(--line)]">
            {people.map((p) => {
              const n = net[p.id] ?? 0;
              return (
                <li key={p.id} className="flex min-h-12 items-center gap-3 px-4 py-2">
                  <Who p={p} />
                  <span className="wrap-any clamp-2 min-w-0 flex-1 font-semibold leading-snug">
                    {p.name}
                    {p.id === g.me && <span className="font-normal text-[var(--muted)]"> ({t("khata.you")})</span>}
                  </span>
                  {n === 0 ? (
                    <span className="shrink-0 text-[15px] text-[var(--muted)]">{t("khata.even")}</span>
                  ) : (
                    <span className="shrink-0 text-right leading-tight" style={{ color: n > 0 ? "var(--green)" : "var(--error)" }}>
                      <Money p={Math.abs(n)} className="num block font-bold" />
                      <span className="block text-sm font-semibold">{n > 0 ? t("khata.gets") : t("khata.owes")}</span>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="sr-only" aria-live="polite">{allEven ? t("khata.allEven") : people.map((p) => `${p.name}: ${balanceWords(net[p.id] ?? 0)}`).join(", ")}</p>

        {!allEven && (
          <div className="border-t border-[var(--line)] px-4 py-3">
            {!threads ? (
              <>
                <p className="text-[15px] text-[var(--muted)]">{t("khata.planHint")}</p>
                <button type="button" onClick={() => setThreads(true)} className="btn btn-primary mt-2 w-full">{t("settle.cta")}</button>
              </>
            ) : (
              <>
                <p className="font-semibold">{t(plan.length === 1 ? "khata.planOne" : "khata.planN", { n: plan.length })}</p>
                <ul className="mt-2 space-y-2">
                  {plan.map((tr) => (
                    <Transfer key={`${tr.from}>${tr.to}`} from={person(tr.from)} to={person(tr.to)} me={g.me} amount={tr.amount} groupName={g.name} change={g.vpaChanges?.[tr.to]} onDone={() => settle(tr)} />
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </section>

      <section className="mt-6" aria-labelledby="kp-entries">
        <h2 id="kp-entries" className="text-lg font-bold">{t("khata.entries")}</h2>
        {rows.length === 0 ? (
          <div className="card mt-2 p-4">
            <p className="leading-snug">{t("khata.emptyBook")}</p>
            <button type="button" onClick={() => openSheet("expense")} className="btn btn-primary mt-3 w-full">{t("khata.firstExpense")}</button>
          </div>
        ) : (
          <ul className="card mt-2 divide-y divide-[var(--line)] overflow-hidden">
            <AnimatePresence initial={false}>
              {rows.map((r) => (
                <EntryRow key={r.id} r={r} nameOf={nameOf} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} onStrike={() => strike(r)} onRestore={() => restore(r)} onPurge={() => purge(r)} onRetry={() => retry(r)} />
              ))}
            </AnimatePresence>
          </ul>
        )}
      </section>

      <People people={people} me={g.me} changes={g.vpaChanges ?? {}} onEdit={(p) => openSheet({ person: p })} onAdd={() => openSheet({ person: null })} canAdd={people.length < 20} />

      {g.role === "owner" && g.inviteCode && <Invite gid={gid} code={g.inviteCode} name={g.name} onCode={(code) => setG((x) => ({ ...x, inviteCode: code }))} onError={(text) => setToast({ key: Date.now(), text, error: true })} />}

      {g.role === "owner" && <Danger gid={gid} onGone={() => { router.push("/khata"); router.refresh(); }} onError={(text) => setToast({ key: Date.now(), text, error: true })} />}

      {/* the page's two actions, pinned to the bottom of the screen like the bill steps */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--line)] bg-[var(--bg)] px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
        <div className="mx-auto flex max-w-[34rem] gap-2">
          <Link href={`/?tiffin=${gid}`} className="btn btn-secondary shrink-0">{t("khata.newBill")}</Link>
          <button type="button" onClick={() => openSheet("expense")} className="btn btn-primary flex-1 text-lg">{t("khata.addExpense")}</button>
        </div>
      </div>

      <AnimatePresence>
        {toast && (
          <m.div key={toast.key} role={toast.error ? "alert" : "status"} initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 30, opacity: 0 }} transition={snap}
            className={`fixed inset-x-4 bottom-24 z-[60] mx-auto flex max-w-md items-center gap-3 rounded-xl px-4 py-2 shadow-xl ${toast.error ? "border-l-4 border-[var(--error)] bg-[var(--error-bg)] text-[var(--text)]" : "bg-[var(--chip-on)] text-[var(--chip-on-text)]"}`}>
            <span className="wrap-any min-w-0 flex-1 font-semibold">{toast.text}</span>
            {toast.undo && <button type="button" onClick={toast.undo} className="tap shrink-0 rounded-lg px-3 font-bold underline underline-offset-4">{t("undo")}</button>}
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
  const { t } = usePrefs();
  if (!me || !hasEntries) return null;
  const n = net[me] ?? 0;
  const mine = n > 0 ? plan.filter((x) => x.to === me) : plan.filter((x) => x.from === me);
  const color = n < 0 ? "var(--error)" : "var(--green)";
  return (
    <section aria-live="polite" className="card mt-4 px-4 py-3">
      {n === 0 ? (
        <p className="flex items-center gap-2 text-lg font-semibold" style={{ color }}>
          <Tick size={22} />
          {t("khata.youEven")}
        </p>
      ) : (
        <>
          <p className="font-semibold" style={{ color }}>{n > 0 ? t("khata.youGet") : t("khata.youOwe")}</p>
          <p className="text-3xl font-bold leading-tight" style={{ color }}><Money p={Math.abs(n)} className="num" /></p>
          {mine.length > 0 && (
            <ul className="mt-1 space-y-0.5">
              {mine.map((x) => (
                <li key={`${x.from}>${x.to}`} className="wrap-any text-[15px]">
                  {t(n > 0 ? "khata.fromName" : "khata.toName", { name: nameOf(n > 0 ? x.from : x.to), amount: money(x.amount) })}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function titleOf(r: Row, nameOf: (id: string) => string, t: T) {
  if (r.kind === "settlement") return t("khata.fromTo", { from: nameOf(r.payerId), to: nameOf(r.shares[0]?.personId ?? "") });
  if (r.kind === "bill") return r.description.trim() || t("step.bill");
  return expenseTitle(r.description, t("khata.expenseWord"));
}

/** The group's name, with a plain Rename button that opens a field in its place. */
function Title({ name, onSave }: { name: string; onSave: (n: string) => void }) {
  const { t } = usePrefs();
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => setV(name), [name]);
  useEffect(() => {
    if (edit) ref.current?.select();
  }, [edit]);
  const cancel = () => {
    setEdit(false);
    setV(name);
  };
  const save = () => {
    setEdit(false);
    onSave(v.trim().slice(0, 40));
  };
  if (edit) {
    return (
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label htmlFor="kp-gtitle" className="block font-semibold">{t("khata.groupRename")}</label>
        <input id="kp-gtitle" ref={ref} value={v} maxLength={40} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); cancel(); } }} className="field mt-1" />
        <div className="mt-2 flex gap-2">
          <button type="button" onClick={cancel} className="btn btn-secondary btn-sm">{t("cancel")}</button>
          <button type="submit" disabled={!v.trim()} className="btn btn-primary btn-sm flex-1">{t("save")}</button>
        </div>
      </form>
    );
  }
  return (
    <div className="flex items-start justify-between gap-3">
      <h1 className="display wrap-any min-w-0 text-3xl">{name}</h1>
      <button type="button" onClick={() => setEdit(true)} className="btn-quiet tap -mr-2 shrink-0 text-[15px]">{t("khata.rename")}</button>
    </div>
  );
}

/** One payment that settles the tab: who pays whom and how much, with the one button that moves the money. */
function Transfer({ from, to, me, amount, groupName, change, onDone }: { from?: Person; to?: Person; me: string | null; amount: number; groupName: string; change: Change; onDone: () => void }) {
  const { t } = usePrefs();
  const [copied, setCopied] = useState(false);
  if (!from || !to) return null;
  const upi = to.vpa ? `upi://pay?pa=${encodeURIComponent(to.vpa)}&pn=${encodeURIComponent(upiName(to.name))}&am=${amountParam(amount)}&cu=INR&tn=${encodeURIComponent(upiName(`KhayaPiya ${groupName}`))}` : null;
  const toMe = to.id === me;
  const fromMe = from.id === me;
  // who pays whom, in words, without guessing anyone's gender
  const line = fromMe ? t("khata.youPay", { to: to.name }) : toMe ? t("khata.paysYou", { from: from.name }) : t("khata.pays", { from: from.name, to: to.name });
  // a WhatsApp nudge to whoever has to pay, with the UPI ID they should pay to
  const remind = `https://wa.me/?text=${encodeURIComponent(t("khata.remindText", { from: from.name, group: groupName, amount: money(amount), to: toMe ? t("khata.me") : to.name, upi: to.vpa ? ` UPI: ${to.vpa}` : "" }))}`;
  const ask = async () => {
    const text = t("khata.askVpaText", { to: to.name, group: groupName, from: from.name, amount: money(amount) });
    try {
      await navigator.clipboard.writeText(text);
    } catch {}
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };
  return (
    <li className="rounded-xl border border-[var(--line)] p-3">
      <div className="flex items-start justify-between gap-3">
        <p className="wrap-any min-w-0 font-semibold leading-snug">{line}</p>
        <Money p={amount} className="num shrink-0 text-lg font-bold" />
      </div>
      {/* the button never says where the money goes, so the page does: the real UPI ID, and who last changed it */}
      {fromMe && upi && <p className="wrap-any mt-0.5 text-sm text-[var(--muted)]">{t("khata.payTo")}: <b className="text-[var(--text)]">{to.vpa}</b></p>}
      {change && <VpaNote change={change} className="mt-1" />}
      <div className="mt-2 flex flex-wrap gap-2">
        {toMe ? (
          <a href={remind} target="_blank" rel="noopener" className="btn btn-secondary btn-sm">{t("khata.remind")}</a>
        ) : fromMe && upi ? (
          <a href={upi} className="btn btn-primary btn-sm">{t("khata.payUpi")}</a>
        ) : !fromMe && to.vpa ? (
          <a href={remind} target="_blank" rel="noopener" className="btn btn-secondary btn-sm">{t("khata.remind")}</a>
        ) : (
          <button type="button" onClick={ask} className="btn btn-secondary btn-sm">{copied ? t("khata.copiedAsk") : t("khata.askVpa")}</button>
        )}
        <button type="button" onClick={onDone} className="btn btn-secondary btn-sm"><Tick size={16} />{t("khata.done")}</button>
      </div>
    </li>
  );
}

/** "UPI ID changed by Priya, 29 Nov, 9:41 pm", wherever that person's UPI ID is used. */
function VpaNote({ change, className = "" }: { change: NonNullable<Change>; className?: string }) {
  const { t } = usePrefs();
  return <p className={`wrap-any text-sm font-semibold text-[var(--error)] ${className}`}>{t("khata.vpaChangedBy", { name: change.by, when: fmtWhen(change.at) })}</p>;
}

function EntryRow({ r, nameOf, open, onToggle, onStrike, onRestore, onPurge, onRetry }: { r: Row; nameOf: (id: string) => string; open: boolean; onToggle: () => void; onStrike: () => void; onRestore: () => void; onPurge: () => void; onRetry: () => void }) {
  const { t } = usePrefs();
  const struck = !!r.deletedAt;
  // the server says "Kisi" when it cannot name who struck it
  const by = !r.deletedBy || r.deletedBy === "Kisi" ? t("khata.someone") : r.deletedBy;
  const sub = struck
    ? t("khata.struckByWhen", { name: by, when: fmtWhen(r.deletedAt!) })
    : r.kind === "settlement" ? t("khata.settled") : r.kind === "bill" ? t("khata.billBy", { name: nameOf(r.payerId), n: r.shares.length }) : t("khata.paidN", { name: nameOf(r.payerId), n: r.shares.length });
  return (
    <m.li layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, height: 0 }} transition={soft} className="overflow-hidden">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-[var(--hover)]">
        <span className="min-w-0 flex-1">
          <span className={`wrap-any block font-semibold leading-snug ${struck ? "text-[var(--muted)] line-through" : ""}`}>
            {r.kind === "bill" && <ReceiptGlyph />}
            {titleOf(r, nameOf, t)}
          </span>
          <span className={`wrap-any block text-[15px] ${struck ? "font-semibold text-[var(--error)]" : "text-[var(--muted)]"}`}>{fmtDate(r.createdAt)} · {sub}</span>
        </span>
        <span className="shrink-0 text-right">
          <Money p={r.total} className={`num block font-semibold ${struck ? "text-[var(--muted)] line-through" : r.kind === "settlement" ? "text-[var(--green)]" : ""}`} />
          {r.state === "pending" && <span className="block text-sm text-[var(--muted)]">{t("sync.saving")}</span>}
        </span>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className={`mt-1 shrink-0 opacity-60 transition-transform ${open ? "rotate-180" : ""}`}><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <m.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden px-4">
            <ul className="text-[15px]">
              {r.shares.map((s) => (
                <li key={s.personId} className="flex justify-between gap-3 py-0.5">
                  <span className="wrap-any min-w-0">{r.kind === "settlement" ? t("khata.gotPaid", { name: nameOf(s.personId) }) : t("khata.shareOf", { name: nameOf(s.personId) })}</span>
                  <Money p={s.owed} className="num shrink-0" />
                </li>
              ))}
            </ul>
            {r.dishes && <p className="wrap-any mt-1 text-sm text-[var(--muted)]">{r.dishes}</p>}
            <div className="mt-2 flex flex-wrap items-center gap-2 pb-3">
              {r.state === "failed" && <button type="button" onClick={onRetry} className="btn btn-primary btn-sm">{t("khata.retry")}</button>}
              {!struck && r.state !== "pending" && <button type="button" onClick={onStrike} className="btn btn-danger btn-sm">{t("khata.strike")}</button>}
              {struck && r.canRestore && <button type="button" onClick={onRestore} className="btn btn-secondary btn-sm">{t("khata.restore")}</button>}
              {struck && r.canPurge && <button type="button" onClick={onPurge} className="btn btn-danger btn-sm">{t("khata.purge")}</button>}
              {struck && !r.canRestore && <p className="text-sm text-[var(--muted)]">{t("khata.restoreWho")}</p>}
            </div>
          </m.div>
        )}
      </AnimatePresence>
      {r.state === "failed" && !open && (
        <p className="px-4 pb-3 text-sm font-semibold text-[var(--error)]">
          {t("khata.notSent")} <button type="button" onClick={onRetry} className="tap underline underline-offset-4">{t("khata.retry")}</button>
        </p>
      )}
    </m.li>
  );
}

function ReceiptGlyph() {
  return (
    <svg width="14" height="16" viewBox="0 0 14 16" className="mr-1.5 inline-block align-[-2px]" aria-hidden="true">
      <path d="M2 1h10v14l-2-1.5L8 15l-1-1.5L6 15l-2-1.5L2 15z M4.5 5h5M4.5 8h5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function People({ people, me, changes, onEdit, onAdd, canAdd }: { people: Person[]; me: string | null; changes: Record<string, { by: string; at: string }>; onEdit: (p: Person) => void; onAdd: () => void; canAdd: boolean }) {
  const { t } = usePrefs();
  return (
    <section className="mt-6" aria-labelledby="kp-ppl">
      <h2 id="kp-ppl" className="text-lg font-bold">{t("khata.people")}</h2>
      <ul className="card mt-2 divide-y divide-[var(--line)]">
        {people.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onEdit(p)} className="flex min-h-14 w-full items-start gap-3 px-4 py-3 text-left hover:bg-[var(--hover)]">
              <Who p={p} />
              <span className="min-w-0 flex-1">
                <span className="wrap-any block font-semibold leading-snug">
                  {p.name}
                  {p.id === me && <span className="font-normal text-[var(--muted)]"> ({t("khata.you")})</span>}
                </span>
                <span className="wrap-any block text-[15px] text-[var(--muted)]">{p.vpa ?? t("khata.noVpa")}{p.userId && p.id !== me ? ` · ${t("khata.inGroup")}` : ""}</span>
                {changes[p.id] && <VpaNote change={changes[p.id]} className="mt-0.5" />}
              </span>
              <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" className="mt-0.5 shrink-0 opacity-70"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          </li>
        ))}
      </ul>
      {canAdd && <button type="button" onClick={onAdd} className="btn btn-secondary mt-2 w-full">{t("khata.addPerson")}</button>}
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
    <section className="card mt-6 p-4" aria-labelledby="kp-inv">
      <h2 id="kp-inv" className="text-lg font-bold">{t("khata.invite")}</h2>
      <p className="mt-0.5 text-[15px] text-[var(--muted)]">{t("khata.inviteHow")}</p>
      <p className="wrap-any mt-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[15px]">{origin ? link : `/g/${code}`}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={copy} className="btn btn-secondary btn-sm">{copied ? t("khata.copied") : t("khata.copyLink")}</button>
        <a href={`https://wa.me/?text=${encodeURIComponent(t("khata.inviteText", { name, link }))}`} target="_blank" rel="noopener" className="btn btn-secondary btn-sm">{t("khata.sendWhatsApp")}</a>
        <button type="button" disabled={busy} onClick={rotate} aria-describedby="kp-inv-new" className="btn btn-quiet btn-sm">{busy ? t("login.wait") : t("khata.newLink")}</button>
      </div>
      <p id="kp-inv-new" className="mt-1 text-sm text-[var(--muted)]">{t("khata.newLinkWhy")}</p>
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
    <section className="mt-6">
      <button type="button" disabled={busy} onClick={() => setSure(true)} className="btn btn-danger btn-sm">{busy ? t("login.wait") : t("khata.deleteGroup")}</button>
      <AnimatePresence>
        {sure && <Confirm title={t("khata.deleteGroup")} body={t("khata.deleteSure")} yes={t("khata.deleteYes")} danger onYes={go} onClose={() => setSure(false)} />}
      </AnimatePresence>
    </section>
  );
}

/* --------------------------- Add an expense --------------------------- */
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
  const total = toPaise(amt) ?? 0;
  const chosen = people.filter((p) => picked.includes(p.id));
  const split = splitExpense(total, chosen.map((p) => ({ id: p.id, seat: p.seat, weight: weights[p.id] ?? 1, amount: toPaise(exact[p.id] ?? "") ?? 0 })), mode);
  const shareOf = (id: string) => split.shares.find((s) => s.personId === id)?.owed ?? 0;
  const problem = !total ? t("khata.howMuchQ") : split.error ? t(split.error, { amount: money(split.gap ?? 0) }) : null;
  const save = () => {
    setTried(true);
    if (problem || !payer) return;
    // no name typed: the server files it as an expense, and every reader sees that in their own language
    onSave({ kind: "expense", payerId: payer, description: desc.trim().slice(0, 80), total, shares: split.shares });
  };
  const toggle = (id: string) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const payerName = people.find((p) => p.id === payer)?.name ?? "";
  const owed = split.shares.map((s) => s.owed);
  const lo = owed.length ? Math.min(...owed) : 0;
  const hi = owed.length ? Math.max(...owed) : 0;

  return (
    <Sheet title={t("khata.addExpense")} onClose={onClose}>
      <label htmlFor="kp-xdesc" className="mt-3 block font-semibold">{t("khata.what")}</label>
      <input id="kp-xdesc" data-autofocus value={desc} maxLength={80} placeholder={t("khata.whatPh")} autoComplete="off" onChange={(e) => setDesc(e.target.value)} className="field mt-1" />
      <label htmlFor="kp-xamt" className="mt-3 block font-semibold">{t("khata.amount")}</label>
      <div className="relative mt-1">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true">₹</span>
        <input id="kp-xamt" inputMode="decimal" value={amt} placeholder="0.00" onChange={(e) => setAmt(e.target.value.replace(/[^\d.]/g, "").slice(0, 10))} onKeyDown={(e) => e.key === "Enter" && save()} aria-invalid={tried && !total} className="field num pl-7" />
      </div>

      <fieldset className="mt-4">
        <legend className="font-semibold">{t("khata.whoPaid")}</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {people.map((p) => (
            <button key={p.id} type="button" aria-pressed={payer === p.id} onClick={() => setPayer(p.id)} className="chip">
              <Who p={p} />
              <span className="wrap-any clamp-2 min-w-0">{p.name}</span>
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="mt-4">
        <legend className="font-semibold">{t("khata.forWhom")}</legend>
        <div role="radiogroup" aria-label={t("khata.howSplit")} className="mt-1 grid grid-cols-3 gap-1 rounded-[12px] border-[1.5px] border-[var(--line-strong)] p-1">
          {(["equal", "shares", "exact"] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={mode === k} onClick={() => setMode(k)} className={`tap rounded-[9px] px-1 text-[15px] font-semibold leading-tight ${mode === k ? "bg-[var(--chip-on)] text-[var(--chip-on-text)]" : "hover:bg-[var(--hover)]"}`}>
              {k === "equal" ? t("khata.equal") : k === "shares" ? t("khata.shares") : t("khata.exact")}
            </button>
          ))}
        </div>
        <ul className="mt-2 divide-y divide-[var(--line)]">
          {people.map((p) => {
            const on = picked.includes(p.id);
            const w = weights[p.id] ?? 1;
            return (
              <li key={p.id} className="flex min-h-12 items-center gap-2 py-1">
                <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
                  <input type="checkbox" checked={on} onChange={() => toggle(p.id)} className="size-5 shrink-0 accent-[var(--primary)]" />
                  <span className="wrap-any clamp-2 min-w-0">{p.name}</span>
                </label>
                {on && mode === "shares" && (
                  <span className="flex shrink-0 items-center gap-1">
                    <button type="button" aria-label={t("khata.shareLess", { name: p.name })} disabled={w <= 1} className="btn btn-secondary w-11 px-0 text-xl" onClick={() => setWeights((x) => ({ ...x, [p.id]: Math.max(1, (x[p.id] ?? 1) - 1) }))}>−</button>
                    <span className="num w-6 text-center font-semibold" aria-live="polite">{w}</span>
                    <button type="button" aria-label={t("khata.shareMore", { name: p.name })} disabled={w >= 12} className="btn btn-secondary w-11 px-0 text-xl" onClick={() => setWeights((x) => ({ ...x, [p.id]: Math.min(12, (x[p.id] ?? 1) + 1) }))}>+</button>
                  </span>
                )}
                {on && mode === "exact" ? (
                  <span className="relative w-28 shrink-0">
                    <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true">₹</span>
                    <input inputMode="decimal" aria-label={t("khata.amountOf", { name: p.name })} value={exact[p.id] ?? ""} placeholder="0.00" onChange={(e) => setExact((x) => ({ ...x, [p.id]: e.target.value.replace(/[^\d.]/g, "").slice(0, 10) }))} className="field num pl-6 pr-2 text-right" />
                  </span>
                ) : on ? (
                  <Money p={shareOf(p.id)} className="num w-20 shrink-0 text-right text-[15px] text-[var(--muted)]" />
                ) : null}
              </li>
            );
          })}
        </ul>
      </fieldset>

      {(tried || mode === "exact") && problem && total > 0 && <p role="alert" className="mt-2 font-semibold text-[var(--error)]">{problem}</p>}
      {tried && !total && <p role="alert" className="mt-2 font-semibold text-[var(--error)]">{problem}</p>}
      {total > 0 && !problem && (
        <p className="mt-2 text-[15px]" aria-live="polite">
          {t("khata.paidSum", { name: payerName, amount: money(total) })}
          {mode === "equal" && owed.length > 1 && ` · ${t("khata.eachSum", { n: owed.length, amount: lo === hi ? money(lo) : t("table.orAmount", { a: money(lo), b: money(hi) }) })}`}
        </p>
      )}
      <div className="mt-5 flex gap-2">
        <button type="button" onClick={onClose} className="btn btn-secondary">{t("cancel")}</button>
        <button type="button" onClick={save} className="btn btn-primary flex-1">{t("khata.save")}</button>
      </div>
    </Sheet>
  );
}

function PersonSheet({ person, locked, onClose, onSave }: { person: Person | null; locked: boolean; onClose: () => void; onSave: (p: { id?: string; name: string; vpa: string | null }) => Promise<string | null> }) {
  const { t } = usePrefs();
  const [name, setName] = useState(person?.name ?? "");
  const [vpa, setVpa] = useState(person?.vpa ?? "");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!name.trim()) return setErr(t("khata.needName"));
    setBusy(true);
    const e = await onSave({ id: person?.id, name: name.trim().slice(0, 24), vpa: vpa.trim() || null });
    setBusy(false);
    if (e) return setErr(e);
    onClose();
  };
  return (
    <Sheet title={person ? person.name : t("khata.newPerson")} onClose={onClose}>
      {locked && person ? (
        // they joined with their own passkey: their name and UPI ID are theirs to change
        <div>
          <p className="wrap-any mt-2 text-[var(--muted)]">{person.vpa ?? t("khata.noVpa")}</p>
          <p className="mt-2 leading-snug">{person.name} {t("khata.lockedPerson")}</p>
          <button type="button" data-autofocus onClick={onClose} className="btn btn-primary mt-5 w-full">{t("khata.ok")}</button>
        </div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); save(); }}>
          <label htmlFor="kp-pn" className="mt-3 block font-semibold">{t("person.name")}</label>
          <input id="kp-pn" data-autofocus value={name} maxLength={24} autoComplete="off" onChange={(e) => { setName(e.target.value); setErr(""); }} className="field mt-1" />
          <label htmlFor="kp-pv" className="mt-3 block font-semibold">{t("khata.upiOptional")}</label>
          <input id="kp-pv" value={vpa} placeholder={t("room.vpaPh")} onChange={(e) => setVpa(e.target.value.trim())} inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby="kp-pv-hint" className="field mt-1" />
          <p id="kp-pv-hint" className="mt-1 text-sm text-[var(--muted)]">{t("khata.vpaWhy")}</p>
          {err && <p role="alert" className="mt-2 font-semibold text-[var(--error)]">{err}</p>}
          <div className="mt-5 flex gap-2">
            <button type="button" onClick={onClose} className="btn btn-secondary">{t("cancel")}</button>
            <button type="submit" disabled={busy} className="btn btn-primary flex-1">{busy ? t("login.wait") : t("save")}</button>
          </div>
        </form>
      )}
    </Sheet>
  );
}
