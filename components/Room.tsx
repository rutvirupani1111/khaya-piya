"use client";
// The live room. The person who paid sees who owes what and who has paid; each friend picks their name, ticks what
// they had, and pays their exact share by UPI.
import { AnimatePresence, m } from "motion/react";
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
const money = (p: number) => `${p < 0 ? "−" : ""}₹${rupees(Math.abs(p))}`;

/** The host's seat may still carry a placeholder ("You", or "Main" in older bills): friends see the payee's name. */
function seatName(v: Pick<Snap, "hostMemberId" | "payeeName">, mm: { id: string; name: string }) {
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
function Qr({ text, label, className }: { text: string; label: string; className: string }) {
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
type RoomApi = ReturnType<typeof useRoom>;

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

function SyncDot({ room }: { room: RoomApi }) {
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
          <h1 className="mt-4 text-[1.6rem] font-bold leading-tight">{v.restaurant ? t("guest.paid", { name: payee, total: money(total), place: v.restaurant }) : t("guest.paidNoPlace", { name: payee, total: money(total) })}</h1>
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
function countOf(weight: number, of: number, qty: number): number | null {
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
  return (
    <>
      <section className="mt-3">
        <p className="text-[var(--muted)]">{t("guest.hi", { name: mineName })}</p>
        <h1 className="text-[1.6rem] font-bold leading-tight">{t("guest.yourShare")} <span className="num">{money(share)}</span></h1>
        <p className="text-[var(--muted)]">{v.restaurant ? t("guest.at", { place: v.restaurant, name: payee }) : t("guest.atNoPlace", { name: payee })}</p>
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
          {v.bill.bonuses.some((b) => b.memberId === me) && <p className="mt-1 text-sm text-[var(--muted)]">{t("charges.rounding", { n: v.bill.bonuses.filter((b) => b.memberId === me).length, list: v.bill.bonuses.filter((b) => b.memberId === me).map((b) => b.label).join(", ") })}</p>}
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

/* --------------------------- host --------------------------- */
function noteFinal(code: string) {
  try {
    const seen = JSON.parse(localStorage.getItem("kp_finals") || "[]") as string[];
    if (!seen.includes(code)) localStorage.setItem("kp_finals", JSON.stringify([...seen, code].slice(-20)));
  } catch {}
}

function HostRoom({ room }: { room: RoomApi }) {
  const { t } = usePrefs();
  const v = room.view;
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  const [charge, setCharge] = useState<string | null>(null);
  const [totalSheet, setTotalSheet] = useState(false);
  const [qr, setQr] = useState(false);
  const [copied, setCopied] = useState(false);
  const [newSeat, setNewSeat] = useState("");
  const [sure, setSure] = useState<null | { title: string; body?: string; yes: string; run: () => void }>(null);
  const snack = useSnack();
  useEffect(() => {
    if (v.status === "final") noteFinal(v.code);
  }, [v.status, v.code]);
  const badges = badgesFor(v.members);
  const nameOf = (mm: { id: string; name: string }) => seatName(v, mm);
  const link = typeof window !== "undefined" ? `${window.location.origin}/r/${v.code}` : `/r/${v.code}`;
  const friends = v.members.filter((mm) => mm.id !== v.hostMemberId);
  const shareOf = (id: string) => Math.max(0, v.bill.perMember[id]?.total ?? 0);
  const collected = friends.reduce((a, mm) => a + Math.min(paidOf(v.payments[mm.id]), shareOf(mm.id)), 0);
  const toGiveBack = friends.reduce((a, mm) => a + Math.max(0, paidOf(v.payments[mm.id]) - shareOf(mm.id)), 0);
  const toCollect = friends.reduce((a, mm) => a + shareOf(mm.id), 0);
  // who has not paid yet, so closing the bill says it out loud instead of losing it
  const unpaid = friends.map((mm) => ({ mm, owed: owedOf(v, v.bill, mm.id) })).filter((x) => x.owed > 0);
  const closeBody = unpaid.length
    ? `${t(unpaid.length === 1 ? "host.closeUnpaidOne" : "host.closeUnpaid", { list: unpaid.map((x) => `${seatName(v, x.mm)} ${money(x.owed)}`).join(", ") })} ${t("host.closeBody")}`
    : t("host.closeBody");
  const editable = v.status === "open" || v.status === "locked";
  const problems = problemsOf(v, v.bill);
  const shareText = t(v.isDemo ? "host.shareTextDemo" : "host.shareText", { place: v.restaurant || t("guest.theRestaurant"), name: v.payeeName });
  const share = async () => {
    if (navigator.share) {
      await navigator.share({ text: shareText, url: link }).catch(() => {});
    } else {
      window.open(`https://wa.me/?text=${encodeURIComponent(`${shareText} ${link}`)}`, "_blank", "noopener");
    }
  };
  const settle = (type: "confirm_received" | "mark_cash", memberId: string, name: string) => {
    room.send({ type, memberId });
    snack.show(t(type === "mark_cash" ? "host.markedCash" : "host.markedPaid", { name }), () => room.send({ type: "undo_confirm", memberId }));
  };
  const fixCharge = (c: Charge, scope: string[] | null) => room.send({ type: "set_charge", charge: { ...c, scope } });
  const statusWord = { open: "", locked: t("host.isLocked"), final: t("host.isFinal"), closed: t("host.isClosed") }[v.status];

  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-24 lg:max-w-6xl">
      <AppHeader />
      <StepHeader step={4} />
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start lg:gap-10">
        <div className="min-w-0">
          {v.isDemo && v.status !== "closed" && (
            <DemoGuide at={4} onReset={() => window.location.assign("/demo")} />
          )}
          <h1 className="display wrap-any mt-4 text-3xl">{v.restaurant || t("host.yourBill")}</h1>
          {v.status !== "closed" && <>
          <p className="mt-1 flex flex-wrap justify-between gap-x-4 text-lg"><span className="font-bold">{t("host.toCollect", { of: money(toCollect) })}</span><span className="text-[var(--muted)]">{t("host.gotSoFar", { got: money(collected) })}</span></p>
          {toGiveBack > 0 && <p className="mt-0.5 font-semibold text-[var(--warn-text)]">{t("host.toGiveBack", { amount: money(toGiveBack) })}</p>}
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-[var(--line)]" role="progressbar" aria-valuemin={0} aria-valuemax={toCollect} aria-valuenow={collected} aria-label={t("host.progress")}>
            <div className="h-full rounded-full bg-[var(--green)]" style={{ width: `${toCollect ? Math.min(100, (collected / toCollect) * 100) : 0}%` }} />
          </div>
          </>}
          {statusWord && <p className="mt-2 font-semibold text-[var(--muted)]">{statusWord}</p>}

          {/* the sample has nobody to send a link to: its one action is to look at a friend's phone */}
          {v.isDemo && v.status !== "closed" && friends[0] && (
            <a href={`/r/${v.code}?as=guest&seat=${friends[0].seat}`} className="btn btn-primary mt-4 w-full text-lg">{t("demo.step4Btn", { name: nameOf(friends[0]) })}</a>
          )}
          {!v.isDemo && v.status !== "closed" && (
            <section className="mt-4">
              <button type="button" onClick={share} className="btn btn-primary w-full text-lg">{t("host.send")}</button>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" onClick={async () => { await navigator.clipboard.writeText(link).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500); }} className="btn btn-secondary btn-sm flex-1">{copied ? t("copied") : t("host.copyLink")}</button>
                <button type="button" aria-expanded={qr} onClick={() => setQr(!qr)} className="btn btn-secondary btn-sm flex-1">{qr ? t("host.hideQr") : t("host.showQr")}</button>
              </div>
              {qr && (
                <div className="mt-3 flex flex-col items-center gap-1">
                  <Qr className="w-52 rounded-lg bg-white p-2" label={t("host.qrAlt")} text={link} />
                  <p className="text-sm text-[var(--muted)]">{t("host.qrSub")}</p>
                </div>
              )}
            </section>
          )}

          {problems.length > 0 && (
            <section className="mt-4 space-y-2">
              {problems.map((p, i) => {
                if (p.kind === "unclaimed") return <p key={i} className="notice notice-warn">{t(p.itemIds.length === 1 ? "host.unclaimedOne" : "host.unclaimed", { n: p.itemIds.length, list: p.itemIds.map((id) => v.items.find((x) => x.id === id)?.name ?? "").join(", ") })}</p>;
                if (p.kind === "uncharged") {
                  const c = v.charges.find((x) => x.id === p.chargeId);
                  if (!c) return null;
                  return (
                    <div key={i} className="notice notice-warn">
                      <p>{t("prob.uncharged", { charge: c.label || t(`kind.${c.kind}` as "kind.other"), amount: money(p.amount) })}</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button type="button" disabled={!editable} onClick={() => fixCharge(c, null)} className="btn btn-secondary btn-sm bg-transparent">{t("prob.onWhole")}</button>
                        <button type="button" disabled={!editable} onClick={() => room.send({ type: "remove_charge", chargeId: c.id })} className="btn btn-quiet btn-sm">{t("prob.remove")}</button>
                      </div>
                    </div>
                  );
                }
                if (p.kind === "off") return (
                  <div key={i} className="notice notice-warn">
                    <p>{t(p.chargeIds.length === 1 ? "prob.offOne" : "prob.off", { list: p.chargeIds.map((id) => v.charges.find((c) => c.id === id)?.label ?? "").join(", "), amount: money(p.amount), shares: money(v.bill.sharesTotal), printed: money(v.printedTotal ?? 0) })}</p>
                    <button type="button" disabled={!editable} onClick={() => p.chargeIds.forEach((id) => { const c = v.charges.find((x) => x.id === id); if (c) room.send({ type: "set_charge", charge: { ...c, included: false, removed: false } }); })} className="btn btn-secondary btn-sm mt-2 bg-transparent">{t("prob.turnOn")}</button>
                  </div>
                );
                if (p.kind === "gap") return (
                  <div key={i} className="notice notice-warn">
                    <p>{t("prob.gap", { computed: money(p.computed), printed: money(p.printed), diff: money(Math.abs(p.diff)) })}</p>
                    <button type="button" disabled={!editable} onClick={() => setTotalSheet(true)} className="btn btn-secondary btn-sm mt-2 bg-transparent">{t("prob.changeTotal")}</button>
                  </div>
                );
                return <p key={i} className="notice notice-warn">{t("prob.discount", { charge: v.charges.find((c) => c.id === p.chargeId)?.label ?? "" })}</p>;
              })}
            </section>
          )}

          {v.status !== "closed" && <>
          <section className="card mt-4" aria-labelledby="kp-who">
            <h2 id="kp-who" className="px-4 pt-3 text-lg font-bold">{t("host.people")}</h2>
            <ul className="divide-y divide-[var(--line)]">
              {v.members.map((mm) => {
                const isHost = mm.id === v.hostMemberId;
                const p = v.payments[mm.id] ?? { state: "unpaid" as const, amount: null, sentAt: null, confirmedAt: null };
                const total = v.bill.perMember[mm.id]?.total ?? 0;
                const paid = paidOf(p);
                const owed = owedOf(v, v.bill, mm.id);
                const status = isHost
                  ? t("host.yourShare")
                  : p.state === "sent"
                    ? v.isDemo ? t("host.sentDemo", { name: nameOf(mm) }) : t("host.sentCheck", { amount: money(p.sentAmount ?? owed) })
                    : owed > 0 && paid > 0
                      ? t("host.owesMore", { paid: money(paid), amount: money(owed) })
                      : owed < 0 && paid > 0
                        ? t("host.giveBack", { paid: money(paid), amount: money(-owed) })
                        : paid > 0
                          ? p.state === "cash" ? t("host.paidCash") : t("host.paid")
                          : total === 0
                            ? t("host.nothingYet")
                            : mm.joined
                              ? t("host.notPaid")
                              : t("host.notOpened");
                const done = !isHost && paid > 0 && owed === 0 && p.state !== "sent";
                return (
                  <li key={mm.id} className="px-4 py-3">
                    <div className="flex items-start gap-3">
                      <PersonBadge seat={mm.seat} label={badges[mm.id]} size={32} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="wrap-any clamp-2 min-w-0 font-semibold" title={mm.name}>{nameOf(mm)}{isHost ? ` (${t("you.lower")})` : ""}</span>
                          <Money p={total} className="num shrink-0 font-semibold" />
                        </div>
                        <p className={`text-[15px] ${done ? "flex items-center gap-1 font-semibold text-[var(--green)]" : p.state === "sent" ? "font-semibold" : "text-[var(--muted)]"}`}>{done && <Tick size={16} />}{status}</p>
                        {!isHost && v.status !== "closed" && (
                          <div className="mt-1.5 flex flex-wrap gap-2">
                            {p.state === "sent" && <button type="button" className="btn btn-primary btn-sm" onClick={() => settle("confirm_received", mm.id, nameOf(mm))}>{t("host.gotIt")}</button>}
                            {p.state === "sent" && <button type="button" className="btn btn-secondary btn-sm" onClick={() => room.send({ type: "reject_received", memberId: mm.id })}>{t("host.notReceived")}</button>}
                            {p.state !== "sent" && owed > 0 && !v.isDemo && <button type="button" className="btn btn-secondary btn-sm" onClick={() => settle("mark_cash", mm.id, nameOf(mm))}>{t("host.cash")}</button>}
                            {p.state !== "sent" && owed > 0 && !v.isDemo && (
                              <a className="btn btn-secondary btn-sm" target="_blank" rel="noopener" href={`https://wa.me/?text=${encodeURIComponent(t("host.remindText", { name: nameOf(mm), place: v.restaurant || t("guest.theRestaurant"), amount: money(owed), link }))}`}>{t("host.remind")}</a>
                            )}
                            {mm.joined && paid === 0 && p.state === "unpaid" && (
                              <button type="button" className="btn btn-quiet btn-sm" onClick={() => setSure({ title: t("host.freeSeatQ", { name: nameOf(mm) }), body: t("host.freeSeatBody"), yes: t("host.freeSeatYes"), run: () => room.send({ type: "reset_seat_device", memberId: mm.id }) })}>{t("host.freeSeat")}</button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            {editable && v.members.length < 20 && (
              <form onSubmit={(e) => { e.preventDefault(); const n = newSeat.trim().slice(0, 24); if (!n) return; room.send({ type: "add_seat", id: crypto.randomUUID(), name: n }); setNewSeat(""); }} className="flex gap-2 border-t border-[var(--line)] p-3">
                <label htmlFor="kp-seat" className="sr-only">{t("table.friendName")}</label>
                <input id="kp-seat" value={newSeat} onChange={(e) => setNewSeat(fitName(e.target.value, newSeat))} placeholder={t("table.friendName")} className="field min-w-0 flex-1" />
                <button type="submit" disabled={!newSeat.trim()} className="btn btn-secondary shrink-0">{t("table.addFriend")}</button>
              </form>
            )}
            {editable && <div className="px-3"><NameLimit value={newSeat} /></div>}
          </section>
          </>}
        </div>

        <aside className="min-w-0">
          <section className="card mt-4" aria-labelledby="kp-billh">
            <div className="flex items-baseline justify-between gap-2 px-4 pt-3">
              <h2 id="kp-billh" className="text-lg font-bold">{t("host.bill")}</h2>
              <SyncDot room={room} />
            </div>
            {editable && <p className="px-4 text-[15px] text-[var(--muted)]">{t("host.billHint")}</p>}
            <ul className="mt-1 divide-y divide-[var(--line)]">
              {v.items.map((it) => {
                // a friend who said "I had more" shows it here: "Ravi 2 of 3, Priya 1 of 3", so the host sees why shares moved
                const cls = v.claims.filter((c) => c.itemId === it.id);
                const W = cls.reduce((a, c) => a + c.weight, 0);
                const uneven = cls.some((c) => c.weight !== cls[0].weight);
                const who = cls.flatMap((c) => {
                  const x = v.members.find((mm) => mm.id === c.memberId);
                  if (!x) return [];
                  if (!uneven) return [nameOf(x)];
                  const n = countOf(c.weight, W, it.qty);
                  return [`${nameOf(x)} (${n != null && it.qty > 1 ? t("host.hadN", { n, of: it.qty }) : t(c.weight === 1 ? "host.shareOne" : "host.sharesN", { n: c.weight })})`];
                });
                return (
                  <li key={it.id}>
                    <button type="button" disabled={!editable} onClick={() => setEditing(it.id)} className="flex min-h-12 w-full items-start gap-3 px-4 py-2 text-left hover:bg-[var(--hover)] disabled:hover:bg-transparent">
                      <span className="min-w-0 flex-1">
                        <span className="wrap-any block font-semibold leading-snug">{it.qty > 1 ? `${it.qty} x ` : ""}{it.name}</span>
                        <span className={`wrap-any block text-[15px] ${who.length ? "text-[var(--muted)]" : "font-semibold text-[var(--warn-text)]"}`}>{who.length ? who.join(", ") : t("table.nobody")}</span>
                      </span>
                      <Money p={it.amount} className="num shrink-0" />
                    </button>
                  </li>
                );
              })}
              {v.charges.map((c) => (
                <li key={c.id}>
                  <button type="button" disabled={!editable} onClick={() => setCharge(c.id)} className="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left text-[var(--muted)] hover:bg-[var(--hover)] disabled:hover:bg-transparent">
                    <span className="wrap-any min-w-0 flex-1">{c.label || t(`kind.${c.kind}` as "kind.other")}{c.removed || c.included ? ` (${t("charges.off")})` : ""}</span>
                    <Money p={v.bill.chargeAmounts[c.id] ?? 0} className="num shrink-0" />
                  </button>
                </li>
              ))}
              {v.bill.autoRoundoff !== 0 && (
                <li className="flex items-center gap-3 px-4 py-2 text-[var(--muted)]"><span className="flex-1">{t("charges.roundoff")}</span><Money p={v.bill.autoRoundoff} sign className="num" /></li>
              )}
              <li className="flex items-center gap-3 px-4 py-2.5 font-bold">
                <span className="flex-1">{t("charges.billTotal")}</span>
                <span className="num">{v.printedTotal != null ? money(v.printedTotal) : money(v.bill.computedTotal)}</span>
              </li>
            </ul>
            {editable && (
              <div className="flex flex-wrap gap-x-3 border-t border-[var(--line)] px-2 py-1">
                <button type="button" onClick={() => setEditing(null)} className="btn btn-quiet">{t("line.add")}</button>
                <button type="button" onClick={() => setTotalSheet(true)} className="btn btn-quiet">{t("charges.changeTotal")}</button>
              </div>
            )}
          </section>

          <details className="card mt-4 p-3">
            <summary className="tap flex cursor-pointer items-center font-semibold">{t("host.more")}</summary>
            <div className="mt-2 grid gap-2">
              <a href={v.isDemo && friends[0] ? `/r/${v.code}?as=guest&seat=${friends[0].seat}` : `/r/${v.code}?as=guest`} target={v.isDemo ? undefined : "_blank"} rel="noopener" className="btn btn-secondary justify-start">{t("host.friendView")}</a>
              {v.status === "open" && <button type="button" className="btn btn-secondary justify-start" onClick={() => room.send({ type: "lock" })}>{t("host.lock")}</button>}
              {v.status === "locked" && <button type="button" className="btn btn-secondary justify-start" onClick={() => room.send({ type: "unlock" })}>{t("host.unlock")}</button>}
              {editable && (
                <div>
                  <button type="button" aria-disabled={!v.bill.balanced} aria-describedby={!v.bill.balanced ? "kp-final-why" : undefined} className="btn btn-secondary w-full justify-start" onClick={() => v.bill.balanced && room.send({ type: "finalize" })}>{t("host.finalize")}</button>
                  <p id="kp-final-why" className="mt-1 text-sm text-[var(--muted)]">{v.bill.balanced ? t("host.finalizeSub") : t("host.finalizeWhy")}</p>
                </div>
              )}
              {v.status === "final" && <button type="button" className="btn btn-secondary justify-start" onClick={() => room.send({ type: "reopen" })}>{t("host.reopen")}</button>}
              {v.status !== "closed" && <Handover code={v.code} />}
              {v.status !== "closed" && <button type="button" className="btn btn-danger justify-start" onClick={() => setSure({ title: t("host.closeQ"), body: closeBody, yes: t("host.closeYes"), run: () => room.send({ type: "close" }) })}>{t("host.close")}</button>}
            </div>
          </details>
        </aside>
      </div>
      <AnimatePresence>{editing !== undefined && <HostItemSheet key={editing ?? "new"} room={room} itemId={editing} onClose={() => setEditing(undefined)} />}</AnimatePresence>
      <AnimatePresence>{charge && <HostChargeSheet key={charge} room={room} chargeId={charge} onClose={() => setCharge(null)} />}</AnimatePresence>
      <AnimatePresence>{totalSheet && <HostTotalSheet room={room} onClose={() => setTotalSheet(false)} />}</AnimatePresence>
      <AnimatePresence>{sure && <Confirm title={sure.title} body={sure.body} yes={sure.yes} onYes={sure.run} onClose={() => setSure(null)} />}</AnimatePresence>
      {snack.node}
    </main>
  );
}

/** The host fixes a line in the live room: its name, amount and quantity, who had it, or takes it off the bill. */
function HostItemSheet({ room, itemId, onClose }: { room: RoomApi; itemId: string | null; onClose: () => void }) {
  const { t } = usePrefs();
  const v = room.view;
  const it = itemId ? v.items.find((i) => i.id === itemId) : undefined;
  const [name, setName] = useState(it?.name ?? "");
  const [amt, setAmt] = useState(it ? (it.amount / 100).toFixed(2) : "");
  const [qty, setQty] = useState(it?.qty ?? 1);
  const [err, setErr] = useState("");
  const [sure, setSure] = useState(false);
  const claimed = new Set(v.claims.filter((c) => c.itemId === itemId).map((c) => c.memberId));
  const badges = badgesFor(v.members);
  // friends who already paid and whose share no longer matches what they sent: say it while the host is here
  const affected = it
    ? v.members.filter((mm) => mm.id !== v.hostMemberId && paidOf(v.payments[mm.id]) > 0 && owedOf(v, v.bill, mm.id) !== 0)
    : [];
  const save = () => {
    const amount = toPaise(amt);
    if (!name.trim()) return setErr(t("line.needName"));
    if (amount == null) return setErr(t("line.badAmount"));
    // only send a change when something changed: opening a line to move who had it is not an edit
    if (it) {
      if (name.trim() !== it.name || qty !== it.qty || amount !== it.amount) room.send({ type: "edit_item", id: it.id, name: name.trim(), qty, amount, kind: it.kind });
    } else room.send({ type: "add_item", id: crypto.randomUUID(), name: name.trim(), qty, amount, kind: "food" });
    onClose();
  };
  return (
    <Sheet title={it ? t("line.title") : t("line.new")} onClose={onClose}>
      <label htmlFor="kp-hname" className="mt-3 block font-semibold">{t("line.name")}</label>
      <input id="kp-hname" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="field mt-1" />
      <div className="mt-3 grid grid-cols-[auto_1fr] items-end gap-4">
        <div>
          <span className="block font-semibold" id="kp-hqty">{t("line.qty")}</span>
          <div className="mt-1 flex items-center gap-1" role="group" aria-labelledby="kp-hqty">
            <button type="button" aria-label={t("line.less")} disabled={qty <= 1} className="btn btn-secondary w-12 px-0 text-xl" onClick={() => setQty((q) => Math.max(1, q - 1))}>−</button>
            <span className="num w-9 text-center text-lg font-semibold">{qty}</span>
            <button type="button" aria-label={t("line.more")} disabled={qty >= 99} className="btn btn-secondary w-12 px-0 text-xl" onClick={() => setQty((q) => Math.min(99, q + 1))}>+</button>
          </div>
        </div>
        <div className="min-w-0">
          <label htmlFor="kp-hamt" className="block font-semibold">{t("line.amount")}</label>
          <div className="relative mt-1">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true">₹</span>
            <input id="kp-hamt" value={amt} inputMode="decimal" onChange={(e) => setAmt(e.target.value)} className="field num pl-7" />
          </div>
        </div>
      </div>
      {it && (
        <fieldset className="mt-4">
          <legend className="font-semibold">{t("host.whoHad")}</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {v.members.map((mm) => {
              const on = claimed.has(mm.id);
              return (
                <button key={mm.id} type="button" aria-pressed={on} onClick={() => room.send(on ? { type: "unclaim", itemId: it.id, memberId: mm.id } : { type: "claim", itemId: it.id, memberId: mm.id })} className="chip">
                  <PersonBadge seat={mm.seat} label={badges[mm.id]} />
                  <span className="wrap-any clamp-2 min-w-0">{seatName(v, mm)}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      {affected.map((mm) => {
        const paid = paidOf(v.payments[mm.id]);
        const owed = owedOf(v, v.bill, mm.id);
        return (
          <p key={mm.id} className="notice notice-warn mt-3">
            {owed < 0
              ? t("host.paidNowBack", { name: seatName(v, mm), paid: money(paid), amount: money(-owed) })
              : t("host.paidNowMore", { name: seatName(v, mm), paid: money(paid), amount: money(owed) })}
          </p>
        );
      })}
      {it && it.qty > 1 && it.qty <= 20 && (
        <button type="button" className="btn-quiet tap -ml-2 mt-2 text-[15px]" onClick={() => { room.send({ type: "split_units", itemId: it.id, newIds: Array.from({ length: it.qty - 1 }, () => crypto.randomUUID()) }); onClose(); }}>{t("table.units", { n: it.qty })}</button>
      )}
      {err && <p role="alert" className="mt-2 font-semibold text-[var(--error)]">{err}</p>}
      <div className="mt-5 flex flex-wrap gap-2">
        {it && <button type="button" onClick={() => setSure(true)} className="btn btn-danger">{t("line.delete")}</button>}
        <button type="button" onClick={save} className="btn btn-primary flex-1">{t("save")}</button>
      </div>
      <AnimatePresence>{sure && it && <Confirm title={t("line.deleteQ", { name: it.name })} body={t("line.deleteBody")} yes={t("line.delete")} onYes={() => { room.send({ type: "delete_item", itemId: it.id }); onClose(); }} onClose={() => setSure(false)} />}</AnimatePresence>
    </Sheet>
  );
}

/** One charge in the live room: amount, dishes, split, or remove it; a change to the total is asked about first. */
function HostChargeSheet({ room, chargeId, onClose }: { room: RoomApi; chargeId: string; onClose: () => void }) {
  const { t } = usePrefs();
  const v = room.view;
  const c = v.charges.find((x) => x.id === chargeId);
  const [val, setVal] = useState(c ? (Math.abs(c.value) / 100).toFixed(2).replace(/\.00$/, c.mode === "percent" ? "" : ".00") : "");
  const [scope, setScope] = useState<string[] | null>(c?.scope ?? null);
  const [split, setSplit] = useState<Charge["split"]>(c?.split ?? "proportional");
  const [ask, setAsk] = useState<null | "save" | "remove">(null);
  const [keep, setKeep] = useState(false);
  const [err, setErr] = useState("");
  if (!c) return null;
  const label = c.label || t(`kind.${c.kind}` as "kind.other");
  const now = chargeAmount(c, v.items);
  const typed = toPaise(val);
  const ids = scope ?? v.items.map((i) => i.id);
  const draft: Charge = { ...c, value: typed == null ? c.value : c.kind === "roundoff" && c.value < 0 ? -typed : typed, scope: ids.length === v.items.length ? null : ids, split, included: false, removed: false };
  const next = chargeAmount(draft, v.items);
  const delta = next - now;
  const ordered = [...v.items].sort((a, b) => Number(!ids.includes(a.id)) - Number(!ids.includes(b.id)));
  const toggle = (id: string) => {
    const on = ids.includes(id);
    if (on && ids.length === 1) return;
    const nx = on ? ids.filter((x) => x !== id) : [...ids, id];
    setScope(nx.length === v.items.length ? null : nx);
  };
  const commit = (keepTotal: boolean) => {
    room.send({ type: "set_charge", charge: draft });
    if (v.printedTotal != null && !keepTotal && delta !== 0) room.send({ type: "set_total", total: v.printedTotal + delta });
    onClose();
  };
  const save = () => {
    if (typed == null || (c.mode === "percent" && typed > 10000)) return setErr(c.mode === "percent" ? t("charge.badPercent") : t("charge.badAmount"));
    if (delta !== 0 && v.printedTotal != null) {
      setKeep(false);
      return setAsk("save");
    }
    commit(true);
  };
  const remove = (keepTotal: boolean) => {
    room.send({ type: "remove_charge", chargeId: c.id });
    if (v.printedTotal != null && !keepTotal && now !== 0) room.send({ type: "set_total", total: v.printedTotal - now });
    onClose();
  };
  const choice = (nt: number, changed: string, kept: string) => (
    <fieldset className="mt-3">
      <legend className="font-semibold">{t("total.q")}</legend>
      <label className="mt-1 flex min-h-11 cursor-pointer items-start gap-3 py-1">
        <input type="radio" name="kp-htotal" checked={!keep} onChange={() => setKeep(false)} className="mt-1 size-5 shrink-0 accent-[var(--primary)]" />
        <span>{t("total.becomes", { total: money(nt) })}<span className="block text-[15px] text-[var(--muted)]">{changed}</span></span>
      </label>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
        <input type="radio" name="kp-htotal" checked={keep} onChange={() => setKeep(true)} className="mt-1 size-5 shrink-0 accent-[var(--primary)]" />
        <span>{t("total.stays", { total: money(v.printedTotal ?? 0) })}<span className="block text-[15px] text-[var(--muted)]">{kept}</span></span>
      </label>
    </fieldset>
  );
  return (
    <Sheet title={`${label} · ${money(now)}`} onClose={onClose}>
      <label htmlFor="kp-hcv" className="mt-3 block font-semibold">{c.mode === "percent" ? t("charge.percent") : t("charge.amount")}</label>
      <input id="kp-hcv" inputMode="decimal" value={val} onChange={(e) => { setVal(e.target.value); setErr(""); }} className="field num mt-1" />
      {c.mode === "percent" && <p className="mt-1 text-sm text-[var(--muted)]">{t("charge.percentOf", { base: money(scopeTotal({ scope: ids }, v.items)), amount: money(next) })}</p>}
      {err && <p role="alert" className="mt-1 font-semibold text-[var(--error)]">{err}</p>}
      <fieldset className="mt-4">
        <legend className="font-semibold">{t("charge.appliesTo")}</legend>
        <ul className="mt-1">
          {ordered.map((it) => {
            const on = ids.includes(it.id);
            const last = on && ids.length === 1;
            return (
              <li key={it.id}>
                <label className="flex min-h-11 items-center gap-3 py-1">
                  <input type="checkbox" checked={on} disabled={last} onChange={() => toggle(it.id)} className="size-5 shrink-0 accent-[var(--primary)]" />
                  <span className="wrap-any min-w-0 flex-1">{it.name}</span>
                  <Money p={it.amount} className="num shrink-0 text-[var(--muted)]" />
                </label>
              </li>
            );
          })}
        </ul>
        {ids.length === 1 && <p className="text-sm text-[var(--muted)]">{t("charge.lastDish")}</p>}
      </fieldset>
      <fieldset className="mt-4">
        <legend className="font-semibold">{t("charge.splitBy")}</legend>
        {(["proportional", "equal"] as const).map((k) => (
          <label key={k} className="flex min-h-11 cursor-pointer items-center gap-3">
            <input type="radio" name="kp-hsplit" checked={split === k} onChange={() => setSplit(k)} className="size-5 shrink-0 accent-[var(--primary)]" />
            <span>{k === "proportional" ? t("charge.byWhat") : t("charge.byEqual")}</span>
          </label>
        ))}
      </fieldset>
      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" onClick={() => { setKeep(false); setAsk("remove"); }} className="btn btn-danger">{t("charge.remove")}</button>
        <button type="button" onClick={save} className="btn btn-primary flex-1">{t("save")}</button>
      </div>
      <AnimatePresence>
        {ask === "save" && v.printedTotal != null && (
          <Sheet title={t("charge.changeQ", { name: label, amount: money(next) })} onClose={() => setAsk(null)} labelledBy="kp-hcs">
            {choice(v.printedTotal + delta, t("total.changedOnBill"), t("total.misread"))}
            <div className="mt-5 flex gap-2">
              <button type="button" data-autofocus onClick={() => setAsk(null)} className="btn btn-secondary flex-1">{t("cancel")}</button>
              <button type="button" onClick={() => commit(keep)} className="btn btn-primary flex-1">{t("save")}</button>
            </div>
          </Sheet>
        )}
        {ask === "remove" && (
          <Sheet title={t("charge.removeQ", { name: label, amount: money(now) })} onClose={() => setAsk(null)} labelledBy="kp-hcr">
            {v.printedTotal != null ? choice(v.printedTotal - now, t("total.tookOff"), t("total.misreadRemove")) : <p className="mt-2">{t("charge.removeBody", { amount: money(now) })}</p>}
            <div className="mt-5 flex gap-2">
              <button type="button" data-autofocus onClick={() => setAsk(null)} className="btn btn-secondary flex-1">{t("cancel")}</button>
              <button type="button" onClick={() => remove(keep)} className="btn btn-primary flex-1">{t("charge.removeYes")}</button>
            </div>
          </Sheet>
        )}
      </AnimatePresence>
    </Sheet>
  );
}

/** The bill's Grand Total, corrected by the host in the live room. */
function HostTotalSheet({ room, onClose }: { room: RoomApi; onClose: () => void }) {
  const { t } = usePrefs();
  const v = room.view;
  const [val, setVal] = useState(v.printedTotal != null ? (v.printedTotal / 100).toFixed(2) : "");
  const [err, setErr] = useState(false);
  const save = () => {
    const p = val.trim() ? toPaise(val) : null;
    if (val.trim() && (p == null || p <= 0)) return setErr(true);
    room.send({ type: "set_total", total: p });
    onClose();
  };
  return (
    <Sheet title={t("total.title")} onClose={onClose}>
      <p className="mt-1 text-[15px] text-[var(--muted)]">{t("total.why", { sum: money(v.bill.computedTotal - v.bill.autoRoundoff) })}</p>
      <label htmlFor="kp-hgt" className="mt-3 block font-semibold">{t("counter.total")}</label>
      <input id="kp-hgt" inputMode="decimal" value={val} onChange={(e) => { setVal(e.target.value); setErr(false); }} placeholder={t("counter.totalPh")} aria-invalid={err} className="field num mt-1" />
      <p className={`mt-1 text-sm ${err ? "font-semibold text-[var(--error)]" : "text-[var(--muted)]"}`}>{err ? t("counter.totalBad") : t("counter.totalHint")}</p>
      <div className="mt-5 flex gap-2">
        <button type="button" onClick={onClose} className="btn btn-secondary flex-1">{t("cancel")}</button>
        <button type="button" onClick={save} className="btn btn-primary flex-1">{t("save")}</button>
      </div>
    </Sheet>
  );
}

/**
 * Move the host controls to another phone: a one-time link and QR, good for 10 minutes. Whoever opens it confirms
 * paid and not received from then on, and this phone becomes a viewer. The UPI ID and the shares do not change.
 */
function Handover({ code }: { code: string }) {
  const { t } = usePrefs();
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<{ url: string; expires: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!link) return;
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [link]);
  const make = async () => {
    setBusy(true);
    setErr("");
    try {
      const r = await fetch(`/api/r/${code}/handover`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const j = (await r.json()) as { path?: string; expires?: string; error?: string; code?: string };
      if (!r.ok || !j.path) throw new Error(errText(j, t));
      setLink({ url: `${window.location.origin}${j.path}`, expires: Date.parse(j.expires ?? "") || Date.now() + 600000 });
      setNow(Date.now());
    } catch (e) {
      setErr((e as Error).message || t("err.generic"));
    }
    setBusy(false);
  };
  const left = link ? Math.max(0, Math.ceil((link.expires - now) / 60000)) : 0;
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="btn btn-secondary justify-start">{t("handover.open")}</button>;
  return (
    <div className="rounded-lg border border-[var(--line)] p-3">
      <p className="font-semibold">{t("handover.open")}</p>
      <p className="mt-1 text-[15px] text-[var(--muted)]">{t("handover.body")}</p>
      {!link || left === 0 ? (
        <button type="button" disabled={busy} onClick={make} className="btn btn-primary mt-2 w-full">{busy ? t("loading") : link ? t("handover.again") : t("handover.make")}</button>
      ) : (
        <div className="mt-2 flex flex-col items-center gap-2">
          <Qr className="w-44 rounded-lg bg-white p-2" label={t("handover.qrAlt")} text={link.url} />
          <p className="text-[15px]">{t("handover.left", { n: left })}</p>
          <button type="button" onClick={async () => { await navigator.clipboard.writeText(link.url).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500); }} className="btn btn-secondary btn-sm">{copied ? t("copied") : t("handover.copy")}</button>
        </div>
      )}
      {err && <p role="alert" className="mt-2 font-semibold text-[var(--error)]">{err}</p>}
    </div>
  );
}
