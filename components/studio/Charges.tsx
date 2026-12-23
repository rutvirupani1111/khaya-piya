"use client";
// Step 3: taxes and charges. The bill's taxes are split by what each person had; nothing about the total changes
// without a question first. Then the person splitting the bill sends it to friends.
import { AnimatePresence } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { chargeAmount, computeBill, rupees, scopeTotal, toPaise, type Charge, type ChargeKind } from "@/lib/money";
import { problemsOf, type Problem } from "@/lib/money/check";
import { DEMO_HOST, isPlaceholder, kvGet, kvSet, uid, type Draft } from "@/lib/draft";
import { errText } from "@/lib/words";
import { Money } from "../art";
import { Tiffin, tiffinInk } from "../khata/art";
import { usePrefs } from "../Prefs";
import { AppHeader, BottomBar, DemoGuide, MissingDraft, PersonBadge, Sheet, StepHeader, Tick, badgesFor } from "../ui";
import { detachGroup } from "./Counter";
import { useDraft } from "./useDraft";

/** A payee name in any script: letters, marks, spaces, dots, apostrophes and hyphens. */
const PAYEE_OK = /^[\p{L}\p{M} .'’-]{1,40}$/u;
const VPA_OK = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
const ADD_KINDS: ChargeKind[] = ["tip", "discount", "service", "packing", "delivery", "cgst", "sgst", "vat", "other"];

const money = (p: number) => `${p < 0 ? "−" : ""}₹${rupees(Math.abs(p))}`;

export function Charges({ localId }: { localId: string }) {
  const { t } = usePrefs();
  const router = useRouter();
  const { d, missing, update, undo, canUndo } = useDraft(localId, "load");
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [totalSheet, setTotalSheet] = useState(false);
  const [vpa, setVpa] = useState("");
  const [payee, setPayee] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [tried, setTried] = useState(false);
  // the bill page comes next: fetch its host screens now, so "Open the bill" does not wait on a download
  useEffect(() => {
    import("../RoomHost").catch(() => {});
  }, []);
  useEffect(() => {
    kvGet<{ vpa: string; payee: string }>("host").then((h) => { if (h) { setVpa((v) => v || h.vpa); setPayee((p) => p || h.payee); } }).catch(() => {});
  }, []);
  // no saved name yet: start from the name given to the first seat
  const seat1 = d?.members[0]?.name.trim() ?? "";
  useEffect(() => {
    if (seat1 && !isPlaceholder(seat1)) setPayee((cur) => cur || seat1.slice(0, 40));
  }, [seat1]);
  const bill = useMemo(() => (d ? computeBill({ members: d.members, items: d.items, charges: d.charges, claims: d.claims, printedTotal: d.printedTotal }) : null), [d]);
  if (missing) return <MissingDraft />;
  if (!d || !bill) return <ChargesSkeleton />;

  const problems = problemsOf(d, bill);
  const badges = badgesFor(d.members);
  const nameOf = (id: string) => {
    const mm = d.members.find((x) => x.id === id);
    return !mm ? "" : isPlaceholder(mm.name) ? t("you") : mm.name;
  };
  const labelOf = (c: Pick<Charge, "label" | "kind">) => c.label?.trim() || t(`kind.${c.kind}` as "kind.other");
  const dishName = (id: string) => d.items.find((i) => i.id === id)?.name ?? "";
  const ok = bill.balanced;
  const payeeBad = payee.trim() !== "" && !PAYEE_OK.test(payee.trim());
  const vpaBad = !d.demo && vpa.trim() !== "" && !VPA_OK.test(vpa.trim());
  const formReady = !!payee.trim() && !payeeBad && (d.demo || VPA_OK.test(vpa.trim()));

  const openRoom = async () => {
    setTried(true);
    setErr("");
    if (ok && !formReady) {
      // the field that is missing may sit under the bottom bar on a phone: bring it up and put the cursor in it
      const el = document.getElementById(!payee.trim() || payeeBad ? "kp-payee" : "kp-vpa");
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      (el as HTMLInputElement | null)?.focus({ preventScroll: true });
    }
    if (!ok || !formReady) return;
    setBusy(true);
    try {
      const name = payee.trim();
      await kvSet("host", { vpa: d.demo ? "" : vpa.trim(), payee: name }).catch(() => {});
      const r = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": `${d.id}:${d.updatedAt}` },
        body: JSON.stringify({ restaurant: d.restaurant, payeeName: name, vpa: d.demo ? "" : vpa.trim(), printedTotal: d.printedTotal, members: d.members.map((mm, i) => (i === 0 && isPlaceholder(mm.name) ? { ...mm, name: name.slice(0, 24) } : mm)), items: d.items, charges: d.charges, claims: d.claims, demo: d.demo, groupId: d.demo ? null : d.groupId ?? null }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(errText(j, t));
      try { localStorage.setItem("kp_dev", j.devToken); } catch {}
      update((x) => ({ ...x, roomCode: j.code }));
      router.push(`/r/${j.code}`);
    } catch (e) {
      // a dropped connection says so in plain words, not the browser's "Failed to fetch"
      setErr(e instanceof TypeError ? t("err.network") : (e as Error).message || t("err.generic"));
      setBusy(false);
    }
  };

  /** Turn a problem into one plain sentence and the one button that fixes it. */
  const problemLine = (p: Problem) => {
    if (p.kind === "unclaimed") {
      const names = p.itemIds.map(dishName);
      return (
        <div className="notice notice-warn">
          <p>{t(p.itemIds.length === 1 ? "prob.unclaimedOne" : "prob.unclaimed", { n: p.itemIds.length, list: names.length > 4 ? `${names.slice(0, 4).join(", ")} ${t("list.more", { n: names.length - 4 })}` : names.join(", ") })}</p>
          <Link href={`/bill/${d.id}`} className="btn btn-secondary btn-sm mt-2 bg-transparent">{t("prob.assign")}</Link>
        </div>
      );
    }
    if (p.kind === "uncharged") {
      const c = d.charges.find((x) => x.id === p.chargeId);
      if (!c) return null;
      const drinks = d.items.filter((i) => i.kind === "drink").map((i) => i.id);
      return (
        <div className="notice notice-warn">
          <p>{t("prob.uncharged", { charge: labelOf(c), amount: money(p.amount) })}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {c.kind === "vat" && drinks.length > 0 && <button type="button" onClick={() => setC(c.id, { scope: drinks })} className="btn btn-secondary btn-sm bg-transparent">{t("prob.onDrinks")}</button>}
            <button type="button" onClick={() => setC(c.id, { scope: null })} className="btn btn-secondary btn-sm bg-transparent">{t("prob.onWhole")}</button>
            <button type="button" onClick={() => setOpen(c.id)} className="btn btn-quiet btn-sm">{t("prob.edit")}</button>
          </div>
        </div>
      );
    }
    if (p.kind === "discount") {
      const c = d.charges.find((x) => x.id === p.chargeId);
      if (!c) return null;
      return (
        <div className="notice notice-warn">
          <p>{t("prob.discount", { charge: labelOf(c) })}</p>
          <button type="button" onClick={() => setOpen(c.id)} className="btn btn-secondary btn-sm mt-2 bg-transparent">{t("prob.edit")}</button>
        </div>
      );
    }
    if (p.kind === "off") {
      const names = p.chargeIds.map((id) => d.charges.find((c) => c.id === id)).filter((c): c is Charge => !!c).map(labelOf);
      return (
        <div className="notice notice-warn">
          <p>{t(names.length === 1 ? "prob.offOne" : "prob.off", { list: names.join(", "), amount: money(p.amount), shares: money(bill.sharesTotal), printed: money(d.printedTotal ?? 0) })}</p>
          <button type="button" onClick={() => update((x) => ({ ...x, charges: x.charges.map((c) => (p.chargeIds.includes(c.id) ? { ...c, included: false, removed: false } : c)) }))} className="btn btn-secondary btn-sm mt-2 bg-transparent">{t("prob.turnOn")}</button>
        </div>
      );
    }
    return (
      <div className="notice notice-warn">
        <p>{t("prob.gap", { computed: money(p.computed), printed: money(p.printed), diff: money(Math.abs(p.diff)) })}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Link href={`/bill/${d.id}/edit`} className="btn btn-secondary btn-sm bg-transparent">{t("prob.editDishes")}</Link>
          <button type="button" onClick={() => setTotalSheet(true)} className="btn btn-quiet btn-sm">{t("prob.changeTotal")}</button>
        </div>
      </div>
    );
  };
  function setC(id: string, patch: Partial<Charge>) {
    update((x) => ({ ...x, charges: x.charges.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
  }

  const chargesSum = d.charges.reduce((a, c) => a + (bill.chargeAmounts[c.id] ?? 0), 0) + bill.autoRoundoff;
  // say what is wrong, not just that something is
  const firstProblem = problems[0]?.kind;
  const fixWhy = firstProblem === "off" ? t("send.fixOff") : firstProblem === "gap" ? t("send.fixGap") : firstProblem === "unclaimed" ? t("send.fixDishes") : t("send.fixFirst");
  const reason = !ok ? fixWhy : !payee.trim() ? t("send.needName") : payeeBad ? t("room.payeeBad") : !d.demo && !VPA_OK.test(vpa.trim()) ? (vpa.trim() ? t("room.vpaBad") : t("send.needVpa")) : "";
  // say only what this bill has: no "service charge" line on a bill without one
  const live = d.charges.filter((c) => !c.removed && !c.included);
  const hasTax = live.some((c) => ["cgst", "sgst", "utgst", "igst", "vat"].includes(c.kind));
  const hasService = live.some((c) => c.kind === "service");
  const subKey = hasTax && hasService ? "charges.sub" : hasTax ? "charges.subTax" : hasService ? "charges.subService" : live.length ? "charges.subOther" : null;

  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-40 lg:max-w-6xl lg:pb-16">
      <AppHeader />
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start lg:gap-10">
        <div className="min-w-0">
          <StepHeader step={3} back={`/bill/${d.id}`} backLabel={t("back.who")} />
          {d.demo && <DemoGuide at={3} onReset={() => router.replace("/demo")} />}
          <h1 id="kp-each" className="display mt-4 text-3xl">{t("charges.each")}</h1>
          {subKey && <p className="mt-1 text-[var(--muted)]">{t(subKey)}</p>}

          <section className="mt-4 space-y-2" aria-live="polite">
            {ok ? (
              <p className="notice notice-ok flex flex-wrap items-center gap-x-2 font-semibold text-[var(--green)]">
                <Tick />
                <span className="min-w-0 flex-1">{d.printedTotal != null ? t("charges.match", { total: money(bill.sharesTotal) }) : t("charges.matchNoTotal", { total: money(bill.sharesTotal) })}</span>
                <button type="button" onClick={() => setTotalSheet(true)} className="btn-quiet tap text-[15px] text-[var(--text)]">{d.printedTotal != null ? t("charges.changeTotal") : t("charges.addTotal")}</button>
              </p>
            ) : (
              <>
                {problems.map((p, i) => <div key={`${p.kind}-${i}`}>{problemLine(p)}</div>)}
                <p className="flex flex-wrap items-center gap-x-2 text-[15px]">
                  <span>{t("charges.billTotal")}: <b className="num">{d.printedTotal != null ? money(d.printedTotal) : t("charges.noTotal")}</b></span>
                  <button type="button" onClick={() => setTotalSheet(true)} className="btn-quiet tap text-[15px]">{d.printedTotal != null ? t("charges.changeTotal") : t("charges.addTotal")}</button>
                </p>
              </>
            )}
          </section>

          <section className="mt-4" aria-labelledby="kp-each">
            {/* two columns only where a card still has room for a name next to a ₹1,234.56 share */}
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {d.members.map((mm) => {
                const p = bill.perMember[mm.id];
                const coins = bill.bonuses.filter((b) => b.memberId === mm.id);
                return (
                  <li key={mm.id} className="card">
                    {/* the whole row opens the breakdown: what this person had, and their part of each charge */}
                    <details className="group">
                      <summary aria-label={`${nameOf(mm.id)}, ${money(p?.total ?? 0)}. ${t("charges.details")}`} className="tap flex cursor-pointer list-none items-center gap-2 rounded-[inherit] p-3 hover:bg-[var(--hover)] [&::-webkit-details-marker]:hidden">
                        <PersonBadge seat={mm.seat} label={badges[mm.id]} />
                        <span className="wrap-any clamp-2 min-w-0 flex-1 font-semibold leading-snug" title={mm.name}>{nameOf(mm.id)}</span>
                        <span className="num shrink-0 text-xl font-bold">{money(p?.total ?? 0)}</span>
                        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 opacity-60 transition-transform group-open:rotate-90"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      </summary>
                      <ul className="space-y-0.5 px-3 pb-3 text-[15px]">
                        {(p?.lines ?? []).map((l) => (
                          <li key={l.itemId} className="flex justify-between gap-2"><span className="wrap-any min-w-0">{dishName(l.itemId)}{l.of > l.weight ? ` (${l.weight}/${l.of})` : ""}</span><Money p={l.share} className="num shrink-0" /></li>
                        ))}
                        {Object.entries(p?.charges ?? {}).map(([cid, a]) => {
                          const c = d.charges.find((x) => x.id === cid);
                          return <li key={cid} className="flex justify-between gap-2 text-[var(--muted)]"><span className="wrap-any min-w-0">{c ? labelOf(c) : t("charges.roundoff")}</span><Money p={a} sign className="num shrink-0" /></li>;
                        })}
                      </ul>
                      {coins.length > 0 && <p className="px-3 pb-3 text-sm text-[var(--muted)]">{t(coins.length === 1 ? "charges.roundingOne" : "charges.rounding", { n: coins.length, list: coins.map((c) => c.label).join(", ") })}</p>}
                    </details>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* the bill's taxes, folded under the shares; open when one of them needs a look */}
          <details className="card mt-4" open={!ok || undefined}>
            <summary className="tap flex cursor-pointer items-center gap-3 px-4 py-3 font-semibold">
              <span className="min-w-0 flex-1">{t("charges.title")}</span>
              <Money p={chargesSum} sign className="num shrink-0" />
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 opacity-60"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </summary>
            {d.charges.length === 0 ? (
              <p className="border-t border-[var(--line)] px-4 py-3 text-[var(--muted)]">{t("charges.none")}</p>
            ) : (
              <ul className="divide-y divide-[var(--line)] border-t border-[var(--line)]">
                {d.charges.map((c) => {
                  const amt = bill.chargeAmounts[c.id] ?? 0;
                  const off = c.included || c.removed;
                  const on = c.scope ? c.scope.map(dishName).filter(Boolean) : null;
                  // only what differs from the usual (whole bill, split by what each had) gets a second line
                  const where = !on ? "" : on.length <= 2 ? t("charges.onList", { list: on.join(", ") }) : t("charges.onN", { n: on.length });
                  const sub = [where, c.split === "equal" ? t("charges.equal") : ""].filter(Boolean).join(" · ");
                  return (
                    <li key={c.id}>
                      <button type="button" onClick={() => setOpen(c.id)} className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[var(--hover)]">
                        <span className="min-w-0 flex-1">
                          <span className="wrap-any block font-semibold leading-snug">{labelOf(c)}{c.mode === "percent" ? ` (${c.value / 100}%)` : ""}</span>
                          {sub && <span className="block text-[15px] text-[var(--muted)]">{sub}</span>}
                        </span>
                        {off ? <span className="shrink-0 rounded-md border border-[var(--line-strong)] px-2 py-0.5 text-sm font-bold">{t("charges.off")}</span> : <Money p={amt} sign className="num shrink-0 font-semibold" />}
                        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 opacity-60"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      </button>
                    </li>
                  );
                })}
                {bill.autoRoundoff !== 0 && (
                  <li className="flex items-center gap-3 px-4 py-2.5">
                    <span className="min-w-0 flex-1"><span className="block font-semibold">{t("charges.roundoff")}</span><span className="block text-[15px] text-[var(--muted)]">{t("charges.roundoffSub")}</span></span>
                    <Money p={bill.autoRoundoff} sign className="num shrink-0 font-semibold" />
                  </li>
                )}
              </ul>
            )}
            <div className="border-t border-[var(--line)] p-2">
              <button type="button" onClick={() => setAdding(true)} className="btn btn-quiet w-full justify-start">{t("charges.add")}</button>
            </div>
          </details>
        </div>

        <aside className="min-w-0 lg:sticky lg:top-4">
          <section className="card mt-6 p-4 lg:mt-10" aria-labelledby="kp-send">
            <h2 id="kp-send" className="text-lg font-bold">{t("send.title")}</h2>
            {!d.demo && <p className="mt-0.5 text-[15px] text-[var(--muted)]">{t("send.sub")}</p>}
            <label htmlFor="kp-payee" className="mt-3 block font-semibold">{t("room.payee")}</label>
            <input id="kp-payee" value={payee} maxLength={40} onChange={(e) => setPayee(e.target.value.slice(0, 40))} aria-invalid={payeeBad || (tried && !payee.trim())} aria-describedby="kp-payee-hint" className="field mt-1" autoComplete="name" placeholder={d.demo ? DEMO_HOST : undefined} />
            <p id="kp-payee-hint" className={`mt-1 text-sm ${payeeBad ? "font-semibold text-[var(--error)]" : "text-[var(--muted)]"}`}>{payeeBad ? t("room.payeeBad") : t("room.payeeHint")}</p>
            {!d.demo && (
              <>
                <label htmlFor="kp-vpa" className="mt-3 block font-semibold">{t("room.vpa")}</label>
                <input id="kp-vpa" value={vpa} onChange={(e) => setVpa(e.target.value.replace(/\s+/g, ""))} placeholder={t("room.vpaPh")} aria-invalid={vpaBad} aria-describedby="kp-vpa-hint" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} className="field mt-1" />
                <p id="kp-vpa-hint" className={`mt-1 text-sm ${vpaBad ? "font-semibold text-[var(--error)]" : "text-[var(--muted)]"}`}>{vpaBad ? t("room.vpaBad") : t("room.vpaHint")}</p>
              </>
            )}
            {d.groupId && !d.demo && (
              <p className="mt-3 flex items-center gap-2 text-[15px]">
                <Tiffin n={tiffinInk(d.groupId)} size={20} />
                <span className="wrap-any min-w-0 flex-1">{t("khata.writesTo", { name: d.groupName ?? "" })}</span>
                <button type="button" onClick={() => update(detachGroup)} className="btn-quiet tap text-sm">{t("khata.dontWrite")}</button>
              </p>
            )}
            {err && <p role="alert" className="notice notice-error mt-3 font-semibold">{err}</p>}
          </section>
          <BottomBar>
            {canUndo && <button type="button" onClick={undo} className="btn btn-secondary">{t("undo")}</button>}
            <div className="min-w-0 flex-1">
              <button type="button" aria-disabled={!ok || !formReady || busy} aria-describedby={reason ? "kp-send-why" : undefined} onClick={openRoom} className="btn btn-primary w-full text-lg">
                {busy ? t("send.opening") : t("send.cta")}
              </button>
              {reason && <p id="kp-send-why" className="mt-1 text-center text-sm text-[var(--muted)]">{reason}</p>}
            </div>
          </BottomBar>
        </aside>
      </div>

      <AnimatePresence>
        {open && (
          <ChargeSheet key={open} d={d} gapNow={bill.diff} chargeId={open} labelOf={labelOf} onClose={() => setOpen(null)} update={update}
            onRemoved={() => {}} />
        )}
      </AnimatePresence>
      <AnimatePresence>{adding && <AddChargeSheet d={d} gapNow={bill.diff} onClose={() => setAdding(false)} update={update} />}</AnimatePresence>
      <AnimatePresence>{totalSheet && <TotalSheet d={d} computed={bill.computedTotal - bill.autoRoundoff} onClose={() => setTotalSheet(false)} update={update} />}</AnimatePresence>
    </main>
  );
}

/** Two ways the Grand Total can go when a charge changes: it changed on the bill too, or it was read wrong. */
function TotalChoice({ printed, next, value, onChange, changedLabel, keptLabel }: { printed: number; next: number; value: "change" | "keep"; onChange: (v: "change" | "keep") => void; changedLabel: string; keptLabel: string }) {
  const { t } = usePrefs();
  return (
    <fieldset className="mt-3">
      <legend className="font-semibold">{t("total.q")}</legend>
      <label className="mt-1 flex min-h-11 cursor-pointer items-start gap-3 py-1">
        <input type="radio" name="kp-total" checked={value === "change"} onChange={() => onChange("change")} className="mt-1 size-5 shrink-0 accent-[var(--primary)]" />
        <span>{t("total.becomes", { total: money(next) })}<span className="block text-[15px] text-[var(--muted)]">{changedLabel}</span></span>
      </label>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
        <input type="radio" name="kp-total" checked={value === "keep"} onChange={() => onChange("keep")} className="mt-1 size-5 shrink-0 accent-[var(--primary)]" />
        <span>{t("total.stays", { total: money(printed) })}<span className="block text-[15px] text-[var(--muted)]">{keptLabel}</span></span>
      </label>
    </fieldset>
  );
}

/** One charge: its amount, the dishes it applies to, and how it is split. Remove asks first. */
function ChargeSheet({ d, gapNow, chargeId, labelOf, onClose, update, onRemoved }: { d: Draft; gapNow: number; chargeId: string; labelOf: (c: Charge) => string; onClose: () => void; update: (fn: (d: Draft) => Draft) => void; onRemoved: (name: string) => void }) {
  const { t } = usePrefs();
  const c = d.charges.find((x) => x.id === chargeId);
  const [val, setVal] = useState(c ? (Math.abs(c.value) / 100).toFixed(2).replace(/\.00$/, c.mode === "percent" ? "" : ".00") : "");
  const [scope, setScope] = useState<string[] | null>(c?.scope ?? null);
  const [split, setSplit] = useState<Charge["split"]>(c?.split ?? "proportional");
  const [confirm, setConfirm] = useState<null | "save" | "remove">(null);
  const [choice, setChoice] = useState<"change" | "keep">("change");
  const [err, setErr] = useState("");
  if (!c) return null;
  const now = chargeAmount(c, d.items);
  const typed = toPaise(val);
  const draft: Charge = { ...c, value: typed == null ? c.value : c.kind === "roundoff" && c.value < 0 ? -typed : typed, scope: scope && scope.length === d.items.length ? null : scope, split, included: false, removed: false };
  const next = chargeAmount(draft, d.items);
  const delta = next - now;
  const ids = scope ?? d.items.map((i) => i.id);
  // ticked dishes first, so a tax on one drink shows its drink without scrolling
  const ordered = [...d.items].sort((a, b) => Number(!ids.includes(a.id)) - Number(!ids.includes(b.id)));
  const toggle = (id: string) => {
    const on = ids.includes(id);
    if (on && ids.length === 1) return;
    const nx = on ? ids.filter((x) => x !== id) : [...ids, id];
    setScope(nx.length === d.items.length ? null : nx);
  };
  const apply = (keepTotal: boolean) =>
    update((x) => ({
      ...x,
      printedTotal: x.printedTotal != null && !keepTotal ? x.printedTotal + delta : x.printedTotal,
      charges: x.charges.map((y) => (y.id === c.id ? draft : y)),
    }));
  /**
   * "The total stays" is offered only when it closes a gap the bill already has: the lines are over the printed
   * total by exactly this change. Anywhere else it would open a gap, so the total simply moves with the charge
   * (Undo puts both back). The sample bill always adds up, so it never asks.
   */
  const keepable = (change: number) => !d.demo && d.printedTotal != null && change !== 0 && gapNow === change;
  const save = () => {
    if (typed == null) return setErr(c.mode === "percent" ? t("charge.badPercent") : t("charge.badAmount"));
    if (c.mode === "percent" && typed > 10000) return setErr(t("charge.badPercent"));
    if (keepable(delta)) {
      setChoice("keep");
      return setConfirm("save");
    }
    apply(false);
    onClose();
  };
  const remove = (keepTotal: boolean) => {
    update((x) => ({ ...x, printedTotal: x.printedTotal != null && !keepTotal ? x.printedTotal - now : x.printedTotal, charges: x.charges.filter((y) => y.id !== c.id) }));
    onRemoved(labelOf(c));
    onClose();
  };
  const scopeSum = scopeTotal({ scope: ids }, d.items);
  return (
    <Sheet title={`${labelOf(c)} · ${money(now)}`} onClose={onClose}>
      <label htmlFor="kp-cval" className="mt-3 block font-semibold">{c.mode === "percent" ? t("charge.percent") : t("charge.amount")}</label>
      <div className="relative mt-1">
        {c.mode === "amount" && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true">₹</span>}
        <input id="kp-cval" inputMode="decimal" value={val} onChange={(e) => { setVal(e.target.value); setErr(""); }} className={`field num ${c.mode === "amount" ? "pl-7" : "pr-8"}`} />
        {c.mode === "percent" && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true">%</span>}
      </div>
      {c.mode === "percent" && <p className="mt-1 text-sm text-[var(--muted)]">{t("charge.percentOf", { base: money(scopeSum), amount: money(next) })}</p>}
      {err && <p role="alert" className="mt-1 font-semibold text-[var(--error)]">{err}</p>}

      <fieldset className="mt-4">
        <legend className="font-semibold">{t("charge.appliesTo")}</legend>
        <ul className="mt-1">
          {ordered.map((it) => {
            const on = ids.includes(it.id);
            const last = on && ids.length === 1;
            return (
              <li key={it.id}>
                <label className={`flex min-h-11 items-center gap-3 py-1 ${last ? "" : "cursor-pointer"}`}>
                  <input type="checkbox" checked={on} disabled={last} onChange={() => toggle(it.id)} className="size-5 shrink-0 accent-[var(--primary)]" aria-describedby={last ? "kp-lastdish" : undefined} />
                  <span className="wrap-any min-w-0 flex-1">{it.qty > 1 ? `${it.qty} x ` : ""}{it.name}</span>
                  <Money p={it.amount} className="num shrink-0 text-[var(--muted)]" />
                </label>
              </li>
            );
          })}
        </ul>
        {ids.length === 1 && <p id="kp-lastdish" className="text-sm text-[var(--muted)]">{t("charge.lastDish")}</p>}
      </fieldset>

      <fieldset className="mt-4">
        <legend className="font-semibold">{t("charge.splitBy")}</legend>
        {(["proportional", "equal"] as const).map((k) => (
          <label key={k} className="flex min-h-11 cursor-pointer items-center gap-3">
            <input type="radio" name="kp-split" checked={split === k} onChange={() => setSplit(k)} className="size-5 shrink-0 accent-[var(--primary)]" />
            <span>{k === "proportional" ? t("charge.byWhat") : t("charge.byEqual")}</span>
          </label>
        ))}
      </fieldset>

      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" onClick={() => { if (!keepable(-now)) return remove(false); setChoice("keep"); setConfirm("remove"); }} className="btn btn-danger">{t("charge.remove")}</button>
        <button type="button" onClick={save} className="btn btn-primary flex-1">{t("save")}</button>
      </div>

      <AnimatePresence>
        {confirm === "save" && d.printedTotal != null && (
          <Sheet title={t("charge.changeQ", { name: labelOf(c), amount: money(next) })} onClose={() => setConfirm(null)} labelledBy="kp-cconf">
            <TotalChoice printed={d.printedTotal} next={d.printedTotal + delta} value={choice} onChange={setChoice} changedLabel={t("total.changedOnBill")} keptLabel={t("total.misread")} />
            <div className="mt-5 flex gap-2">
              <button type="button" data-autofocus onClick={() => setConfirm(null)} className="btn btn-secondary flex-1">{t("cancel")}</button>
              <button type="button" onClick={() => { apply(choice === "keep"); onClose(); }} className="btn btn-primary flex-1">{t("save")}</button>
            </div>
          </Sheet>
        )}
        {confirm === "remove" && (
          <Sheet title={t("charge.removeQ", { name: labelOf(c), amount: money(now) })} onClose={() => setConfirm(null)} labelledBy="kp-crem">
            {d.printedTotal != null ? (
              <TotalChoice printed={d.printedTotal} next={d.printedTotal - now} value={choice} onChange={setChoice} changedLabel={t("total.tookOff")} keptLabel={t("total.misreadRemove")} />
            ) : (
              <p className="mt-2">{t("charge.removeBody", { amount: money(now) })}</p>
            )}
            <div className="mt-5 flex gap-2">
              <button type="button" data-autofocus onClick={() => setConfirm(null)} className="btn btn-secondary flex-1">{t("cancel")}</button>
              <button type="button" onClick={() => remove(choice === "keep")} className="btn btn-primary flex-1">{t("charge.removeYes")}</button>
            </div>
          </Sheet>
        )}
      </AnimatePresence>
    </Sheet>
  );
}

/** "Add a charge": what it is, how much, and whether the bill's Grand Total already has it. Nothing is added before Add. */
function AddChargeSheet({ d, gapNow, onClose, update }: { d: Draft; gapNow: number; onClose: () => void; update: (fn: (d: Draft) => Draft) => void }) {
  const { t } = usePrefs();
  const [kind, setKind] = useState<ChargeKind>("tip");
  const [label, setLabel] = useState(t("kind.tip"));
  const [touched, setTouched] = useState(false);
  const [unit, setUnit] = useState<"amount" | "percent">("amount");
  const [val, setVal] = useState("");
  const [split, setSplit] = useState<Charge["split"]>("proportional");
  const [onTop, setOnTop] = useState<"top" | "printed" | null>(null);
  const [err, setErr] = useState("");
  const base = d.items.reduce((a, i) => a + i.amount, 0);
  const typed = toPaise(val);
  const charge: Charge = { id: "new", kind, label: label.trim().slice(0, 30), mode: unit, value: typed ?? 0, scope: null, split, included: false, removed: false };
  const amount = typed == null ? 0 : chargeAmount(charge, d.items);
  // a charge the scan missed is already inside the printed total; a tip or a discount usually is not
  const guess: "top" | "printed" = gapNow !== 0 && gapNow === amount ? "printed" : "top";
  const where = onTop ?? guess;
  const switchUnit = (u: "amount" | "percent") => {
    if (u === unit) return;
    // keep the same money when switching: ₹76.50 on ₹1,530 is 5%, and back
    if (typed != null && base > 0) {
      const v = u === "percent" ? Math.round((typed * 10000) / base) : Math.round((typed * base) / 10000);
      setVal((v / 100).toFixed(2).replace(/\.00$/, ""));
    }
    setUnit(u);
  };
  const add = () => {
    if (!label.trim()) return setErr(t("charge.needName"));
    if (typed == null || typed <= 0) return setErr(unit === "percent" ? t("charge.badPercent") : t("charge.badAmount"));
    if (unit === "percent" && typed > 10000) return setErr(t("charge.badPercent"));
    if (kind === "discount" && Math.abs(amount) > base) return setErr(t("charge.discountTooBig"));
    update((x) => ({
      ...x,
      printedTotal: x.printedTotal != null && where === "top" ? x.printedTotal + amount : x.printedTotal,
      charges: [...x.charges, { ...charge, id: uid() }],
    }));
    onClose();
  };
  return (
    <Sheet title={t("charges.add")} onClose={onClose}>
      <label htmlFor="kp-ckind" className="mt-3 block font-semibold">{t("charge.what")}</label>
      <select id="kp-ckind" value={kind} onChange={(e) => { const k = e.target.value as ChargeKind; setKind(k); if (!touched) setLabel(t(`kind.${k}` as "kind.other")); }} className="field field-select mt-1">
        {ADD_KINDS.map((k) => <option key={k} value={k}>{t(`kind.${k}` as "kind.other")}</option>)}
      </select>
      <label htmlFor="kp-clabel" className="mt-3 block font-semibold">{t("charge.name")}</label>
      <input id="kp-clabel" value={label} maxLength={30} onChange={(e) => { setLabel(e.target.value); setTouched(true); }} className="field mt-1" />
      <div className="mt-3 flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <label htmlFor="kp-cv" className="block font-semibold">{unit === "percent" ? t("charge.percent") : t("charge.amount")}</label>
          <input id="kp-cv" inputMode="decimal" value={val} onChange={(e) => { setVal(e.target.value); setErr(""); }} className="field num mt-1" placeholder={unit === "percent" ? "10" : "100.00"} />
        </div>
        <div role="radiogroup" aria-label={t("charge.unit")} className="flex shrink-0 overflow-hidden rounded-[10px] border-[1.5px] border-[var(--line-strong)]">
          {(["amount", "percent"] as const).map((u) => (
            <button key={u} type="button" role="radio" aria-checked={unit === u} onClick={() => switchUnit(u)} className={`tap w-12 font-bold ${unit === u ? "bg-[var(--chip-on)] text-[var(--chip-on-text)]" : ""}`}>{u === "amount" ? "₹" : "%"}</button>
          ))}
        </div>
      </div>
      {typed != null && typed > 0 && unit === "percent" && <p className="mt-1 text-sm text-[var(--muted)]">{t("charge.percentOf", { base: money(base), amount: money(amount) })}</p>}
      <fieldset className="mt-4">
        <legend className="font-semibold">{t("charge.splitBy")}</legend>
        {(["proportional", "equal"] as const).map((k) => (
          <label key={k} className="flex min-h-11 cursor-pointer items-center gap-3">
            <input type="radio" name="kp-asplit" checked={split === k} onChange={() => setSplit(k)} className="size-5 shrink-0 accent-[var(--primary)]" />
            <span>{k === "proportional" ? t("charge.byWhat") : t("charge.byEqual")}</span>
          </label>
        ))}
      </fieldset>
      {d.printedTotal != null && typed != null && typed > 0 && (
        <fieldset className="mt-4">
          <legend className="font-semibold">{t("charge.onBillQ")}</legend>
          <label className="mt-1 flex min-h-11 cursor-pointer items-start gap-3 py-1">
            <input type="radio" name="kp-where" checked={where === "top"} onChange={() => setOnTop("top")} className="mt-1 size-5 shrink-0 accent-[var(--primary)]" />
            <span>{t("charge.onTop", { total: money(d.printedTotal + amount) })}</span>
          </label>
          <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
            <input type="radio" name="kp-where" checked={where === "printed"} onChange={() => setOnTop("printed")} className="mt-1 size-5 shrink-0 accent-[var(--primary)]" />
            <span>{t("charge.printed", { total: money(d.printedTotal) })}</span>
          </label>
        </fieldset>
      )}
      {err && <p role="alert" className="mt-2 font-semibold text-[var(--error)]">{err}</p>}
      <div className="mt-5 flex gap-2">
        <button type="button" onClick={onClose} className="btn btn-secondary flex-1">{t("cancel")}</button>
        <button type="button" onClick={add} className="btn btn-primary flex-1">{t("charge.addYes")}</button>
      </div>
    </Sheet>
  );
}

/** The Grand Total printed on the bill, typed or corrected by hand. */
function TotalSheet({ d, computed, onClose, update }: { d: Draft; computed: number; onClose: () => void; update: (fn: (d: Draft) => Draft) => void }) {
  const { t } = usePrefs();
  const [val, setVal] = useState(d.printedTotal != null ? (d.printedTotal / 100).toFixed(2) : "");
  const [err, setErr] = useState(false);
  const save = () => {
    if (!val.trim()) {
      update((x) => ({ ...x, printedTotal: null }));
      return onClose();
    }
    const p = toPaise(val);
    if (p == null || p <= 0 || p > 100_000_000) return setErr(true);
    update((x) => ({ ...x, printedTotal: p }));
    onClose();
  };
  return (
    <Sheet title={t("total.title")} onClose={onClose}>
      <p className="mt-1 text-[15px] text-[var(--muted)]">{t("total.why", { sum: money(computed) })}</p>
      <label htmlFor="kp-gt2" className="mt-3 block font-semibold">{t("counter.total")}</label>
      <div className="relative mt-1">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true">₹</span>
        <input id="kp-gt2" inputMode="decimal" value={val} onChange={(e) => { setVal(e.target.value); setErr(false); }} onKeyDown={(e) => e.key === "Enter" && save()} placeholder={t("counter.totalPh")} aria-invalid={err} aria-describedby="kp-gt2-hint" className="field num pl-7" />
      </div>
      <p id="kp-gt2-hint" className={`mt-1 text-sm ${err ? "font-semibold text-[var(--error)]" : "text-[var(--muted)]"}`}>{err ? t("counter.totalBad") : t("counter.totalHint")}</p>
      <div className="mt-5 flex gap-2">
        <button type="button" onClick={onClose} className="btn btn-secondary flex-1">{t("cancel")}</button>
        <button type="button" onClick={save} className="btn btn-primary flex-1">{t("save")}</button>
      </div>
    </Sheet>
  );
}

function ChargesSkeleton() {
  return (
    <main className="mx-auto max-w-xl px-4 pt-16" aria-busy="true">
      <div className="ph h-9 w-64" />
      <div className="ph mt-4 h-48 w-full" />
      <div className="ph mt-4 h-12 w-full" />
    </main>
  );
}
