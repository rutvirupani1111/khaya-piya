"use client";
// The host's side of a live bill: who owes what, who has paid, editing a line, and handing the bill to another phone.
// Loaded only on the host's phone, so a friend's first download stays small.
import { AnimatePresence } from "motion/react";
import { useEffect, useState } from "react";
import { chargeAmount, scopeTotal, toPaise, type Charge } from "@/lib/money";
import { problemsOf } from "@/lib/money/check";
import { errText } from "@/lib/words";
import { owedOf, paidOf } from "@/lib/room/ops";
import { Money } from "./art";
import { usePrefs } from "./Prefs";
import { AppHeader, Confirm, DemoGuide, NameLimit, PersonBadge, Sheet, StepHeader, Tick, badgesFor, fitName, useSnack } from "./ui";
import { Qr, SyncDot, countOf, money, seatName, type RoomApi } from "./Room";

function noteFinal(code: string) {
  try {
    const seen = JSON.parse(localStorage.getItem("kp_finals") || "[]") as string[];
    if (!seen.includes(code)) localStorage.setItem("kp_finals", JSON.stringify([...seen, code].slice(-20)));
  } catch {}
}

export function HostRoom({ room }: { room: RoomApi }) {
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
    if (amount > 100_000_000) return setErr(t("err.tooBig"));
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
      {it && it.qty > 1 && it.qty <= 20 && v.items.length + it.qty - 1 <= 80 && (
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
      <div className="relative mt-1">
        {c.mode === "amount" && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true">₹</span>}
        <input id="kp-hcv" inputMode="decimal" value={val} onChange={(e) => { setVal(e.target.value); setErr(""); }} className={`field num ${c.mode === "amount" ? "pl-7" : "pr-8"}`} />
        {c.mode === "percent" && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true">%</span>}
      </div>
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
    if (val.trim() && (p == null || p <= 0 || p > 100_000_000)) return setErr(true);
    room.send({ type: "set_total", total: p });
    onClose();
  };
  return (
    <Sheet title={t("total.title")} onClose={onClose}>
      <p className="mt-1 text-[15px] text-[var(--muted)]">{t("total.why", { sum: money(v.bill.computedTotal - v.bill.autoRoundoff) })}</p>
      <label htmlFor="kp-hgt" className="mt-3 block font-semibold">{t("counter.total")}</label>
      <div className="relative mt-1">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true">₹</span>
        <input id="kp-hgt" inputMode="decimal" value={val} onChange={(e) => { setVal(e.target.value); setErr(false); }} placeholder={t("counter.totalPh")} aria-invalid={err} className="field num pl-7" />
      </div>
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
      const j = (await r.json().catch(() => ({}))) as { path?: string; expires?: string; error?: string; code?: string };
      if (!r.ok || !j.path) throw new Error(errText(j, t));
      setLink({ url: `${window.location.origin}${j.path}`, expires: Date.parse(j.expires ?? "") || Date.now() + 600000 });
      setNow(Date.now());
    } catch (e) {
      setErr(e instanceof TypeError ? t("err.network") : (e as Error).message || t("err.generic"));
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
          <p className="text-[15px]">{t(left === 1 ? "handover.leftOne" : "handover.left", { n: left })}</p>
          <button type="button" onClick={async () => { await navigator.clipboard.writeText(link.url).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500); }} className="btn btn-secondary btn-sm">{copied ? t("copied") : t("handover.copy")}</button>
        </div>
      )}
      {err && <p role="alert" className="mt-2 font-semibold text-[var(--error)]">{err}</p>}
    </div>
  );
}
