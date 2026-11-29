// What stands between a bill and "shares match the bill", named by cause, so every screen can say the real reason
// and offer the one tap that fixes it. The Taxes page, POST /api/rooms and the room's finalise all use this.
import { chargeAmount, computeBill, type BillInput, type BillResult, type Charge, type Claim, type Item } from "./index";

export type Problem =
  /** dishes nobody has been given yet */
  | { kind: "unclaimed"; itemIds: string[] }
  /** a charge with an amount that lands on nobody: it applies to no dish, or only to dishes worth nothing */
  | { kind: "uncharged"; chargeId: string; amount: number }
  /** a discount bigger than the dishes it applies to */
  | { kind: "discount"; chargeId: string }
  /** charges switched off (from an older bill or room) that the printed total still counts */
  | { kind: "off"; chargeIds: string[]; amount: number }
  /** the lines add up to something other than the printed Grand Total */
  | { kind: "gap"; diff: number; computed: number; printed: number };

export function problemsOf(input: Pick<BillInput, "charges" | "items" | "printedTotal">, bill: BillResult): Problem[] {
  const out: Problem[] = [];
  if (bill.unclaimed.length) out.push({ kind: "unclaimed", itemIds: bill.unclaimed });
  for (const id of bill.chargeErrors) out.push({ kind: "uncharged", chargeId: id, amount: bill.chargeAmounts[id] ?? 0 });
  for (const id of bill.discountErrors) out.push({ kind: "discount", chargeId: id });
  if (bill.diff !== 0 && input.printedTotal != null) {
    const off = input.charges.filter((c) => c.included || c.removed);
    const amount = off.reduce((a, c) => a + chargeAmount(c, input.items, true), 0);
    if (off.length && amount !== 0) out.push({ kind: "off", chargeIds: off.map((c) => c.id), amount });
    if (!off.length || amount !== bill.diff) out.push({ kind: "gap", diff: bill.diff, computed: bill.computedTotal, printed: input.printedTotal });
  }
  return out;
}

export type CheckReason = "unclaimed_items" | "charge_on_nobody" | "discount_too_big" | "not_balanced";

/** The one rule: every dish has someone, every charge lands on someone, and shares = computed total = printed total. */
export function checkBill(input: BillInput): { ok: boolean; reason: CheckReason | null; bill: BillResult } {
  const bill = computeBill(input);
  if (bill.balanced) return { ok: true, reason: null, bill };
  const reason: CheckReason = bill.unclaimed.length ? "unclaimed_items" : bill.chargeErrors.length ? "charge_on_nobody" : bill.discountErrors.length ? "discount_too_big" : "not_balanced";
  return { ok: false, reason, bill };
}

interface Lines {
  items: Item[];
  charges: Charge[];
  claims: Claim[];
}

/**
 * "3 x Irani Chai" into three single lines. Every new line joins each charge that held the original, so a cup
 * carries the same GST and service as its twins. One person had the whole line: every cup stays theirs. Several
 * people: each cup waits to be given to whoever had it. Used by the draft on the phone and by the live room.
 */
export function splitUnits<T extends Lines>(s: T, itemId: string, newIds: string[]): T | null {
  const idx = s.items.findIndex((i) => i.id === itemId);
  const it = s.items[idx];
  if (!it || it.qty < 2 || newIds.length !== it.qty - 1) return null;
  const unit = Math.floor(it.amount / it.qty);
  const extra = it.amount - unit * it.qty;
  const units: Item[] = [{ ...it, qty: 1, amount: unit + extra }, ...newIds.map((id) => ({ id, name: it.name, qty: 1, amount: unit, kind: it.kind }))];
  const items = [...s.items];
  items.splice(idx, 1, ...units);
  const charges = s.charges.map((c) => (c.scope && c.scope.includes(it.id) ? { ...c, scope: [...c.scope, ...newIds] } : c));
  const had = s.claims.filter((c) => c.itemId === it.id);
  const rest = s.claims.filter((c) => c.itemId !== it.id);
  const claims = had.length === 1 ? [...rest, ...[it.id, ...newIds].map((id) => ({ itemId: id, memberId: had[0].memberId, weight: 1 }))] : rest;
  return { ...s, items, charges, claims };
}

/** Take a line off the bill, with its claims, and out of every charge that applied to it. `emptied` names the charges left with no dish. */
export function deleteLine<T extends Lines>(s: T, itemId: string): { next: T; emptied: string[] } {
  const emptied: string[] = [];
  const charges = s.charges.map((c) => {
    if (!c.scope || !c.scope.includes(itemId)) return c;
    const scope = c.scope.filter((x) => x !== itemId);
    if (!scope.length) emptied.push(c.id);
    return { ...c, scope };
  });
  return { next: { ...s, items: s.items.filter((i) => i.id !== itemId), claims: s.claims.filter((c) => c.itemId !== itemId), charges }, emptied };
}
