"use client";
import { AnimatePresence, m } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, fmtDate } from "@/lib/client";
import { Money } from "../art";
import { AppHeader, Sheet } from "../ui";
import { usePrefs } from "../Prefs";

const snap = { type: "spring", stiffness: 520, damping: 34 } as const;
export type GroupKind = "flat" | "lunch" | "trip" | "other";
export const KINDS: GroupKind[] = ["flat", "lunch", "trip", "other"];

export interface GroupCard { id: string; name: string; kind: GroupKind; role: "owner" | "editor"; people: number; entries: number; myNet: number | null; lastAt: string | null; pending?: boolean }
interface HistRoom { code: string; restaurant: string; createdAt: string; status: string; total: number; dishes: string; demo: boolean }
interface HistBill { id: string; groupId: string; groupName: string; description: string; createdAt: string; total: number; dishes: string; roomCode: string | null }
export interface History { rooms: HistRoom[]; bills: HistBill[] }

/** The server writes "Kharcha" when an expense has no name: show it in the reader's own words. */
export const expenseTitle = (description: string, fallback: string) => (!description.trim() || description.trim() === "Kharcha" ? fallback : description);

/** Signed in: your groups as a plain list, then the bills and expenses you have been part of. */
export function KhataHome({ user, groups: initial, history: firstHistory }: { user: { name: string; vpa: string | null }; groups: GroupCard[]; history: History }) {
  const { t } = usePrefs();
  const [groups, setGroups] = useState(initial);
  const [making, setMaking] = useState(false);
  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-24">
      <AppHeader />
      <div className="mt-6 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="display text-3xl">{t("khata.title")}</h1>
          <p className="mt-1 text-[var(--muted)]">{t("khata.sub")}</p>
        </div>
        <Profile user={user} />
      </div>

      <HowItWorks initiallyOpen={groups.length === 0} />

      <section aria-labelledby="kp-shelf" className="mt-6">
        <div className="flex items-center justify-between gap-3">
          <h2 id="kp-shelf" className="text-lg font-bold">{t("khata.shelf")}</h2>
          {groups.length > 0 && <button type="button" onClick={() => setMaking(true)} className="btn btn-secondary btn-sm shrink-0">+ {t("khata.newTiffin")}</button>}
        </div>
        {groups.length === 0 ? (
          <div className="card mt-2 p-4">
            <p className="leading-snug">{t("khata.emptyShelf")}</p>
            <button type="button" onClick={() => setMaking(true)} className="btn btn-primary mt-3 w-full text-lg">{t("khata.firstGroup")}</button>
          </div>
        ) : (
          <ul className="card mt-2 divide-y divide-[var(--line)]">
            {groups.map((g) => {
              const inner = (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="wrap-any clamp-2 block font-semibold leading-snug">{g.name}</span>
                    <span className="block text-[15px] text-[var(--muted)]">{t(`khata.kind.${g.kind}`)} · {t(g.people === 1 ? "group.peopleOne" : "group.people", { n: g.people })}</span>
                  </span>
                  {g.myNet != null && g.myNet !== 0 ? (
                    <span className="shrink-0 text-right leading-tight" style={{ color: g.myNet > 0 ? "var(--green)" : "var(--error)" }}>
                      <Money p={Math.abs(g.myNet)} className="num block font-bold" />
                      <span className="block text-sm font-semibold">{g.myNet > 0 ? t("khata.youGet") : t("khata.youOwe")}</span>
                    </span>
                  ) : g.myNet === 0 && g.entries > 0 ? (
                    <span className="shrink-0 text-sm font-semibold text-[var(--green)]">{t("khata.even")}</span>
                  ) : null}
                  <Chevron />
                </>
              );
              return (
                <li key={g.id}>
                  {g.pending ? (
                    <span aria-busy="true" className="flex min-h-14 items-center gap-3 px-4 py-3 opacity-60">{inner}</span>
                  ) : (
                    <Link href={`/khata/${g.id}`} className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-[var(--hover)]">{inner}</Link>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <HistoryBook first={firstHistory} />

      <AnimatePresence>
        {making && (
          <NewGroup
            onClose={() => setMaking(false)}
            onPending={(g) => setGroups((x) => [g, ...x])}
            onFailed={(id) => setGroups((x) => x.filter((g) => g.id !== id))}
          />
        )}
      </AnimatePresence>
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

/** Your name and UPI ID, sign out, and closing the account (asked again first). */
function Profile({ user }: { user: { name: string; vpa: string | null } }) {
  const { t } = usePrefs();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(user.name);
  const [vpa, setVpa] = useState(user.vpa ?? "");
  const [msg, setMsg] = useState("");
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const erase = async () => {
    setBusy(true);
    setMsg("");
    try {
      await api("/api/me", "DELETE");
      router.replace("/");
      router.refresh();
    } catch (e) {
      setMsg((e as Error).message);
      setBusy(false);
    }
  };
  const save = async () => {
    setMsg("");
    try {
      await api("/api/me", "PATCH", { name: name.trim() || undefined, vpa: vpa.trim() || null });
      setMsg(t("khata.savedMsg"));
      router.refresh();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const out = async () => {
    await api("/api/auth/logout", "POST", {}).catch(() => {});
    router.refresh();
  };
  const close = () => {
    setOpen(false);
    setClosing(false);
    setMsg("");
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" className="btn btn-secondary btn-sm max-w-[45%] shrink-0">
        <span className="min-w-0 truncate">{user.name}</span>
      </button>
      <AnimatePresence>
        {open && (
          <Sheet title={t("khata.account")} onClose={close}>
            <label htmlFor="kp-me-name" className="mt-3 block font-semibold">{t("login.name")}</label>
            <input id="kp-me-name" value={name} maxLength={40} autoComplete="nickname" onChange={(e) => setName(e.target.value)} className="field mt-1" />
            <label htmlFor="kp-me-vpa" className="mt-3 block font-semibold">{t("room.vpa")}</label>
            <input id="kp-me-vpa" value={vpa} onChange={(e) => setVpa(e.target.value.trim())} placeholder={t("room.vpaPh")} inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby="kp-me-vpa-hint" className="field mt-1" />
            <p id="kp-me-vpa-hint" className="mt-1 text-sm text-[var(--muted)]">{t("khata.vpaHint")}</p>
            {msg && <p role="status" className="mt-2 font-semibold">{msg}</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={out} className="btn btn-secondary">{t("login.logout")}</button>
              <button type="button" onClick={save} className="btn btn-primary flex-1">{t("khata.save")}</button>
            </div>
            {/* erasing the account: asked twice, in plain words, with what stays and what goes */}
            <div className="mt-5 border-t border-[var(--line)] pt-3">
              {!closing ? (
                <button type="button" onClick={() => setClosing(true)} className="btn-quiet tap -ml-2 text-[var(--error)]">{t("khata.closeAccount")}</button>
              ) : (
                <div role="alert" className="notice notice-error">
                  <p className="leading-snug">{t("khata.closeSure")}</p>
                  <p className="mt-1 text-sm leading-snug">{t("khata.closePasskey")}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={() => setClosing(false)} className="btn btn-secondary btn-sm">{t("khata.no")}</button>
                    <button type="button" disabled={busy} onClick={erase} className="btn btn-primary btn-sm flex-1">{busy ? t("login.wait") : t("khata.closeYes")}</button>
                  </div>
                </div>
              )}
            </div>
          </Sheet>
        )}
      </AnimatePresence>
    </>
  );
}

/** Every bill and expense you were part of, newest first, searchable by restaurant, date or dish. */
function HistoryBook({ first }: { first: History }) {
  const { t } = usePrefs();
  const [q, setQ] = useState("");
  const [h, setH] = useState(first);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    if (!q.trim()) {
      setH(first);
      setLoading(false);
      return;
    }
    const n = ++seq.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const r = await api<History>(`/api/me/history?q=${encodeURIComponent(q.trim())}`);
        if (n === seq.current) setH(r);
      } catch {}
      if (n === seq.current) setLoading(false);
    }, 250);
    return () => clearTimeout(timer);
  }, [q, first]);

  const status = (r: HistRoom) => (r.demo ? t("hist.sample") : r.status === "final" ? t("hist.final") : r.status === "closed" ? t("hist.closed") : t("hist.open"));
  const rows = [
    ...h.rooms.map((r) => ({ key: `r${r.code}`, at: r.createdAt, title: r.restaurant || t("step.bill"), sub: r.dishes, total: r.total, href: `/r/${r.code}`, tag: status(r) })),
    ...h.bills.filter((b) => !h.rooms.some((r) => r.code === b.roomCode)).map((b) => ({ key: `b${b.id}`, at: b.createdAt, title: expenseTitle(b.description, t("khata.expenseWord")), sub: b.dishes, total: b.total, href: `/khata/${b.groupId}`, tag: b.groupName })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <section aria-labelledby="kp-hist" className="mt-8">
      <h2 id="kp-hist" className="text-lg font-bold">{t("khata.history")}</h2>
      <label htmlFor="kp-hq" className="sr-only">{t("khata.searchLabel")}</label>
      <input id="kp-hq" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("khata.searchLabel")} autoComplete="off" className="field mt-2" />
      {loading && rows.length === 0 ? (
        <div className="card mt-2 divide-y divide-[var(--line)]" aria-busy="true">
          {[0, 1, 2].map((i) => <div key={i} className="px-4 py-3"><div className="ph h-5 w-1/2" /><div className="ph mt-2 h-4 w-1/3" /></div>)}
        </div>
      ) : rows.length === 0 ? (
        <p className="card mt-2 p-4 text-[var(--muted)]">{q ? t("khata.noMatch") : t("khata.noHistory")}</p>
      ) : (
        <ul className={`card mt-2 divide-y divide-[var(--line)] transition-opacity ${loading ? "opacity-60" : ""}`}>
          {rows.map((r) => (
            <li key={r.key}>
              <Link href={r.href} className="flex items-start gap-3 px-4 py-3 hover:bg-[var(--hover)]">
                <span className="min-w-0 flex-1">
                  <span className="wrap-any block font-semibold leading-snug">{r.title}</span>
                  <span className="wrap-any block text-[15px] text-[var(--muted)]">{fmtDate(r.at)}{r.tag ? ` · ${r.tag}` : ""}</span>
                  {r.sub && <span className="wrap-any clamp-2 block text-sm text-[var(--muted)]">{r.sub}</span>}
                </span>
                <Money p={r.total} className="num shrink-0 font-semibold" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A new group: its name, what kind it is, and the other people in it. Nothing is made before Create group. */
function NewGroup({ onClose, onPending, onFailed }: { onClose: () => void; onPending: (g: GroupCard) => void; onFailed: (id: string) => void }) {
  const { t } = usePrefs();
  const router = useRouter();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<GroupKind>("flat");
  const [people, setPeople] = useState<{ name: string; vpa: string }[]>([{ name: "", vpa: "" }]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!name.trim()) return setErr(t("khata.needGroupName"));
    const list = people.filter((p) => p.name.trim()).map((p) => ({ name: p.name.trim().slice(0, 24), vpa: p.vpa.trim() || null }));
    setBusy(true);
    setErr("");
    const temp = `pending-${Date.now()}`;
    onPending({ id: temp, name: name.trim(), kind, role: "owner", people: list.length + 1, entries: 0, myNet: null, lastAt: null, pending: true });
    try {
      const r = await api<{ id: string }>("/api/groups", "POST", { name: name.trim(), kind, people: list });
      router.push(`/khata/${r.id}`);
    } catch (e) {
      onFailed(temp);
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const more = () => setPeople((x) => [...x, { name: "", vpa: "" }]);
  return (
    <Sheet title={t("khata.newTiffin")} onClose={onClose}>
      <label htmlFor="kp-gname" className="mt-3 block font-semibold">{t("khata.groupName")}</label>
      <input id="kp-gname" data-autofocus value={name} maxLength={40} onChange={(e) => { setName(e.target.value); setErr(""); }} aria-describedby="kp-gname-hint" aria-invalid={!!err && !name.trim()} className="field mt-1" />
      <p id="kp-gname-hint" className="mt-1 text-sm text-[var(--muted)]">{t("khata.groupHint")}</p>

      <fieldset className="mt-4">
        <legend className="font-semibold">{t("khata.kindLabel")}</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className="chip chip-plain">{t(`khata.kind.${k}`)}</button>
          ))}
        </div>
      </fieldset>

      <fieldset className="mt-4">
        <legend className="font-semibold">{t("khata.whoElse")}</legend>
        <div className="mt-1 grid grid-cols-2 gap-2 text-sm text-[var(--muted)]" aria-hidden="true">
          <span>{t("person.name")}</span>
          <span>{t("khata.upiOptional")}</span>
        </div>
        <ul className="mt-1 space-y-2">
          {people.map((p, i) => (
            <li key={i} className="grid grid-cols-2 gap-2">
              <input value={p.name} maxLength={24} placeholder={t("khata.friendN", { n: i + 1 })} aria-label={t("khata.friendNName", { n: i + 1 })} autoComplete="off"
                onChange={(e) => setPeople((x) => x.map((y, k) => (k === i ? { ...y, name: e.target.value } : y)))}
                onKeyDown={(e) => { if (e.key === "Enter" && p.name.trim() && i === people.length - 1 && people.length < 19) more(); }}
                className="field min-w-0" />
              <input value={p.vpa} aria-label={t("khata.friendNVpa", { n: i + 1 })} inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off"
                onChange={(e) => setPeople((x) => x.map((y, k) => (k === i ? { ...y, vpa: e.target.value } : y)))}
                className="field min-w-0" />
            </li>
          ))}
        </ul>
        {people.length < 19 && <button type="button" onClick={more} className="btn-quiet tap -ml-2 mt-1">{t("khata.addPerson")}</button>}
      </fieldset>

      {err && <p role="alert" className="mt-2 font-semibold text-[var(--error)]">{err}</p>}
      <div className="mt-5 flex gap-2">
        <button type="button" onClick={onClose} className="btn btn-secondary">{t("cancel")}</button>
        <button type="button" disabled={busy} onClick={save} className="btn btn-primary flex-1">{busy ? t("login.wait") : t("khata.create")}</button>
      </div>
    </Sheet>
  );
}

/** Three plain steps for anyone opening Groups for the first time. Open when there are no groups yet. */
export function HowItWorks({ initiallyOpen = true }: { initiallyOpen?: boolean }) {
  const { t } = usePrefs();
  const [open, setOpen] = useState(initiallyOpen);
  const steps = ["khata.step1", "khata.step2", "khata.step3"] as const;
  return (
    <section className="card mt-4 px-3 pb-1 pt-1">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="tap flex w-full items-center justify-between gap-2 text-left">
        <span className="text-lg font-bold">{t("khata.how")}</span>
        <m.svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" animate={{ rotate: open ? 180 : 0 }} transition={snap}>
          <path d="M4 7l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </m.svg>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <m.ol key="steps" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22 }} className="overflow-hidden">
            {steps.map((k, i) => (
              <li key={k} className="flex items-start gap-3 border-t border-[var(--line)] py-2">
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--chip-on)] text-sm font-bold text-[var(--chip-on-text)]" aria-hidden="true">{i + 1}</span>
                <p className="pt-0.5 text-base leading-snug">{t(k)}</p>
              </li>
            ))}
          </m.ol>
        )}
      </AnimatePresence>
    </section>
  );
}
