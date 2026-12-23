"use client";
// The live room. The person who paid sees who owes what and who has paid; each friend picks their name, ticks what
// they had, and pays their exact share by UPI.
import { AnimatePresence, m } from "motion/react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { kvGet, kvSet } from "@/lib/draft";
import { amountParam, chargeAmount, rupees, scopeTotal, toPaise, type Charge } from "@/lib/money";
import { problemsOf } from "@/lib/money/check";
import type { Key } from "@/lib/i18n";
import { errText } from "@/lib/words";
import { actorTag, applyOp, billOf, isSettled, owedOf, paidOf, type Actor, type Op, type Snapshot } from "@/lib/room/ops";
import { upiName } from "@/lib/upi";
import { Money } from "./art";
import { usePrefs } from "./Prefs";
import { AppHeader, Confirm, DemoGuide, NameLimit, PersonBadge, Sheet, StepHeader, Tick, badgesFor, fitName, useSnack } from "./ui";

type Snap = Snapshot & { me: Actor };
export const money = (p: number) => `${p < 0 ? "−" : ""}₹${rupees(Math.abs(p))}`;

// The host's screens are their own download: a friend opening the link on mobile data never fetches them.
const HostRoom = dynamic(() => import("./RoomHost").then((r) => r.HostRoom));

/** The host's seat may still carry a placeholder ("You", or "Main" in older bills): friends see the payee's name. */
export function seatName(v: Pick<Snap, "hostMemberId" | "payeeName">, mm: { id: string; name: string }) {
  return mm.id === v.hostMemberId && /^(main|you|aap|आप)$/i.test(mm.name.trim()) && v.payeeName?.trim() ? v.payeeName.trim() : mm.name;
}

function devHeader(): Record<string, string> {
  try {
    const t = localStorage.getItem("kp_dev");
    return t ? { "x-kp-dev": t } : {};
  } catch {
    return {};
  }
}

/** A QR code, drawn by a library that is fetched only when a code is first shown. */
export function Qr({ text, label, className }: { text: string; label: string; className: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let on = true;
    import("qrcode-generator").then(({ default: qrcode }) => {
      if (!on) return;
      const q = qrcode(0, "M");
      q.addData(text);
      q.make();
      setSvg(q.createSvgTag({ cellSize: 3, margin: 2, scalable: true }));
    }).catch(() => {});
    return () => {
      on = false;
    };
  }, [text]);
  return <div className={`aspect-square ${className}`} role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} />;
}

/**
 * Server snapshot + optimistic outbox, polled with ETag/304. The outbox is kept in IndexedDB, so taps made offline
 * survive a reload and replay when the network returns. `preview` is the host looking at the friend's page: it
 * polls as a stranger and never sends anything. `onRejected` hears why the server turned a tap down.
 */
function useRoom(initial: Snap, preview = false, onRejected?: (reason: string) => void) {
  /** a sample room looked at as a friend: taps work on this screen only and are never sent */
  const sim = preview && initial.isDemo;
  const [server, setServer] = useState(initial);
  const [outbox, setOutbox] = useState<Op[]>([]);
  const [failed, setFailed] = useState(false);
  const lastChange = useRef(Date.now());
  const sending = useRef(false);
  const epoch = useRef(0);
  const latest = useRef(server);
  latest.current = server;
  const rejectRef = useRef(onRejected);
  rejectRef.current = onRejected;
  const adopt = useCallback((s: Snap) => {
    epoch.current += 1;
    lastChange.current = Date.now();
    latest.current = s;
    setServer(s);
  }, []);
  const take = useCallback((s: Snap, sentAt: number) => {
    if (sentAt !== epoch.current) return false;
    const cur = latest.current;
    if (cur.me.memberId && !s.me.memberId && !s.me.isHost && s.version <= cur.version) return false;
    latest.current = s;
    setServer(s);
    return true;
  }, []);
  const restored = useRef(false);
  const boxKey = `outbox:${initial.code}`;

  useEffect(() => {
    if (preview) return;
    kvGet<Op[]>(boxKey)
      .then((saved) => {
        if (saved?.length) setOutbox((cur) => [...saved.filter((a) => !cur.some((b) => b.opId === a.opId)), ...cur]);
      })
      .catch(() => {})
      .finally(() => {
        restored.current = true;
        setOutbox((cur) => [...cur]);
      });
  }, [boxKey, preview]);
  useEffect(() => {
    if (restored.current) kvSet(boxKey, outbox).catch(() => {});
  }, [outbox, boxKey]);

  const view: Snap = (() => {
    let s = server as Snap;
    for (const op of outbox) {
      const r = applyOp(s, op, s.me);
      if (r.ok) s = { ...s, ...r.state };
    }
    return { ...s, bill: billOf(s) };
  })();

  const flush = useCallback(async () => {
    if (sim || sending.current || !outbox.length) return;
    sending.current = true;
    const batch = outbox.slice(0, 20);
    let delay = 1000;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const sentAt = epoch.current;
        const r = await fetch(`/api/r/${server.code}/ops`, { method: "POST", headers: { "Content-Type": "application/json", ...devHeader() }, body: JSON.stringify({ baseVersion: server.version, ops: batch }) });
        if (r.ok) {
          const j = (await r.json()) as { snapshot: Snap; rejected?: { reason: string }[] };
          take(j.snapshot, sentAt);
          setOutbox((o) => o.filter((x) => !batch.some((b) => b.opId === x.opId)));
          setFailed(false);
          lastChange.current = Date.now();
          if (j.rejected?.length) rejectRef.current?.(j.rejected[0].reason);
          break;
        }
        if (r.status < 500 && r.status !== 429) {
          setOutbox((o) => o.filter((x) => !batch.some((b) => b.opId === x.opId)));
          break;
        }
      } catch {}
      if (attempt === 5) setFailed(true);
      await new Promise((res) => setTimeout(res, delay));
      delay = Math.min(delay * 2, 60000);
    }
    sending.current = false;
  }, [outbox, server.code, server.version, take, sim]);

  useEffect(() => {
    flush();
  }, [flush]);
  useEffect(() => {
    const on = () => flush();
    window.addEventListener("online", on);
    return () => window.removeEventListener("online", on);
  }, [flush]);

  // polling: 2s for 30s after a change, then 5s, 10s after 2 min; paused when hidden; stops when the bill is done
  useEffect(() => {
    if (sim) return;
    let timer: ReturnType<typeof setTimeout>;
    let stop = false;
    const done = () => server.status === "closed" || (server.status === "final" && isSettled(server));
    const tick = async () => {
      if (stop) return;
      if (!document.hidden && !done()) {
        try {
          const sentAt = epoch.current;
          const r = await fetch(`/api/r/${server.code}?v=${encodeURIComponent(`${server.version}.${actorTag(server.me)}`)}${preview ? "&as=guest" : ""}`, { headers: devHeader(), cache: "no-store" });
          if (stop) return;
          if (r.status === 200) {
            const j = (await r.json()) as Snap;
            if (!stop && take(j, sentAt)) lastChange.current = Date.now();
          }
        } catch {}
      }
      if (stop) return;
      const idle = Date.now() - lastChange.current;
      timer = setTimeout(tick, idle < 30000 ? 2000 : idle < 120000 ? 5000 : 10000);
    };
    timer = setTimeout(tick, 2000);
    const vis = () => { if (!document.hidden) { clearTimeout(timer); tick(); } };
    document.addEventListener("visibilitychange", vis);
    return () => { stop = true; clearTimeout(timer); document.removeEventListener("visibilitychange", vis); };
  }, [server, preview, take, sim]);

  const send = (op: Omit<Op, "opId">) => {
    if (preview && !sim) return;
    lastChange.current = Date.now();
    setOutbox((o) => [...o, { ...op, opId: crypto.randomUUID() } as Op]);
  };
  /** In a sample room's friend view: look at the room as this friend. */
  const actAs = useCallback((memberId: string) => setServer((s) => ({ ...s, me: { isHost: false, memberId } })), []);
  return { view, adopt, send, pending: outbox.length, failed, retry: flush, preview, sim, actAs };
}
export type RoomApi = ReturnType<typeof useRoom>;

export function Room({ initial, preview = false }: { initial: Snap; preview?: boolean }) {
  const { t } = usePrefs();
  const snack = useSnack();
  const room = useRoom(initial, preview, (reason) => {
    const k = `op.${reason}`;
    const s = t(k as Key);
    snack.show(s !== k ? s : t("op.generic"));
  });
  // this phone handed the host controls to another phone: it stays on the bill as a viewer
  const wasHost = useRef(initial.me.isHost && !preview);
  const host = room.view.me.isHost && !preview;
  return (
    <>
      {room.view.status === "closed" ? <ClosedRoom room={room} host={host} /> : host ? <HostRoom room={room} /> : <GuestRoom room={room} handedOver={wasHost.current} />}
      {snack.node}
    </>
  );
}

/**
 * A closed bill, the same plain page for everyone: no seats, no dishes, no Undo and no Pay, because the server
 * takes no more taps. The names were erased on close, so nobody is named. The host sees what came in and what is
 * still owed; a friend is never told the bill "has been paid" unless every share really was.
 */
function ClosedRoom({ room, host }: { room: RoomApi; host: boolean }) {
  const { t } = usePrefs();
  const v = room.view;
  const total = v.printedTotal ?? v.bill.computedTotal;
  const friends = v.members.filter((mm) => mm.id !== v.hostMemberId);
  const collected = friends.reduce((a, mm) => a + paidOf(v.payments[mm.id]), 0);
  const owed = friends.reduce((a, mm) => a + Math.max(0, owedOf(v, v.bill, mm.id)), 0);
  const settled = isSettled(v);
  const me = !host ? v.me.memberId : null;
  const mine = me ? v.payments[me] : undefined;
  const myShare = me ? (v.bill.perMember[me]?.total ?? 0) : 0;
  const myLine = !me || myShare <= 0
    ? ""
    : mine?.state === "received" || mine?.state === "cash"
      ? t("closed.youPaid", { amount: money(myShare) })
      : mine?.state === "sent"
        ? t("closed.youSent", { amount: money(mine.sentAmount ?? myShare) })
        : t("closed.yourShare", { amount: money(myShare) });
  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-24">
      <AppHeader />
      <h1 className="display wrap-any mt-6 text-3xl">{t("closed.title")}</h1>
      <p className="wrap-any mt-1 text-lg text-[var(--muted)]">{v.restaurant ? t("closed.billAt", { place: v.restaurant, total: money(total) }) : t("closed.bill", { total: money(total) })}</p>
      {host ? (
        <section className="card mt-5 p-4" aria-label={t("closed.summary")}>
          <p className="flex items-baseline justify-between gap-3 text-lg"><span>{t("closed.collected")}</span><Money p={collected} className="num font-bold" /></p>
          {owed > 0 && <p className="mt-1 flex items-baseline justify-between gap-3 text-lg"><span>{t("closed.stillOwed")}</span><Money p={owed} className="num font-bold" /></p>}
          <p className="mt-3 text-[15px] text-[var(--muted)]">{settled ? t("closed.allPaid") : t("closed.hostRest")}</p>
        </section>
      ) : (
        <section className="card mt-5 p-4">
          {myLine && <p className="mb-2 text-lg font-semibold">{myLine}</p>}
          <p className="text-lg leading-snug">{settled ? t("closed.allPaid") : t("closed.friendRest")}</p>
        </section>
      )}
      <a href="/" className={`btn mt-5 w-full text-lg ${host ? "btn-primary" : "btn-secondary"}`}>{host ? t("nav.newBill") : t("closed.goHome")}</a>
    </main>
  );
}

export function SyncDot({ room }: { room: RoomApi }) {
  const { t } = usePrefs();
  // a friend's page looked at from the host's phone (and the sample) sends nothing, so there is nothing to save
  if (room.preview) return null;
  return (
    <p className="flex items-center gap-2 text-sm text-[var(--muted)]" aria-live="polite">
      <span className="inline-block size-2.5 rounded-full" style={{ background: room.failed ? "var(--error)" : room.pending ? "var(--muted)" : "var(--green)" }} />
      {room.failed ? <button type="button" className="btn-quiet tap text-sm" onClick={room.retry}>{t("sync.retry")}</button> : room.pending ? t("sync.saving") : t("sync.saved")}
    </p>
  );
}

/* --------------------------- friend --------------------------- */
function GuestRoom({ room, handedOver }: { room: RoomApi; handedOver: boolean }) {
  const { t } = usePrefs();
  const v = room.view;
  const me = v.me.memberId;
  const host = v.members.find((mm) => mm.id === v.hostMemberId);
  const payee = v.payeeName?.trim() || (host ? seatName(v, host) : t("host"));
  const total = v.printedTotal ?? v.bill.computedTotal;
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("handover")) {
      setStale(true);
      window.history.replaceState(null, "", window.location.pathname);
    }
    // the sample's "See what Zoya sees" opens the room as that friend
    const seat = Number(q.get("seat"));
    const mm = room.sim && seat ? v.members.find((x) => x.seat === seat && x.id !== v.hostMemberId) : undefined;
    if (mm) room.actAs(mm.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const closed = v.status === "closed";
  const meName = v.members.find((x) => x.id === me)?.name;
  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-40">
      <AppHeader />
      {room.sim && !closed ? (
        <section className="notice notice-warn mt-2">
          <p className="font-semibold">{meName ? t("demo.friendNote", { name: meName }) : t("room.previewNote")}</p>
          <a href={`/r/${v.code}`} className="btn btn-secondary btn-sm mt-2 bg-transparent">{t("demo.backHost", { name: payee })}</a>
        </section>
      ) : (
        <>
          {v.isDemo && !closed && <p className="notice notice-warn mt-2 font-semibold">{t("room.demoNote")}</p>}
          {room.preview && <p className="notice notice-warn mt-2">{t("room.previewNote")}</p>}
        </>
      )}
      {handedOver && <p role="status" className="notice notice-ok mt-2">{t("room.handedOver")}</p>}
      {stale && <p role="alert" className="notice notice-error mt-2">{t("room.handoverStale")}</p>}
      {closed && <p className="notice notice-error mt-2">{t("room.closed")}</p>}
      {me ? <Joined room={room} payee={payee} /> : (
        <>
          {/* a closed room has had its names erased: no "Seat 1 paid" */}
          <h1 className="wrap-any mt-4 text-[1.6rem] font-bold leading-tight">{v.restaurant ? t("guest.paid", { name: payee, total: money(total), place: v.restaurant }) : t("guest.paidNoPlace", { name: payee, total: money(total) })}</h1>
          {!handedOver && <JoinBox room={room} />}
          <details className="card mt-4 p-3">
            <summary className="tap flex cursor-pointer items-center font-semibold">{t("guest.whatOrdered", { n: v.items.length })}</summary>
            <ul className="mt-1 divide-y divide-[var(--line)]">
              {v.items.map((it) => (
                <li key={it.id} className="flex justify-between gap-3 py-1.5"><span className="wrap-any min-w-0">{it.qty > 1 ? `${it.qty} x ` : ""}{it.name}</span><Money p={it.amount} className="num shrink-0" /></li>
              ))}
            </ul>
          </details>
        </>
      )}
    </main>
  );
}

/** Pick your name (one tap joins), or type it if you are not on the list. */
function JoinBox({ room }: { room: RoomApi }) {
  const { t } = usePrefs();
  const v = room.view;
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [err, setErr] = useState("");
  const seats = v.members.filter((mm) => !mm.joined && mm.id !== v.hostMemberId);
  const badges = badgesFor(v.members);
  const join = async (seat: string | null, as: string) => {
    if (room.sim && seat) return room.actAs(seat);
    if (room.preview || busy) return;
    setBusy(seat ?? "new");
    setErr("");
    setSlow(false);
    const slowTimer = setTimeout(() => setSlow(true), 3000);
    try {
      const r = await fetch(`/api/r/${v.code}/join`, { method: "POST", headers: { "Content-Type": "application/json", ...devHeader() }, body: JSON.stringify({ name: as, seat }) });
      const j = (await r.json().catch(() => ({}))) as Snap & { error?: string; code?: string; devToken?: string };
      if (!r.ok) throw new Error(errText(j, t));
      try { if (j.devToken) localStorage.setItem("kp_dev", j.devToken); } catch {}
      room.adopt(j);
    } catch (e) {
      setErr(e instanceof TypeError ? t("err.network") : (e as Error).message || t("err.generic"));
    } finally {
      clearTimeout(slowTimer);
      setBusy(null);
      setSlow(false);
    }
  };
  if (v.status === "closed") return null;
  return (
    <section className="mt-3">
      <p className="text-lg text-[var(--muted)]">{seats.length ? t("guest.pick") : t("guest.type")}</p>
      {seats.length > 0 && (
        <ul className="mt-3 grid gap-2 min-[420px]:grid-cols-2">
          {seats.map((p) => (
            <li key={p.id}>
              <button type="button" disabled={!!busy || (room.preview && !room.sim)} onClick={() => join(p.id, p.name)} className="btn btn-secondary w-full justify-start gap-3 text-left text-lg">
                <PersonBadge seat={p.seat} label={badges[p.id]} size={32} />
                <span className="wrap-any clamp-2 min-w-0 flex-1">{busy === p.id ? t("guest.joining") : p.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!room.sim && <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) join(null, name.trim()); }} className="mt-4">
        <label htmlFor="kp-gname" className="block font-semibold">{seats.length ? t("guest.notListed") : t("guest.yourName")}</label>
        <div className="mt-1 flex gap-2">
          <input id="kp-gname" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} autoComplete="given-name" className="field min-w-0 flex-1" />
          <button type="submit" disabled={!name.trim() || !!busy || room.preview} className="btn btn-primary shrink-0">{busy === "new" ? t("guest.joining") : t("guest.join")}</button>
        </div>
        <NameLimit value={name} />
      </form>}
      {slow && <p role="status" className="mt-2 text-[var(--muted)]">{t("guest.slow")}</p>}
      {err && <p role="alert" className="notice notice-error mt-2">{err}</p>}
    </section>
  );
}

/** How many of a shared line this person had: a whole count when the shares make one, else null. */
export function countOf(weight: number, of: number, qty: number): number | null {
  const n = (weight * qty) / of;
  return Number.isInteger(n) ? n : null;
}

function Joined({ room, payee }: { room: RoomApi; payee: string }) {
  const { t } = usePrefs();
  const v = room.view;
  const me = v.me.memberId!;
  const mb = v.bill.perMember[me];
  const pay = v.payments[me] ?? { state: "unpaid" as const, amount: null, sentAt: null, confirmedAt: null };
  const paid = paidOf(pay);
  const owed = owedOf(v, v.bill, me);
  const locked = v.status !== "open";
  const canClaim = !locked && pay.state === "unpaid" && (!room.preview || room.sim);
  const [more, setMore] = useState<Set<string>>(new Set());
  const share = mb?.total ?? 0;
  const mineName = v.members.find((x) => x.id === me)?.name ?? "";
  /** the leftover paise of rounding that landed on this person, one per dish or charge */
  const coins = v.bill.bonuses.filter((b) => b.memberId === me);
  return (
    <>
      <section className="mt-3">
        <p className="text-[var(--muted)]">{t("guest.hi", { name: mineName })}</p>
        <h1 className="text-[1.6rem] font-bold leading-tight">{t("guest.yourShare")} <span className="num">{money(share)}</span></h1>
        <p className="wrap-any text-[var(--muted)]">{v.restaurant ? t("guest.at", { place: v.restaurant, name: payee }) : t("guest.atNoPlace", { name: payee })}</p>
      </section>
      <PayBox room={room} payee={payee} owed={owed} paid={paid} />
      <section className="card mt-4 p-3" aria-labelledby="kp-had">
        <h2 id="kp-had" className="text-lg font-bold">{t("guest.whatHad")}</h2>
        <p className="text-[15px] text-[var(--muted)]">{canClaim ? t("guest.tapHad") : pay.state === "sent" ? t("guest.sentLocked") : pay.state !== "unpaid" ? t("guest.paidLocked", { name: payee }) : t("guest.lockedNote", { name: payee })}</p>
        <ul className="mt-2 divide-y divide-[var(--line)]">
          {v.items.map((it) => {
            const cl = v.claims.filter((c) => c.itemId === it.id);
            const mine = cl.find((c) => c.memberId === me);
            const W = cl.reduce((a, c) => a + c.weight, 0);
            const line = mb?.lines.find((l) => l.itemId === it.id);
            const others = cl.filter((c) => c.memberId !== me).map((c) => v.members.find((x) => x.id === c.memberId)).filter(Boolean).map((x) => seatName(v, x!));
            return (
              <li key={it.id} className="py-2">
                <div className="flex items-start gap-3">
                  <button type="button" aria-pressed={!!mine} disabled={!canClaim} onClick={() => room.send(mine ? { type: "unclaim", itemId: it.id, memberId: me } : { type: "claim", itemId: it.id, memberId: me })}
                    className="flex min-h-11 min-w-0 flex-1 items-start gap-3 text-left disabled:cursor-default">
                    <span className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-md border-2 ${mine ? "border-[var(--chip-on)] bg-[var(--chip-on)] text-[var(--chip-on-text)]" : "border-[var(--line-strong)]"}`} aria-hidden="true">
                      {mine && <svg width="14" height="14" viewBox="0 0 14 14"><path d="M3 7.4 5.8 10 11 4.4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="wrap-any block font-semibold leading-snug">{it.qty > 1 ? `${it.qty} x ` : ""}{it.name}</span>
                      <span className="block text-[15px] text-[var(--muted)]">{others.length ? t(mine ? "guest.alsoHad" : "guest.hadIt", { list: others.join(", ") }) : cl.length ? "" : t("guest.nobodyYet")}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <Money p={it.amount} className="num block" />
                      {mine && line && <span className="num block text-sm font-semibold">{t("guest.yours", { amount: money(line.share) })}</span>}
                    </span>
                  </button>
                </div>
                {/* a shared plate of several: the even share is the default, "more than my share" opens the count */}
                {canClaim && mine && it.qty > 1 && cl.length > 1 && !more.has(it.id) && mine.weight === 1 && (
                  <button type="button" onClick={() => setMore((s) => new Set(s).add(it.id))} className="btn-quiet tap ml-7 text-[15px]">{t("guest.hadMoreQ")}</button>
                )}
                {canClaim && mine && it.qty > 1 && cl.length > 1 && (more.has(it.id) || mine.weight > 1) && (
                  <div className="ml-9 mt-1 flex flex-wrap items-center gap-2 text-[15px]">
                    <span>{countOf(mine.weight, W, it.qty) != null ? t("guest.youHad", { n: countOf(mine.weight, W, it.qty)!, of: it.qty }) : t("guest.youShares", { amount: money(line?.share ?? 0) })}</span>
                    <button type="button" aria-label={t("guest.hadLess")} disabled={mine.weight <= 1} className="btn btn-secondary btn-sm w-11 px-0" onClick={() => room.send({ type: "set_weight", itemId: it.id, memberId: me, weight: mine.weight - 1 })}>−</button>
                    <button type="button" aria-label={t("guest.hadMore")} disabled={mine.weight >= 12} className="btn btn-secondary btn-sm w-11 px-0" onClick={() => room.send({ type: "set_weight", itemId: it.id, memberId: me, weight: mine.weight + 1 })}>+</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <SyncDot room={room} />
      </section>
      {mb && (mb.lines.length > 0 || Object.keys(mb.charges).length > 0) && (
        <details className="card mt-4 p-3">
          <summary className="tap flex cursor-pointer items-center font-semibold">{t("guest.howWorked")}</summary>
          <ul className="mt-1 space-y-0.5 text-[15px]">
            {mb.lines.map((l) => <li key={l.itemId} className="flex justify-between gap-2"><span className="wrap-any min-w-0">{v.items.find((i) => i.id === l.itemId)?.name}{l.of > l.weight ? ` (${l.weight}/${l.of})` : ""}</span><Money p={l.share} className="num shrink-0" /></li>)}
            {Object.entries(mb.charges).map(([cid, a]) => <li key={cid} className="flex justify-between gap-2 text-[var(--muted)]"><span className="wrap-any min-w-0">{v.charges.find((c) => c.id === cid)?.label || t("charges.roundoff")}</span><Money p={a} sign className="num shrink-0" /></li>)}
            <li className="flex justify-between gap-2 border-t border-[var(--line)] pt-1 font-bold"><span>{t("guest.total")}</span><Money p={share} className="num" /></li>
          </ul>
          {coins.length > 0 && <p className="mt-1 text-sm text-[var(--muted)]">{t(coins.length === 1 ? "charges.roundingOne" : "charges.rounding", { n: coins.length, list: coins.map((b) => b.label).join(", ") })}</p>}
        </details>
      )}
    </>
  );
}

/** What this friend has to do about money right now, in one card. */
function PayBox({ room, payee, owed, paid }: { room: RoomApi; payee: string; owed: number; paid: number }) {
  const { t } = usePrefs();
  const v = room.view;
  const me = v.me.memberId!;
  const pay = v.payments[me] ?? { state: "unpaid" as const, amount: null, sentAt: null, confirmedAt: null };
  const [ask, setAsk] = useState(false);
  const [qr, setQr] = useState(false);
  const [copied, setCopied] = useState(false);
  const tapped = useRef(0);
  const cardRef = useRef<HTMLElement>(null);
  const vpa = v.vpa ?? "";
  useEffect(() => {
    const on = () => { if (!document.hidden && tapped.current && Date.now() - tapped.current < 600000) setAsk(true); };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  const rejected = pay.state !== "sent" && !!pay.rejectedAt;
  useEffect(() => {
    if (rejected) cardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [rejected, pay.rejectedAt]);
  const share = v.bill.perMember[me]?.total ?? 0;
  if (room.preview && !room.sim) return null;

  let body: React.ReactNode;
  if (share <= 0 && paid === 0) {
    body = <p>{t("pay.nothingYet")}</p>;
  } else if (pay.state === "sent") {
    body = (
      <>
        <p className="font-semibold">{t("pay.sentWaiting", { amount: money(pay.sentAmount ?? owed), name: payee })}</p>
        <button type="button" onClick={() => room.send({ type: "unmark_sent", memberId: me })} className="btn-quiet tap -ml-2 text-[15px]">{t("pay.undoSent")}</button>
      </>
    );
  } else if (owed <= 0 && paid > 0) {
    body = owed === 0 ? (
      <p className="flex items-center gap-2 font-semibold text-[var(--green)]"><Tick size={22} />{t("pay.done", { amount: money(paid), name: payee })}</p>
    ) : (
      <p>{t("pay.refund", { paid: money(paid), amount: money(-owed), name: payee })}</p>
    );
  } else {
    const url = `upi://pay?pa=${encodeURIComponent(vpa)}&pn=${encodeURIComponent(upiName(payee, "Host"))}&am=${amountParam(owed)}&cu=INR&tn=${encodeURIComponent(`KhayaPiya ${v.code}`.slice(0, 40))}`;
    body = (
      <>
        {rejected && <p role="alert" className="notice notice-error mb-3">{t("pay.rejected", { name: payee })}</p>}
        {paid > 0 && <p className="mb-2">{t("pay.more", { paid: money(paid), amount: money(owed) })}</p>}
        {v.isDemo ? (
          <button type="button" onClick={() => room.send({ type: "mark_sent", memberId: me })} className="btn btn-primary w-full text-lg">{t("pay.demoCta", { amount: money(owed) })}</button>
        ) : (
          <>
            <a href={url} onClick={() => (tapped.current = Date.now())} className="btn btn-primary w-full text-lg">{t("pay.cta", { amount: money(owed) })}</a>
            <p className="mt-1 text-center text-sm text-[var(--muted)]">{t("pay.ctaSub", { name: payee })}</p>
            <div className="mt-2 flex flex-wrap justify-center gap-x-3">
              <button type="button" onClick={() => setAsk(true)} className="btn-quiet tap text-[15px]">{t("pay.didSend")}</button>
              <button type="button" aria-expanded={qr} onClick={() => setQr(!qr)} className="btn-quiet tap text-[15px]">{qr ? t("pay.hideQr") : t("pay.otherPhone")}</button>
            </div>
            {qr && (
              <div className="mt-2 flex flex-col items-center gap-2">
                <Qr className="w-48 rounded-lg bg-white p-2" label={t("pay.qrAlt", { amount: money(owed), name: payee })} text={url} />
                <p className="text-sm text-[var(--muted)]">{v.vpaMasked}</p>
                <button type="button" className="btn btn-secondary btn-sm" onClick={async () => { await navigator.clipboard.writeText(vpa).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? t("copied") : t("pay.copy")}</button>
              </div>
            )}
          </>
        )}
      </>
    );
  }
  return (
    <section ref={cardRef} className="card mt-4 scroll-mt-20 p-4" aria-label={t("pay.label")}>
      {body}
      <AnimatePresence>
        {ask && (
          <Confirm title={t("pay.ask", { amount: money(owed), name: payee })} yes={t("pay.yes")} onYes={() => room.send({ type: "mark_sent", memberId: me })} onClose={() => setAsk(false)} />
        )}
      </AnimatePresence>
    </section>
  );
}

