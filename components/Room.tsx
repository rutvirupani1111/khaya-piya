"use client";
import { AnimatePresence, m } from "motion/react";
import qrcode from "qrcode-generator";
import { useCallback, useEffect, useRef, useState } from "react";
import { kvGet, kvSet } from "@/lib/draft";
import { amountParam, type Charge } from "@/lib/money";
import { actorTag, applyOp, billOf, type Actor, type Op, type Snapshot } from "@/lib/room/ops";
import { upiName } from "@/lib/upi";
import { Coin, Jar, Mishri, Money, Odometer, Pattern, Seeds, Stamp, Thali, ink } from "./art";
import { usePrefs } from "./Prefs";
import { useSheet } from "./useSheet";

type Snap = Snapshot & { me: Actor };

/** The host's seat may still carry the draft's "Main" (Hindi for "me"): a friend would read it as themselves. */
function seatName(v: Pick<Snap, "hostMemberId" | "payeeName">, mm: { id: string; name: string }) {
  return mm.id === v.hostMemberId && /^main$/i.test(mm.name.trim()) && v.payeeName?.trim() ? `${v.payeeName.trim()} (galla)` : mm.name;
}
const snap = { type: "spring", stiffness: 520, damping: 34 } as const;
const ease = [0.65, 0, 0.35, 1] as const;

function devHeader(): Record<string, string> {
  try {
    const t = localStorage.getItem("kp_dev");
    return t ? { "x-kp-dev": t } : {};
  } catch {
    return {};
  }
}

/**
 * Server snapshot + optimistic outbox, polled with ETag/304. The outbox is kept in IndexedDB, so ops tapped
 * offline survive a reload and replay when the network returns. `preview` is the host looking at the guest
 * folder: it polls as a stranger and never sends anything.
 */
function useRoom(initial: Snap, preview = false) {
  const [server, setServer] = useState(initial);
  const [outbox, setOutbox] = useState<Op[]>([]);
  const [failed, setFailed] = useState(false);
  const lastChange = useRef(Date.now());
  const sending = useRef(false);
  // bumped whenever this phone's identity changes (a join): any poll or op sent before that is stale on return
  const epoch = useRef(0);
  const latest = useRef(server);
  latest.current = server;
  const adopt = useCallback((s: Snap) => {
    epoch.current += 1;
    lastChange.current = Date.now();
    latest.current = s;
    setServer(s);
  }, []);
  /** A snapshot from the network, unless it was asked for before the last join or would undo this phone's seat. */
  const take = useCallback((s: Snap, sentAt: number) => {
    if (sentAt !== epoch.current) return false;
    const cur = latest.current;
    // a seat only goes away with a newer version (the host freed it); an older answer never takes it back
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
        setOutbox((cur) => [...cur]); // write once now that the saved queue is merged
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
    if (sending.current || !outbox.length) return;
    sending.current = true;
    const batch = outbox.slice(0, 20);
    let delay = 1000;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const sentAt = epoch.current;
        const r = await fetch(`/api/r/${server.code}/ops`, { method: "POST", headers: { "Content-Type": "application/json", ...devHeader() }, body: JSON.stringify({ baseVersion: server.version, ops: batch }) });
        if (r.ok) {
          const j = await r.json();
          take(j.snapshot, sentAt);
          setOutbox((o) => o.filter((x) => !batch.some((b) => b.opId === x.opId)));
          setFailed(false);
          lastChange.current = Date.now();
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
  }, [outbox, server.code, server.version, take]);

  useEffect(() => {
    flush();
  }, [flush]);
  useEffect(() => {
    const on = () => flush();
    window.addEventListener("online", on);
    return () => window.removeEventListener("online", on);
  }, [flush]);

  // polling: 2s for 30s after change, then 5s, 10s after 2 min; paused when hidden; stops when done
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stop = false;
    const done = () => server.status === "closed" || (server.status === "final" && server.members.every((mm) => mm.id === server.hostMemberId || ["received", "cash"].includes(server.payments[mm.id]?.state)));
    const tick = async () => {
      if (stop) return;
      if (!document.hidden && !done()) {
        try {
          const sentAt = epoch.current;
          // the version and who this phone is travel together, so a 304 never keeps a stale identity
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
  }, [server, preview, take]);

  const send = (op: Omit<Op, "opId">) => {
    if (preview) return;
    lastChange.current = Date.now();
    setOutbox((o) => [...o, { ...op, opId: crypto.randomUUID() } as Op]);
  };
  return { view, adopt, send, pending: outbox.length, failed, retry: flush, preview };
}

export function Room({ initial, preview = false }: { initial: Snap; preview?: boolean }) {
  const room = useRoom(initial, preview);
  const v = room.view;
  // this phone handed its galla to another phone: it stays on the bill as a viewer, folder already open
  const wasHost = useRef(initial.me.isHost && !preview);
  if (v.me.isHost && !preview) return <Galla room={room} />;
  return <Folder room={room} handedOver={wasHost.current} />;
}

type RoomApi = ReturnType<typeof useRoom>;

/* --------------------------- BILL FOLDER (guest) --------------------------- */
function Folder({ room, handedOver = false }: { room: RoomApi; handedOver?: boolean }) {
  const { t, calm, lite, sampleFrames } = usePrefs();
  const v = room.view;
  const joined = !!v.me.memberId;
  const [state, setState] = useState<"closed" | "opening" | "open">(joined || handedOver ? "open" : "closed");
  const openedRef = useRef(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [burst, setBurst] = useState(false);

  const open = useCallback(() => {
    if (openedRef.current) return;
    openedRef.current = true;
    setState("opening");
    if (!calm) sampleFrames();
    if (!calm) setTimeout(() => { setBurst(true); setTimeout(() => setBurst(false), 900); }, 650);
    setTimeout(() => { setState("open"); setTimeout(() => nameRef.current?.focus(), 50); }, calm ? 250 : 1600);
  }, [calm, sampleFrames]);

  useEffect(() => {
    if (state !== "closed") return;
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = "hidden";
    btnRef.current?.focus({ preventScroll: true });
    let touchY = 0;
    const onWheel = (e: WheelEvent) => { if (e.deltaY > 4) open(); };
    const onKey = (e: KeyboardEvent) => { if (["ArrowDown", "PageDown", " ", "Enter", "End"].includes(e.key)) { e.preventDefault(); open(); } };
    const onTS = (e: TouchEvent) => (touchY = e.touches[0].clientY);
    const onTM = (e: TouchEvent) => { if (touchY - e.touches[0].clientY > 24) open(); };
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKey);
    window.addEventListener("touchstart", onTS, { passive: true });
    window.addEventListener("touchmove", onTM, { passive: true });
    return () => {
      root.style.overflow = prev;
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("touchstart", onTS);
      window.removeEventListener("touchmove", onTM);
    };
  }, [state, open]);

  const host = v.members.find((mm) => mm.id === v.hostMemberId);
  const opening = state === "opening";

  return (
    <>
      <AnimatePresence>
        {state !== "open" && (
          <m.div key="folder" role="dialog" aria-modal="true" aria-label={t("folder.open")} className="kp-folder fixed inset-0 z-[70] grid place-items-center overflow-hidden bg-[var(--bg)]" style={{ perspective: 1800 }} exit={{ opacity: 0 }} transition={{ duration: calm ? 0.25 : 0.3 }}>
            <div className="relative h-[min(78vh,560px)] w-[min(88vw,360px)]">
              {/* inner page with the receipt sliding up */}
              <div className="kot absolute inset-0 rounded-md p-5 shadow-2xl">
                <m.div animate={opening ? { y: 0, opacity: 1 } : { y: 40, opacity: 0 }} transition={{ delay: calm ? 0 : 0.7, duration: 0.4 }}>
                  <p className="mono text-center text-sm uppercase">{v.restaurant || "Bill"}</p>
                  {v.items.slice(0, 8).map((it) => <p key={it.id} className="mono flex justify-between text-xs"><span className="truncate">{it.name}</span><Money p={it.amount} /></p>)}
                </m.div>
                <m.div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black/40 to-transparent" animate={{ opacity: opening && !calm && !lite ? [0, 0.35, 0] : 0 }} transition={{ duration: 1.2, times: [0, 0.5, 1] }} />
              </div>
              {/* the leatherette cover */}
              <m.div
                className="leather stitch absolute inset-0 flex origin-left flex-col items-center justify-center rounded-md px-6 text-center text-[#F6EED9] shadow-[20px_0_60px_rgba(0,0,0,.45)]"
                animate={opening ? (calm ? { opacity: 0 } : { rotateY: -160, x: -24 }) : { rotateY: 0, scale: 1 }}
                transition={{ duration: calm ? 0.25 : 1.2, ease, delay: calm ? 0 : 0.12 }}
                style={{ transformStyle: "preserve-3d", backfaceVisibility: "hidden" }}
              >
                <p className="display foil text-3xl">{v.restaurant || "KhayaPiya"}</p>
                <p className="mt-3">{v.payeeName?.trim() || (host ? seatName(v, host) : "Host")} ne bill bhara</p>
                <p className="display mt-2 text-4xl text-[var(--haldi)]"><Money p={v.bill.computedTotal} /></p>
                <button ref={btnRef} type="button" onClick={open} className="tap press mt-6 min-h-12 rounded-full bg-[var(--haldi)] px-7 text-lg font-semibold text-[#1B1A17]">{t("folder.open")}</button>
                <p className="mt-2 text-xs opacity-70">Swipe up ya scroll karo</p>
              </m.div>
              {/* saunf bowl */}
              <div className="steel absolute -bottom-6 right-2 h-12 w-20 rounded-b-full" aria-hidden="true" />
              {burst && (
                <div className="pointer-events-none absolute -bottom-2 right-10" aria-hidden="true">
                  {Array.from({ length: lite ? 8 : 24 }).map((_, i) => (
                    <m.span key={i} className="absolute" initial={{ x: 0, y: 0, opacity: 1 }} animate={{ x: Math.cos(i * 0.9) * (60 + (i % 5) * 18), y: -80 - (i % 7) * 20, opacity: 0, rotate: i * 40 }} transition={{ duration: 0.9, ease: "easeOut" }}>
                      {i % 3 ? <Seeds /> : <Mishri />}
                    </m.span>
                  ))}
                </div>
              )}
            </div>
          </m.div>
        )}
      </AnimatePresence>
      <GuestPage room={room} nameRef={nameRef} handedOver={handedOver} />
    </>
  );
}

function GuestPage({ room, nameRef, handedOver }: { room: RoomApi; nameRef: React.RefObject<HTMLInputElement | null>; handedOver: boolean }) {
  const { t } = usePrefs();
  const v = room.view;
  const me = v.me.memberId;
  const [name, setName] = useState("");
  const [seat, setSeat] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const join = async () => {
    setBusy(true);
    setErr("");
    let r: Response;
    let j: Snap & { error?: string; devToken?: string };
    try {
      r = await fetch(`/api/r/${v.code}/join`, { method: "POST", headers: { "Content-Type": "application/json", ...devHeader() }, body: JSON.stringify({ name, seat }) });
      j = await r.json();
    } catch {
      setBusy(false);
      return setErr("Network nahi mila. Ek baar phir dabao.");
    }
    setBusy(false);
    if (!r.ok) return setErr(j.error || "Seat nahi mili. Ek baar phir dabao.");
    try { if (j.devToken) localStorage.setItem("kp_dev", j.devToken); } catch {}
    room.adopt(j);
  };
  const placeholders = v.members.filter((mm) => !mm.joined && mm.id !== v.hostMemberId);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("handover")) {
      setStale(true);
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);
  const mine = me ? v.bill.perMember[me] : null;
  const locked = v.status !== "open";

  return (
    <main className="mx-auto max-w-xl px-4 pb-40 pt-3">
      <m.header layoutId="spine" className="leather sticky top-0 z-20 -mx-4 flex items-center justify-between px-4 py-2 text-[#F6EED9]">
        <span className="display foil text-xl">{v.restaurant || "KhayaPiya"}</span>
        {mine && <span className="text-sm" aria-live="polite">{t("share.mine")} <Odometer p={mine.total} className="display text-lg text-[var(--haldi)]" /></span>}
      </m.header>

      {handedOver && (
        <p role="status" className="hand mt-3 -rotate-1 rounded-sm bg-[#1B1A17] px-3 py-2 text-lg leading-snug text-[#F6EED9] shadow">
          Galla ab doosre phone pe hai. Yahan se bill dekh sakte ho; Mila wahan se hoga.
        </p>
      )}
      {stale && (
        <p role="alert" className="hand mt-3 rotate-1 rounded-sm bg-[#A61E1E] px-3 py-2 text-lg leading-snug text-[#F6EED9] shadow">
          Galla ka link purana ho gaya ya pehle hi khul chuka. Galla wale phone se naya link maango.
        </p>
      )}
      {room.preview && (
        <p role="note" className="hand mt-3 -rotate-1 rounded-sm bg-[var(--haldi)] px-3 py-2 text-lg leading-snug text-[#1B1A17] shadow">
          Ye dost ke phone ka view hai. Yahan se koi naam nahi judega, sirf dekhne ke liye.
        </p>
      )}
      {!me && !handedOver && (
        <section className="kot mt-4 rounded-md p-4">
          <label htmlFor="nm" className="display text-2xl">{t("folder.name")}</label>
          <input id="nm" ref={nameRef} value={name} maxLength={24} onChange={(e) => setName(e.target.value)} className="tap hand mt-2 w-full rounded border border-[#1B1A17] bg-transparent px-2 text-xl" />
          {placeholders.length > 0 && (
            <div className="mt-3">
              <p className="text-sm font-semibold">{t("folder.iam")}</p>
              <div className="mt-1 flex flex-wrap gap-2">
                {placeholders.map((p) => (
                  <button key={p.id} type="button" aria-pressed={seat === p.id} onClick={() => { setSeat(p.id); setName(p.name); }} className={`tap press flex items-center gap-1 rounded-full border-2 px-3 ${seat === p.id ? "border-[var(--haldi)] bg-[#fff3c4]" : "border-[#1B1A17]"}`}>
                    <Pattern seat={p.seat} /> <span className="hand text-lg">{p.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {err && <p role="alert" className="mt-2 text-[var(--stamp-red-deep)]">{err}</p>}
          <button type="button" disabled={!name.trim() || busy || room.preview} onClick={join} className="tap press mt-3 w-full rounded-md bg-[var(--stamp-red-deep)] text-lg font-semibold text-[#F6EED9] disabled:opacity-50">{t("folder.join")}</button>
        </section>
      )}

      <ClaimList room={room} canClaim={!!me && !locked} />
      {me && mine && <Coupon room={room} memberId={me} />}
    </main>
  );
}

function ClaimList({ room, canClaim, onEdit }: { room: RoomApi; canClaim: boolean; onEdit?: (itemId: string | null) => void }) {
  const { t } = usePrefs();
  const v = room.view;
  const me = v.me.memberId;
  // "Theek hai" on a shared line: the chip goes away on this phone, the share stays as it is
  const okKey = `kp_ok_${v.code}`;
  const [okd, setOkd] = useState<string[]>([]);
  useEffect(() => {
    try {
      setOkd(JSON.parse(localStorage.getItem(okKey) || "[]"));
    } catch {}
  }, [okKey]);
  const fine = (itemId: string) => {
    const next = [...okd, itemId];
    setOkd(next);
    try { localStorage.setItem(okKey, JSON.stringify(next.slice(-80))); } catch {}
  };
  const editable = !!onEdit && (v.status === "open" || v.status === "locked");
  return (
    <section id="kaun-khaya" className="kot torn-bottom mt-4 scroll-mt-16 rounded-t-md px-3 pt-3">
      <h2 className="display text-2xl">{t("table.title")}</h2>
      <ul className="mt-2 divide-y divide-dashed divide-[#1B1A1740]">
        {v.items.map((it) => {
          const cl = v.claims.filter((c) => c.itemId === it.id);
          const mineC = cl.find((c) => c.memberId === me);
          const others = cl.filter((c) => c.memberId !== me);
          const pending = room.pending > 0;
          return (
            <li key={it.id} className="py-1.5">
              <button type="button" disabled={!canClaim && !editable} onClick={() => (editable ? onEdit!(it.id) : room.send(mineC ? { type: "unclaim", itemId: it.id, memberId: me } : { type: "claim", itemId: it.id, memberId: me }))} aria-pressed={editable ? undefined : !!mineC} className="tap flex w-full items-center gap-2 text-left disabled:cursor-default">
                <span className="mono flex-1 text-[13px]">{it.qty > 1 ? `${it.qty} x ` : ""}{it.name}</span>
                <span className="flex items-center">
                  {cl.map((c) => {
                    const mm = v.members.find((x) => x.id === c.memberId);
                    if (!mm) return null;
                    const mineStamp = c.memberId === me;
                    // my stamp lands at once; a friend's arrives by polling as a ghost at 55% and inks in a moment later
                    return (
                      <m.span key={c.memberId}
                        initial={mineStamp ? { scale: 1.4, rotate: -8, opacity: 0 } : { scale: 1, rotate: -3, opacity: 0.55 }}
                        animate={{ scale: 1, rotate: -3, opacity: mineStamp && pending ? 0.55 : 1 }}
                        transition={mineStamp ? snap : { delay: 1.1, duration: 0.3 }}
                        className="-ml-1 inline-grid size-7 place-items-center rounded border-2 bg-[#fffaf0] text-xs font-extrabold" style={{ borderColor: ink(mm.seat).fill, color: ink(mm.seat).text }} aria-label={`${seatName(v, mm)} ne claim kiya`}>
                        {seatName(v, mm).slice(0, 1).toUpperCase()}
                      </m.span>
                    );
                  })}
                </span>
                <Money p={it.amount} className="text-[13px]" />
              </button>
              {canClaim && mineC && others.length > 0 && it.qty === 1 && !okd.includes(it.id) && (
                <m.div initial={{ y: -6, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-full bg-[var(--haldi)] px-2 py-1 font-semibold text-[#1B1A17]">{others.length === 1 ? `${(() => { const o = v.members.find((x) => x.id === others[0].memberId); return o ? seatName(v, o) : ""; })()} ${t("claim.shared")}` : `${cl.length} ${t("claim.sharedMany")}`}</span>
                  <button type="button" className="tap press rounded bg-[#1B1A17] px-2 font-semibold text-[#F6EED9]" onClick={() => fine(it.id)}>{t("claim.ok")}</button>
                  <button type="button" className="tap press rounded border px-2" onClick={() => room.send({ type: "unclaim", itemId: it.id, memberId: me })}>{t("claim.notMine")}</button>
                </m.div>
              )}
              {canClaim && mineC && it.qty > 1 && (
                <div className="mt-1 flex items-center gap-2 text-xs">
                  <span className="font-semibold">{t("claim.howMany")}</span>
                  <button type="button" aria-label="Ek kam" disabled={mineC.weight <= 1} className="tap press rounded border px-2 disabled:opacity-30" onClick={() => room.send({ type: "set_weight", itemId: it.id, memberId: me, weight: mineC.weight - 1 })}>−</button>
                  <span className="mono w-8 text-center text-sm">{mineC.weight}</span>
                  <span className="opacity-70">bill pe {it.qty}</span>
                  <button type="button" aria-label="Ek zyada" disabled={mineC.weight >= Math.min(12, it.qty)} className="tap press rounded border px-2 disabled:opacity-30" onClick={() => room.send({ type: "set_weight", itemId: it.id, memberId: me, weight: mineC.weight + 1 })}>+</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {editable && (
        <button type="button" onClick={() => onEdit!(null)} className="tap press mt-1 w-full rounded border-2 border-dashed border-[#1B1A1760] text-sm font-semibold">+ Line jodo</button>
      )}
      <div className="mt-2 flex items-center gap-2 text-xs">
        <span className="inline-block size-2.5 rounded-full" style={{ background: room.failed ? "var(--stamp-red)" : room.pending ? "#999" : "var(--chutney)" }} />
        {room.failed ? <button type="button" className="tap underline" onClick={room.retry}>Phir bhejo</button> : room.pending ? "bhej raha hai..." : "saved"}
      </div>
    </section>
  );
}

function Coupon({ room, memberId }: { room: RoomApi; memberId: string }) {
  const { t } = usePrefs();
  const v = room.view;
  const mb = v.bill.perMember[memberId];
  const mm = v.members.find((x) => x.id === memberId)!;
  const pay: { state: string; rejectedAt?: string | null } = v.payments[memberId] ?? { state: "unpaid" };
  const [ask, setAsk] = useState(false);
  const [copied, setCopied] = useState(false);
  const [big, setBig] = useState(false);
  const tapped = useRef(0);
  const couponRef = useRef<HTMLElement>(null);
  const vpa = v.vpa ?? "";
  const host = v.members.find((x) => x.id === v.hostMemberId);
  const payee = v.payeeName?.trim() || (host ? seatName(v, host) : "Host");
  // UPI apps want the payee name in plain letters; the page keeps it exactly as the host typed it
  const url = `upi://pay?pa=${encodeURIComponent(vpa)}&pn=${encodeURIComponent(upiName(payee, "Host"))}&am=${amountParam(mb.total)}&cu=INR&tn=${encodeURIComponent(`KhayaPiya ${v.code}`.slice(0, 40))}`;
  const nothing = mb.total <= 0;
  const qr = (() => {
    if (nothing) return "";
    const q = qrcode(0, "M");
    q.addData(url);
    q.make();
    return q.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
  })();
  useEffect(() => {
    const on = () => { if (!document.hidden && tapped.current && Date.now() - tapped.current < 600000) setAsk(true); };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  // "Nahi aaya" from the host: bring the coupon into view so the guest sees why
  const rejected = pay.state === "unpaid" && !!pay.rejectedAt;
  useEffect(() => {
    if (rejected) couponRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [rejected, pay.rejectedAt]);
  const ios = typeof navigator !== "undefined" && /iPhone|iPad/.test(navigator.userAgent);
  const settled = pay.state === "received" || pay.state === "cash";
  const toClaims = () => document.getElementById("kaun-khaya")?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <section ref={couponRef} className="relative mt-5 scroll-mt-20">
      <div className="coupon-edge kot rounded-md p-4 shadow-lg">
        <div className="flex items-center justify-between">
          <span className="hand text-2xl font-bold" style={{ color: ink(mm.seat).text }}>{mm.name}</span>
          <Pattern seat={mm.seat} size={22} />
        </div>
        <ul className="mono mt-2 text-[13px]">
          {mb.lines.map((l) => {
            const it = v.items.find((i) => i.id === l.itemId);
            return <li key={l.itemId} className="flex justify-between gap-2"><span className="min-w-0 truncate">{it?.name} {l.of > l.weight ? `${l.weight}/${l.of}` : ""}</span><Money p={l.share} className="shrink-0" /></li>;
          })}
          {Object.entries(mb.charges).map(([cid, a]) => <li key={cid} className="flex justify-between gap-2 opacity-80"><span className="min-w-0 truncate">{v.charges.find((c) => c.id === cid)?.label ?? "Round off"}</span><Money p={a} sign className="shrink-0" /></li>)}
          {v.bill.bonuses.filter((b) => b.memberId === memberId).map((b, i) => <li key={i} className="hand flex items-center gap-1 text-[var(--chai)]"><Coin size={14} /> +1 paisa ({b.label}): remainder sabse bada tha</li>)}
        </ul>
        {nothing ? (
          <p className="hand mt-3 border-t-2 border-dashed border-[#1B1A1760] pt-3 text-lg leading-snug">Abhi tere naam kuch nahi. Upar <b>Kaun khaya?</b> mein jo khaya us line pe tap karo, hissa yahan ban jayega.</p>
        ) : (
          <>
            {/* PAID and MILA land beside the total, where the money is, instead of over a line of the bill */}
            <div className="mt-2 flex min-h-14 items-center justify-between gap-2 border-t-2 border-dashed border-[#1B1A1760] pt-2">
              <span className="shrink-0">
                {(pay.state === "sent" || settled) && (
                  <m.span key={pay.state} className="inline-block" initial={{ scale: 1.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={snap}>
                    {settled ? <Stamp text={pay.state === "cash" ? "CASH" : "MILA"} color="var(--chutney-deep)" rotate={4} /> : <Stamp text="PAID" color="var(--stamp-red)" />}
                  </m.span>
                )}
              </span>
              <span className="display text-4xl"><Money p={mb.total} /></span>
            </div>
            <div className={`mt-3 flex items-center gap-3 ${ios ? "flex-col-reverse" : ""}`}>
              <button type="button" onClick={() => setBig(!big)} aria-label={t("pay.scan")} className={`shrink-0 rounded bg-white p-1 transition-[width] ${big ? "w-full" : "w-28"}`} dangerouslySetInnerHTML={{ __html: qr }} />
              <div className="min-w-0 text-xs">
                <p className="font-semibold">{t("pay.scan")}</p>
                <p className="mono mt-0.5 break-all">{v.vpaMasked}</p>
                <button type="button" className="tap press mt-1 rounded border border-[#1B1A17] px-2 font-semibold" onClick={async () => { await navigator.clipboard.writeText(vpa).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : t("pay.copy")}</button>
              </div>
            </div>
            {/* paid from another phone or a laptop: there is no UPI app here to come back from, so say it by hand */}
            {pay.state === "unpaid" && !settled && !v.isDemo && (
              <button type="button" onClick={() => setAsk(true)} className="tap press mt-3 w-full rounded-md border-2 border-dashed border-[#1B1A17] text-base font-semibold">{t("pay.didSend")}</button>
            )}
            {rejected && (
              <m.p role="alert" initial={{ x: -6 }} animate={{ x: [-6, 6, -3, 0] }} transition={{ duration: 0.4 }} className="mt-2 rounded-sm bg-[#A61E1E] px-2 py-1 text-sm font-semibold text-[#F6EED9]">
                {payee} {t("pay.rejectedBy")}
              </m.p>
            )}
          </>
        )}
      </div>
      {!settled && (
        <div className="fixed inset-x-0 bottom-0 z-30 mx-auto max-w-xl px-4 pb-4 pt-2" style={{ background: "linear-gradient(transparent, var(--bg) 35%)" }}>
          {nothing ? (
            <button type="button" onClick={toClaims} className="tap press w-full rounded-md bg-[#1B1A17] text-lg font-semibold text-[#F6EED9]">{t("pay.tapWhatYouAte")}</button>
          ) : pay.state === "sent" ? (
            <div role="status" className="kot flex flex-wrap items-center justify-between gap-x-3 rounded-md px-3 py-1 shadow-lg">
              <span className="flex min-h-11 items-center gap-2 font-semibold text-[var(--chutney-deep)]">
                <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M3 9.5l4 4 8-9" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                {t("pay.sentBar")}
              </span>
              <button type="button" onClick={() => room.send({ type: "unmark_sent", memberId })} className="tap ml-auto shrink-0 text-xs underline underline-offset-4 opacity-80">{t("pay.undoSent")}</button>
            </div>
          ) : (
            <>
              {rejected && <p role="alert" className="mb-1.5 rounded-sm bg-[#A61E1E] px-3 py-1 text-center text-sm font-semibold text-[#F6EED9] shadow">{t("pay.rejectedBar")}</p>}
              {v.isDemo ? (
                <button type="button" onClick={() => setAsk(true)} className="tap press w-full rounded-md bg-[var(--stamp-red-deep)] text-lg font-semibold text-[#F6EED9]">{t("pay.demo")}</button>
              ) : (
                <a href={url} onClick={() => (tapped.current = Date.now())} className="tap press grid w-full place-items-center rounded-md bg-[var(--stamp-red-deep)] text-lg font-semibold text-[#F6EED9]">{t("pay.cta")} ₹{amountParam(mb.total)}</a>
              )}
            </>
          )}
        </div>
      )}
      <AnimatePresence>{ask && <SentSheet onYes={() => { room.send({ type: "mark_sent", memberId }); setAsk(false); }} onClose={() => setAsk(false)} />}</AnimatePresence>
    </section>
  );
}

function SentSheet({ onYes, onClose }: { onYes: () => void; onClose: () => void }) {
  const { t } = usePrefs();
  const ref = useSheet<HTMLDivElement>(onClose);
  return (
    <m.div ref={ref} role="dialog" aria-modal="true" aria-label={t("pay.ask")} tabIndex={-1} className="fixed inset-x-0 bottom-0 z-50 mx-auto max-w-xl rounded-t-2xl bg-[var(--kot-paper)] p-4 text-[#1B1A17] shadow-2xl outline-none" initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={snap}>
      <p className="display text-3xl">{t("pay.ask")}</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button type="button" data-autofocus className="tap press rounded-md bg-[var(--chutney-deep)] font-semibold text-white" onClick={onYes}>{t("pay.yes")}</button>
        <button type="button" className="tap press rounded-md border border-[#1B1A17]" onClick={onClose}>{t("pay.no")}</button>
      </div>
    </m.div>
  );
}

/** "Pakka?" in the room's own paper, instead of the browser's grey confirm box. */
function ConfirmSheet({ title, body, yes, onYes, onClose }: { title: string; body?: string; yes: string; onYes: () => void; onClose: () => void }) {
  const ref = useSheet<HTMLDivElement>(onClose);
  return (
    <m.div className="fixed inset-0 z-[60] flex items-end bg-[#0008]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={(e: React.MouseEvent) => { e.stopPropagation(); onClose(); }}>
      <m.div ref={ref} role="alertdialog" aria-modal="true" aria-label={title} tabIndex={-1} className="kot mx-auto w-full max-w-xl rounded-t-2xl px-4 pb-6 pt-4 outline-none" initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={snap} onClick={(e: React.MouseEvent) => e.stopPropagation()}>
        <h2 className="display text-3xl leading-tight">{title}</h2>
        {body && <p className="hand mt-1 text-lg leading-snug">{body}</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" data-autofocus onClick={onClose} className="tap press rounded-md border border-[#1B1A17] px-4 font-semibold">Nahi</button>
          <button type="button" onClick={() => { onYes(); onClose(); }} className="tap press flex-1 rounded-md bg-[var(--stamp-red-deep)] text-lg font-semibold text-[#F6EED9]">{yes}</button>
        </div>
      </m.div>
    </m.div>
  );
}

/* --------------------------- GALLA (host) --------------------------- */
/** The finalised splits this phone has seen, for the install nudge on the Counter (after the second one). */
function noteFinal(code: string) {
  try {
    const seen = JSON.parse(localStorage.getItem("kp_finals") || "[]") as string[];
    if (!seen.includes(code)) localStorage.setItem("kp_finals", JSON.stringify([...seen, code].slice(-20)));
  } catch {}
}

/** A small brass bell, struck in the browser: two partials and a long decay. Only ever plays after the host turns it on. */
function strike() {
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const now = ctx.currentTime;
    for (const [f, g] of [[1318, 0.18], [2637, 0.06], [3951, 0.025]] as const) {
      const o = ctx.createOscillator();
      const v = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f;
      v.gain.setValueAtTime(g, now);
      v.gain.exponentialRampToValueAtTime(0.0001, now + 1.4);
      o.connect(v).connect(ctx.destination);
      o.start(now);
      o.stop(now + 1.5);
    }
    setTimeout(() => ctx.close().catch(() => {}), 1800);
  } catch {}
}

function Galla({ room }: { room: RoomApi }) {
  const { t, calm } = usePrefs();
  const v = room.view;
  const [undo, setUndo] = useState<{ memberId: string; label: string; key: number } | null>(null);
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  const [charge, setCharge] = useState<string | null>(null);
  const [newSeat, setNewSeat] = useState("");
  const [sound, setSound] = useState(false);
  const [ring, setRing] = useState(0);
  const [sure, setSure] = useState<null | { title: string; body?: string; yes: string; run: () => void }>(null);
  const prevStates = useRef<Record<string, string> | null>(null);
  useEffect(() => {
    try { setSound(localStorage.getItem("kp_bell") === "1"); } catch {}
  }, []);
  // a coupon arriving as "sent" swings the bell (and rings it when the host has sound on)
  useEffect(() => {
    const now = Object.fromEntries(v.members.map((mm) => [mm.id, v.payments[mm.id]?.state ?? "unpaid"]));
    const before = prevStates.current;
    prevStates.current = now;
    if (!before) return;
    if (Object.entries(now).some(([id, st]) => st === "sent" && before[id] !== "sent")) {
      setRing((n) => n + 1);
      if (sound) strike();
    }
  }, [v.payments, v.members, sound]);
  const toggleSound = () => {
    const nx = !sound;
    setSound(nx);
    try { localStorage.setItem("kp_bell", nx ? "1" : "0"); } catch {}
    if (nx) strike();
  };
  const addSeat = () => {
    const n = newSeat.trim().slice(0, 24);
    if (!n) return;
    room.send({ type: "add_seat", id: crypto.randomUUID(), name: n });
    setNewSeat("");
  };
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 5000);
    return () => clearTimeout(timer);
  }, [undo]);
  useEffect(() => {
    if (v.status === "final") noteFinal(v.code);
  }, [v.status, v.code]);
  const nameOf = (mm: { id: string; name: string }) => seatName(v, mm);
  const settleWith = (type: "confirm_received" | "mark_cash", memberId: string, name: string) => {
    room.send({ type, memberId });
    setUndo({ memberId, label: `${name}: ${type === "mark_cash" ? "cash mila" : "mila"}`, key: Date.now() });
  };
  const link = typeof window !== "undefined" ? `${window.location.origin}/r/${v.code}` : `/r/${v.code}`;
  const got = v.members.reduce((a, mm) => a + (["received", "cash"].includes(v.payments[mm.id]?.state) && mm.id !== v.hostMemberId ? v.bill.perMember[mm.id]?.total ?? 0 : 0), 0);
  const due = v.members.reduce((a, mm) => a + (mm.id !== v.hostMemberId && !["received", "cash"].includes(v.payments[mm.id]?.state) ? v.bill.perMember[mm.id]?.total ?? 0 : 0), 0);
  const qr = (() => { const q = qrcode(0, "M"); q.addData(link); q.make(); return q.createSvgTag({ cellSize: 3, margin: 2, scalable: true }); })();
  const share = async () => {
    const text = `${v.restaurant || "Bill"} ka hisaab. Apna hissa dekh aur UPI se bhej: ${link}`;
    if (navigator.share) await navigator.share({ text, url: link }).catch(() => {});
    else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank");
  };
  return (
    <main className="mx-auto max-w-xl px-4 pb-16 pt-4">
      <header className="flex items-end justify-between">
        <div>
          <p className="mono text-xs opacity-70">ROOM</p>
          <h1 className="display text-4xl">{v.code.slice(0, 3)} {v.code.slice(3)}</h1>
          {v.groupName && (
            <a href="/khata" className="hand mt-1 inline-flex -rotate-1 items-center gap-1 rounded-sm bg-[#8e1c1c] px-2 text-sm text-[#F6EED9] shadow">
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2h9a1 1 0 0 1 1 1v11H4a1 1 0 0 1-1-1zM5 5h6M5 8h6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
              {v.groupName} ke khate mein
            </a>
          )}
        </div>
        <div className="flex items-end gap-2">
          <p className="text-right text-sm"><Money p={got} className="font-semibold text-[var(--chutney-deep)]" /> mila<br /><Money p={due} className="font-semibold text-[var(--stamp-red)]" /> baaki</p>
          <button type="button" onClick={toggleSound} aria-pressed={sound} aria-label={`${t("host.sound")}: ${sound ? "on" : "off"}`} className="tap press grid place-items-center">
            <m.svg key={ring} width="34" height="34" viewBox="0 0 34 34" aria-hidden="true" initial={{ rotate: 0 }} animate={ring && !calm ? { rotate: [0, -20, 16, -10, 6, 0] } : { rotate: 0 }} transition={{ duration: 0.9 }} style={{ transformOrigin: "50% 15%" }}>
              <path d="M17 5c-6 0-9 5-9 11v5l-3 4h24l-3-4v-5c0-6-3-11-9-11Z" fill="#C9A24A" stroke="#1B1A17" strokeWidth="1.5" strokeLinejoin="round" />
              <circle cx="17" cy="4" r="2" fill="#C9A24A" stroke="#1B1A17" strokeWidth="1.5" />
              <circle cx="17" cy="28" r="2.5" fill="#8a6a2a" stroke="#1B1A17" strokeWidth="1.2" />
              {!sound && <path d="M6 30 28 6" stroke="#A61E1E" strokeWidth="2.2" strokeLinecap="round" />}
            </m.svg>
          </button>
        </div>
      </header>
      <section className="kot mt-3 flex items-center gap-3 rounded-md p-3">
        <div className="w-28 shrink-0 rounded bg-white p-1" dangerouslySetInnerHTML={{ __html: qr }} />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <button type="button" onClick={share} className="tap press rounded-md bg-[var(--stamp-red-deep)] px-3 font-semibold text-[#F6EED9]">{t("room.share")}</button>
          <a href={`/r/${v.code}?as=guest`} target="_blank" rel="noopener" className="tap press grid place-items-center rounded-md border border-[#1B1A17] px-3 text-sm">{t("room.friendView")}</a>
        </div>
      </section>

      {/* the chit spike: every coupon sent or settled flies onto it */}
      <section aria-label="Coupons" className="mt-3 flex items-end gap-3">
        <div className="relative h-20 w-16 shrink-0" aria-hidden="true">
          <div className="absolute bottom-0 left-1/2 h-3 w-12 -translate-x-1/2 rounded-full bg-[#8a6a2a] shadow" />
          <div className="absolute bottom-2 left-1/2 h-16 w-[3px] -translate-x-1/2 rounded-t-full bg-gradient-to-b from-[#f2d27a] to-[#8a6a2a]" />
          <AnimatePresence>
            {v.members
              .filter((mm) => mm.id !== v.hostMemberId && ["sent", "received", "cash"].includes(v.payments[mm.id]?.state))
              .map((mm, i) => (
                <m.div key={mm.id} className="kot absolute left-1/2 h-4 w-12 rounded-[2px] border border-[#1B1A1730] shadow-sm"
                  style={{ bottom: 10 + i * 5, marginLeft: -24, borderTop: `3px solid ${ink(mm.seat).fill}` }}
                  initial={calm ? { opacity: 0 } : { y: -60, x: 40, rotate: -25, opacity: 0 }} animate={{ y: 0, x: 0, rotate: i % 2 ? 4 : -5, opacity: 1 }} exit={{ opacity: 0, y: -20 }}
                  transition={{ type: "spring", stiffness: 420, damping: 30 }} />
              ))}
          </AnimatePresence>
        </div>
        <p className="hand pb-1 text-lg leading-tight">
          {v.members.filter((mm) => mm.id !== v.hostMemberId && ["sent", "received", "cash"].includes(v.payments[mm.id]?.state)).length} / {v.members.length - 1} coupon aaye
        </p>
      </section>

      {/* the cash drawer: one coin well per friend */}
      <section className="teak mt-4 rounded-xl p-3 shadow-inner">
        <ul className="grid grid-cols-2 gap-3">
          {v.members.map((mm) => {
            const p = v.payments[mm.id] ?? { state: "unpaid" };
            const total = v.bill.perMember[mm.id]?.total ?? 0;
            const isHost = mm.id === v.hostMemberId;
            return (
              <li key={mm.id} className="rounded-lg bg-[#3b2414] p-2 text-[#F6EED9] shadow-[inset_0_4px_10px_rgba(0,0,0,.6)]">
                <div className="flex min-w-0 items-start gap-1"><span className="mt-1.5 shrink-0"><Pattern seat={mm.seat} /></span><span className="hand line-clamp-2 min-w-0 text-lg font-bold leading-tight [overflow-wrap:anywhere]">{nameOf(mm)}</span></div>
                {!mm.joined && !isHost && <p className="text-[11px] leading-tight opacity-60">abhi link nahi khola</p>}
                <Money p={total} className="display text-2xl" />
                <AnimatePresence>
                  {(p.state === "sent" || p.state === "received" || p.state === "cash") && (
                    <m.div initial={{ y: -40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ type: "spring", stiffness: 420, damping: 32 }} className="flex gap-0.5 py-1" aria-label={p.state}>
                      {[0, 1, 2].map((i) => <Coin key={i} size={14} />)}
                      <span className="ml-1 text-xs font-semibold">{p.state === "sent" ? "Bheja" : p.state === "cash" ? "Cash" : "Mila"}</span>
                    </m.div>
                  )}
                </AnimatePresence>
                {isHost ? <p className="text-xs opacity-70">Tera hissa</p> : (
                  <div className="mt-1 flex flex-wrap gap-1 text-xs font-semibold">
                    {/* nothing on this seat yet: there is nothing to collect or remind about */}
                    {total === 0 && p.state === "unpaid" && <p className="w-full text-[11px] font-normal opacity-70">Abhi kuch nahi khaya</p>}
                    {p.state === "sent" && <button type="button" className="tap press rounded bg-[var(--chutney)] px-2 text-white" onClick={() => settleWith("confirm_received", mm.id, mm.name)}>{t("host.received")}</button>}
                    {p.state === "sent" && <button type="button" className="tap press rounded border px-2" onClick={() => room.send({ type: "reject_received", memberId: mm.id })}>{t("host.notReceived")}</button>}
                    {p.state === "unpaid" && total > 0 && <button type="button" className="tap press rounded border px-2" onClick={() => settleWith("mark_cash", mm.id, mm.name)}>{t("host.cash")}</button>}
                    {p.state === "unpaid" && total > 0 && <a className="tap press grid place-items-center rounded border px-2" target="_blank" rel="noopener" href={`https://wa.me/?text=${encodeURIComponent(`${mm.name}, ${v.restaurant || "bill"} ka tera hissa ₹${amountParam(total)} hai. Yahan dekh aur bhej: ${link}`)}`}>{t("host.nudge")}</a>}
                    {(p.state === "received" || p.state === "cash") && <Stamp text="MILA" color="#5CC98A" rotate={4} />}
                    {mm.joined && p.state === "unpaid" && <button type="button" className="tap press rounded border border-dashed px-2 opacity-80" onClick={() => setSure({ title: `${mm.name} ki seat khali karein?`, body: "Wo dobara link khol ke apni seat le sakta hai.", yes: "Haan, khali karo", run: () => room.send({ type: "reset_seat_device", memberId: mm.id }) })}>Seat khali karo</button>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {(v.status === "open" || v.status === "locked") && v.members.length < 20 && (
        <div className="mt-3 flex gap-2">
          <input value={newSeat} onChange={(e) => setNewSeat(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addSeat()} maxLength={24} placeholder="Dost ka naam" aria-label="Nayi seat ka naam" className="kot tap hand min-w-0 flex-1 rounded px-2 text-lg" />
          <button type="button" onClick={addSeat} disabled={!newSeat.trim()} className="tap press rounded-md bg-[#1B1A17] px-3 font-semibold text-[#F6EED9] disabled:opacity-40">{t("host.addSeat")}</button>
        </div>
      )}

      <p className="hand mt-4 text-base opacity-80">{v.status === "open" || v.status === "locked" ? "Kisi line pe tap karo: naam, daam ya kisne khaya, sab badal sakte ho." : ""}</p>
      <ClaimList room={room} canClaim={false} onEdit={(id) => setEditing(id)} />
      <AnimatePresence>{editing !== undefined && <HostItemSheet key={editing ?? "new"} room={room} itemId={editing} onClose={() => setEditing(undefined)} />}</AnimatePresence>
      {v.charges.length > 0 && (
        <section aria-label="Masala" className="mt-3">
          <h2 className="display text-xl">Masala</h2>
          <ul className="mt-1 flex flex-wrap gap-2">
            {v.charges.map((c) => (
              <li key={c.id}>
                <button type="button" disabled={!(v.status === "open" || v.status === "locked")} onClick={() => setCharge(c.id)} className={`tap press kot flex items-center gap-2 rounded-full border-2 px-3 text-sm ${c.removed ? "border-dashed border-[#1B1A1760] line-through opacity-60" : c.included ? "border-dashed border-[#1B1A17]" : "border-[#1B1A17]"}`}>
                  <span className="font-semibold">{c.label || c.kind.toUpperCase()}</span>
                  <Money p={v.bill.chargeAmounts[c.id] ?? 0} sign={c.kind !== "discount"} className="mono" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <AnimatePresence>{charge && <HostChargeSheet key={charge} room={room} chargeId={charge} onClose={() => setCharge(null)} />}</AnimatePresence>
      <section className="mt-4 flex flex-wrap gap-2 text-sm font-semibold">
        {v.status === "open" && <button type="button" className="tap press rounded-md border border-current px-3" onClick={() => room.send({ type: "lock" })}>{t("host.lock")}</button>}
        {v.status === "locked" && <button type="button" className="tap press rounded-md border border-current px-3" onClick={() => room.send({ type: "unlock" })}>Unlock</button>}
        {v.status !== "final" && v.status !== "closed" && <button type="button" disabled={v.bill.unclaimed.length > 0 || v.bill.diff !== 0} className="tap press rounded-md bg-[var(--chutney-deep)] px-3 text-white disabled:opacity-40" onClick={() => room.send({ type: "finalize" })}>{t("host.finalize")}</button>}
        {v.status === "final" && <button type="button" className="tap press rounded-md border border-current px-3" onClick={() => room.send({ type: "reopen" })}>Re-open</button>}
        {v.status !== "closed" && <button type="button" className="tap press rounded-md border border-[var(--stamp-red)] px-3 text-[var(--stamp-red)]" onClick={() => setSure({ title: "Room band karein?", body: "Sabke naam aur tera UPI ID mit jayenge. Dost phir hissa nahi dekh payenge.", yes: "Haan, band karo", run: () => room.send({ type: "close" }) })}>{t("host.close")}</button>}
        <span className="hand self-center text-lg opacity-80">Room {({ open: "khula hai", locked: "lock hai", final: "pakka ho gaya", closed: "band hai" } as Record<string, string>)[v.status] ?? v.status}</span>
      </section>
      {v.status !== "closed" && <Handover code={v.code} />}
      {/* the galla fills as the money comes in: empty at ₹0, full when every friend has paid */}
      <div className="mt-4 flex justify-center opacity-80"><Jar label="Galla" amount={`₹${amountParam(got)}`} color="#B87333" fill={got + due > 0 ? got / (got + due) : 0} /></div>
      <div className="mt-2 flex justify-center"><Thali seat={1} name={v.members[0] ? nameOf(v.members[0]) : "M"} size={56} /></div>
      <AnimatePresence>{sure && <ConfirmSheet title={sure.title} body={sure.body} yes={sure.yes} onYes={sure.run} onClose={() => setSure(null)} />}</AnimatePresence>
      <AnimatePresence>
        {undo && (
          // a slim banner along the top, so it never sits over the next seats' buttons
          <m.div key={undo.key} role="status" initial={{ y: -50, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -50, opacity: 0 }} transition={snap} className="kot fixed inset-x-0 top-0 z-50 mx-auto flex max-w-xl items-center gap-3 overflow-hidden rounded-b-md px-4 py-1.5 shadow-xl">
            <span className="hand min-w-0 flex-1 truncate text-lg font-bold">{undo.label}</span>
            <button type="button" className="tap press rounded-md bg-[#1B1A17] px-3 font-semibold text-[#F6EED9]" onClick={() => { room.send({ type: "undo_confirm", memberId: undo.memberId }); setUndo(null); }}>{t("undo")}</button>
            <m.span className="absolute inset-x-0 bottom-0 h-1 origin-left bg-[var(--chutney)]" initial={{ scaleX: 1 }} animate={{ scaleX: 0 }} transition={{ duration: 5, ease: "linear" }} />
          </m.div>
        )}
      </AnimatePresence>
    </main>
  );
}

/** The host fixes a line in the live room: its name, amount and quantity, who had it, or takes it off the bill. */
function HostItemSheet({ room, itemId, onClose }: { room: RoomApi; itemId: string | null; onClose: () => void }) {
  const v = room.view;
  const it = itemId ? v.items.find((i) => i.id === itemId) : undefined;
  const [name, setName] = useState(it?.name ?? "");
  const [amt, setAmt] = useState(it ? (it.amount / 100).toFixed(2) : "");
  const [qty, setQty] = useState(it?.qty ?? 1);
  const [err, setErr] = useState("");
  const [sure, setSure] = useState(false);
  const ref = useSheet<HTMLDivElement>(onClose);
  const claimed = new Set(v.claims.filter((c) => c.itemId === itemId).map((c) => c.memberId));
  const save = () => {
    const m = amt.replace(/,/g, "").trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
    if (!name.trim()) return setErr("Naam likho.");
    if (!m) return setErr("Daam sahi likho, jaise 120 ya 120.50");
    const amount = Number(m[1]) * 100 + Number((m[2] || "0").padEnd(2, "0"));
    if (it) room.send({ type: "edit_item", id: it.id, name: name.trim(), qty, amount, kind: it.kind });
    else room.send({ type: "add_item", id: crypto.randomUUID(), name: name.trim(), qty, amount, kind: "food" });
    onClose();
  };
  return (
    <m.div className="fixed inset-0 z-50 flex items-end bg-[#0008]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <m.div ref={ref} role="dialog" aria-modal="true" aria-label={it ? "Line badlo" : "Nayi line"} tabIndex={-1} className="kot mx-auto w-full max-w-xl rounded-t-2xl px-4 pb-6 pt-4 outline-none" initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={snap} onClick={(e: React.MouseEvent) => e.stopPropagation()}>
        <h2 className="display text-3xl">{it ? "Line badlo" : "Nayi line"}</h2>
        <label className="mt-2 block text-sm font-semibold">Naam
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="tap mono mt-1 w-full border-b-2 border-[#1B1A17] bg-transparent outline-none" />
        </label>
        <div className="mt-2 flex items-end gap-3">
          <label className="block flex-1 text-sm font-semibold">Daam (₹)
            <input value={amt} inputMode="decimal" onChange={(e) => setAmt(e.target.value)} className="tap mono mt-1 w-full border-b-2 border-[#1B1A17] bg-transparent outline-none" />
          </label>
          <div className="flex items-center gap-1">
            <button type="button" aria-label="Ek kam" className="tap press rounded border border-[#1B1A17]" onClick={() => setQty((q) => Math.max(1, q - 1))}>−</button>
            <span className="mono w-10 text-center">{qty}x</span>
            <button type="button" aria-label="Ek zyada" className="tap press rounded border border-[#1B1A17]" onClick={() => setQty((q) => Math.min(99, q + 1))}>+</button>
          </div>
        </div>
        {it && (
          <div className="mt-3">
            <p className="text-sm font-semibold">Kisne khaya</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {v.members.map((mm) => {
                const on = claimed.has(mm.id);
                return (
                  <button key={mm.id} type="button" aria-pressed={on} onClick={() => room.send(on ? { type: "unclaim", itemId: it.id, memberId: mm.id } : { type: "claim", itemId: it.id, memberId: mm.id })} className={`tap press flex items-center gap-1 rounded-full border-2 px-3 ${on ? "border-[#1B1A17] bg-[#fff3c4]" : "border-[#1B1A1740]"}`}>
                    <Pattern seat={mm.seat} /> <span className="hand text-lg" style={{ color: ink(mm.seat).text }}>{seatName(v, mm)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {err && <p role="alert" className="mt-2 font-semibold text-[var(--stamp-red-deep)]">{err}</p>}
        <div className="mt-4 flex gap-2">
          {it && <button type="button" onClick={() => setSure(true)} className="tap press rounded-md border-2 border-[var(--stamp-red-deep)] px-3 font-semibold text-[var(--stamp-red-deep)]">Hatao</button>}
          <button type="button" onClick={save} className="tap press flex-1 rounded-md bg-[var(--chutney-deep)] text-lg font-semibold text-white">Ho gaya</button>
        </div>
      </m.div>
      <AnimatePresence>{sure && it && <ConfirmSheet title={`${it.name} bill se hatayein?`} yes="Haan, hatao" onYes={() => { room.send({ type: "delete_item", itemId: it.id }); onClose(); }} onClose={() => setSure(false)} />}</AnimatePresence>
    </m.div>
  );
}

/** The host changes a charge in the live room: its amount, how it splits, included in prices, or takes it off. */
function HostChargeSheet({ room, chargeId, onClose }: { room: RoomApi; chargeId: string; onClose: () => void }) {
  const v = room.view;
  const c = v.charges.find((x) => x.id === chargeId);
  const [val, setVal] = useState(c ? (Math.abs(c.value) / 100).toFixed(2) : "");
  const [err, setErr] = useState("");
  const [sure, setSure] = useState(false);
  const ref = useSheet<HTMLDivElement>(onClose);
  if (!c) return null;
  const send = (patch: Partial<Charge>) => room.send({ type: "set_charge", charge: { ...c, ...patch } });
  const save = () => {
    const m = val.replace(/,/g, "").trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
    if (!m) return setErr(c.mode === "percent" ? "Percent sahi likho, jaise 5 ya 2.5" : "Rakam sahi likho, jaise 40 ya 40.50");
    const n = Number(m[1]) * 100 + Number((m[2] || "0").padEnd(2, "0"));
    send({ value: c.kind === "roundoff" && c.value < 0 ? -n : n });
    onClose();
  };
  return (
    <m.div className="fixed inset-0 z-50 flex items-end bg-[#0008]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <m.div ref={ref} role="dialog" aria-modal="true" aria-label={`${c.label} badlo`} tabIndex={-1} className="kot mx-auto w-full max-w-xl rounded-t-2xl px-4 pb-6 pt-4 outline-none" initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={snap} onClick={(e: React.MouseEvent) => e.stopPropagation()}>
        <div className="flex items-center gap-3">
          <Jar label={c.label.slice(0, 10)} amount={`₹${amountParam(v.bill.chargeAmounts[c.id] ?? 0)}`} color={c.kind === "discount" ? "#D62828" : c.kind === "service" ? "#2E9E5B" : c.kind === "vat" ? "#E8578B" : "#F4B400"} closed={c.removed} outline={c.included} flipped={c.kind === "discount"} />
          <div className="min-w-0">
            <h2 className="display text-3xl leading-tight">{c.label || c.kind.toUpperCase()}</h2>
            <p className="text-sm opacity-80">{c.scope ? `${c.scope.length} cheezon pe` : "Poore bill pe"} · {c.split === "equal" ? "barabar" : "hisaab se"}</p>
          </div>
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm font-semibold">
          {c.mode === "percent" ? "Percent" : "Rakam (₹)"}
          <input value={val} inputMode="decimal" onChange={(e) => setVal(e.target.value)} className="tap mono w-28 border-b-2 border-[#1B1A17] bg-transparent text-lg outline-none" />
          {c.mode === "percent" && <span>%</span>}
        </label>
        <div className="mt-3 flex flex-wrap gap-2 text-sm font-semibold">
          {c.kind === "service" && <button type="button" aria-pressed={c.removed} onClick={() => send({ removed: !c.removed })} className="tap press rounded-md border border-[#1B1A17] px-3">{c.removed ? "Service wapas lagao" : "Service charge hata do"}</button>}
          {c.kind !== "discount" && <button type="button" aria-pressed={c.included} onClick={() => send({ included: !c.included })} className="tap press rounded-md border border-[#1B1A17] px-3">Daam mein shamil {c.included ? "✓" : ""}</button>}
          <button type="button" onClick={() => send({ split: c.split === "equal" ? "proportional" : "equal" })} className="tap press rounded-md border border-[#1B1A17] px-3">{c.split === "equal" ? "Barabar baanto" : "Hisaab se"}</button>
        </div>
        {err && <p role="alert" className="mt-2 font-semibold text-[var(--stamp-red-deep)]">{err}</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={() => setSure(true)} className="tap press rounded-md border-2 border-[var(--stamp-red-deep)] px-3 font-semibold text-[var(--stamp-red-deep)]">Hatao</button>
          <button type="button" onClick={save} className="tap press flex-1 rounded-md bg-[var(--chutney-deep)] text-lg font-semibold text-white">Ho gaya</button>
        </div>
      </m.div>
      <AnimatePresence>{sure && <ConfirmSheet title={`${c.label || c.kind.toUpperCase()} bill se hatayein?`} yes="Haan, hatao" onYes={() => { room.send({ type: "remove_charge", chargeId: c.id }); onClose(); }} onClose={() => setSure(false)} />}</AnimatePresence>
    </m.div>
  );
}

/**
 * "Galla doosre phone pe do": a one-time link and QR, good for 10 minutes. Whoever opens it gets the host
 * controls and this phone becomes a viewer. The UPI ID and the shares do not change.
 */
function Handover({ code }: { code: string }) {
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
      const j = (await r.json()) as { path?: string; expires?: string; error?: string };
      if (!r.ok || !j.path) throw new Error(j.error || "Link nahi bana. Thodi der mein phir try karo.");
      setLink({ url: `${window.location.origin}${j.path}`, expires: Date.parse(j.expires ?? "") || Date.now() + 600000 });
      setNow(Date.now());
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  const left = link ? Math.max(0, Math.ceil((link.expires - now) / 60000)) : 0;
  const qr = link
    ? (() => {
        const q = qrcode(0, "M");
        q.addData(link.url);
        q.make();
        return q.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
      })()
    : "";
  return (
    <section className="mt-5">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="tap press hand flex w-full items-center gap-2 text-left text-lg">
        <svg width="26" height="22" viewBox="0 0 26 22" aria-hidden="true"><rect x="1" y="5" width="11" height="15" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" /><rect x="14" y="2" width="11" height="15" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M8 3q5-3 9 0" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        <span className="flex-1 underline decoration-dotted underline-offset-4">Galla doosre phone pe do</span>
        <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <m.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="kot mt-2 rounded-md p-3 text-sm">
              <p>Phone ki battery ja rahi hai? Ye link jis phone pe khulega, Mila aur Nahi aaya wahan se hoga. Is phone se galla chala jayega. UPI ID aur sabke hisse wahi rahenge.</p>
              {!link || left === 0 ? (
                <button type="button" disabled={busy} onClick={make} className="tap press mt-2 w-full rounded-md bg-[#1B1A17] font-semibold text-[#F6EED9] disabled:opacity-50">{busy ? "..." : link ? "Naya link banao" : "Link banao (10 minute)"}</button>
              ) : (
                <div className="mt-2 flex items-center gap-3">
                  <div className="w-28 shrink-0 rounded bg-white p-1" dangerouslySetInnerHTML={{ __html: qr }} />
                  <div className="min-w-0">
                    <p className="hand text-lg leading-tight">{left} minute tak chalega, ek hi baar</p>
                    <button type="button" onClick={async () => { await navigator.clipboard.writeText(link.url).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500); }} className="tap press mt-1 rounded-md border border-[#1B1A17] px-3 font-semibold">{copied ? "Copy ho gaya" : "Link copy karo"}</button>
                  </div>
                </div>
              )}
              {err && <p role="alert" className="mt-2 font-semibold text-[var(--stamp-red-deep)]">{err}</p>}
            </div>
          </m.div>
        )}
      </AnimatePresence>
    </section>
  );
}
