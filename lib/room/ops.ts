// Room state and repeat-safe operations. Pure, shared by phone and server, so both produce the same snapshot.
import { computeBill, type BillResult, type Charge, type ChargeKind, type Claim, type Item, type Member } from "../money";
import { checkBill, deleteLine, splitUnits } from "../money/check";

export type PayState = "unpaid" | "sent" | "received" | "cash";
export type RoomStatus = "open" | "locked" | "final" | "closed";

export interface RoomMember extends Member {
  joined: boolean;
  /** set when the room was opened from a Khata group: this seat's person in that group */
  personId?: string | null;
}
export interface Payment {
  state: PayState;
  /** what the host has confirmed so far (kept in step with `paid` for the payments table) */
  amount: number | null;
  sentAt: string | null;
  confirmedAt: string | null;
  /** set when the host tapped "Not received", so the guest is told; cleared when they send again */
  rejectedAt?: string | null;
  /** money the host has confirmed from this seat, in paise. Older rooms leave it out: see paidOf */
  paid?: number;
  /** what the guest said they sent with their last "Yes, I sent it" */
  sentAmount?: number | null;
  /** `paid` before the last confirm, so Undo can put it back */
  prevPaid?: number;
}

/** Money the host has confirmed from a seat. Rooms opened before `paid` existed count a settled seat's amount. */
export function paidOf(p: Payment | undefined): number {
  if (!p) return 0;
  if (typeof p.paid === "number") return p.paid;
  return p.state === "received" || p.state === "cash" ? p.amount ?? 0 : 0;
}

/** What a seat still owes: its share now, less what the host has confirmed. Negative when the host owes some back. */
export function owedOf(s: Pick<RoomState, "payments">, bill: BillResult, memberId: string): number {
  return (bill.perMember[memberId]?.total ?? 0) - paidOf(s.payments[memberId]);
}

export interface RoomState {
  status: RoomStatus;
  restaurant: string;
  payeeName: string;
  printedTotal: number | null;
  hostMemberId: string;
  isDemo: boolean;
  members: RoomMember[];
  items: Item[];
  charges: Charge[];
  claims: Claim[];
  payments: Record<string, Payment>;
}

export interface Snapshot extends RoomState {
  code: string;
  groupName?: string | null;
  version: number;
  vpa?: string;
  vpaMasked: string;
  bill: BillResult;
}

export type Op = { opId: string; type: string; [k: string]: unknown };
export interface Actor { isHost: boolean; memberId: string | null }
/** Who a snapshot was made for: the poll's version check carries it, so a 304 can never keep the wrong identity. */
export const actorTag = (a: Actor) => `${a.isHost ? "h" : "g"}.${a.memberId ?? "anon"}`;

export function billOf(s: Pick<RoomState, "members" | "items" | "charges" | "claims" | "printedTotal">): BillResult {
  return computeBill({ members: s.members, items: s.items, charges: s.charges, claims: s.claims, printedTotal: s.printedTotal });
}

export function maskVpa(v: string | null | undefined) {
  if (!v) return "";
  const [u, h] = v.split("@");
  return `${u.slice(0, 2)}****@${h ?? ""}`;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** Typed words cut to n characters, never leaving half an emoji or a control character: Postgres refuses them in a bill's JSON. */
const clip = (v: unknown, n: number) => str(v).replace(/[\p{Cs}\p{Cc}]/gu, "").trim().slice(0, n).replace(/[\uD800-\uDBFF]$/, "").trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CHARGE_KINDS: ChargeKind[] = ["cgst", "sgst", "utgst", "igst", "vat", "service", "packing", "delivery", "tip", "discount", "roundoff", "other"];
const int = (v: unknown, lo: number, hi: number) => {
  const n = typeof v === "number" ? Math.trunc(v) : NaN;
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
};

type R = { ok: true; state: RoomState } | { ok: false; reason: string };

function clone(s: RoomState): RoomState {
  return JSON.parse(JSON.stringify(s)) as RoomState;
}

export function applyOp(prev: RoomState, op: Op, actor: Actor, now = new Date().toISOString()): R {
  const s = clone(prev);
  const host = actor.isHost;
  const guestBlocked = !host && (s.status === "locked" || s.status === "final" || s.status === "closed");
  // a closed bill has had its names and UPI ID erased: it takes no more changes, not even a reopen
  if (s.status === "closed") return { ok: false, reason: "closed" };
  const own = (memberId: string) => host || (actor.memberId != null && actor.memberId === memberId);
  const itemById = (id: string) => s.items.find((i) => i.id === id);
  const memberById = (id: string) => s.members.find((m) => m.id === id);
  // a final bill's dishes, charges and total change only after Reopen, so the group's copy of it never goes stale
  const hostOnly = () => (host ? null : "host_only");
  const hostEdit = () => (!host ? "host_only" : s.status === "final" ? "locked" : null);

  switch (op.type) {
    case "claim":
    case "set_weight": {
      const itemId = str(op.itemId);
      const memberId = str(op.memberId);
      if (!itemById(itemId) || !memberById(memberId)) return { ok: false, reason: "not_found" };
      if (!own(memberId)) return { ok: false, reason: "not_your_seat" };
      if (guestBlocked || s.status === "final") return { ok: false, reason: "locked" };
      if (!host && s.payments[memberId] && s.payments[memberId].state !== "unpaid") return { ok: false, reason: "already_paid" };
      const weight = op.weight == null ? 1 : int(op.weight, 1, 12);
      if (weight == null) return { ok: false, reason: "bad_weight" };
      const ex = s.claims.find((c) => c.itemId === itemId && c.memberId === memberId);
      if (ex) ex.weight = op.type === "claim" && op.weight == null ? ex.weight : weight;
      else if (op.type === "claim") s.claims.push({ itemId, memberId, weight });
      else return { ok: false, reason: "not_claimed" };
      return { ok: true, state: s };
    }
    case "unclaim": {
      const itemId = str(op.itemId);
      const memberId = str(op.memberId);
      if (!own(memberId)) return { ok: false, reason: "not_your_seat" };
      if (guestBlocked || s.status === "final") return { ok: false, reason: "locked" };
      // a guest who has sent or been paid up cannot change what they had; the host still can, and the room shows any difference
      if (!host && s.payments[memberId] && s.payments[memberId].state !== "unpaid") return { ok: false, reason: "already_paid" };
      s.claims = s.claims.filter((c) => !(c.itemId === itemId && c.memberId === memberId));
      return { ok: true, state: s };
    }
    case "split_units": {
      const e = hostEdit();
      if (e) return { ok: false, reason: e };
      const it = itemById(str(op.itemId));
      if (!it || it.qty < 2) return { ok: false, reason: "not_splittable" };
      if (s.items.length + it.qty - 1 > 80) return { ok: false, reason: "too_many_items" };
      const ids = Array.isArray(op.newIds) ? (op.newIds as unknown[]).map(str) : [];
      // fresh ids only: two lines with one id would be one line twice
      if (ids.length !== it.qty - 1 || ids.some((x) => !UUID.test(x) || !!itemById(x)) || new Set(ids).size !== ids.length) return { ok: false, reason: "bad_ids" };
      const next = splitUnits(s, it.id, ids);
      if (!next) return { ok: false, reason: "not_splittable" };
      return { ok: true, state: next };
    }
    case "add_item":
    case "edit_item": {
      const e = hostEdit();
      if (e) return { ok: false, reason: e };
      const id = str(op.id);
      const name = clip(op.name, 60);
      const qty = int(op.qty ?? 1, 1, 99);
      const amount = int(op.amount, 0, 100_000_000);
      const kind = op.kind === "drink" || op.kind === "other" ? op.kind : "food";
      if (!name || qty == null || amount == null) return { ok: false, reason: "bad_item" };
      const ex = itemById(id);
      if (op.type === "add_item") {
        if (ex) return { ok: true, state: s };
        if (s.items.length >= 80) return { ok: false, reason: "too_many_items" };
        if (!UUID.test(id)) return { ok: false, reason: "bad_id" };
        s.items.push({ id, name, qty, amount, kind });
      } else {
        if (!ex) return { ok: false, reason: "not_found" };
        Object.assign(ex, { name, qty, amount, kind });
      }
      return { ok: true, state: s };
    }
    case "delete_item": {
      const e = hostEdit();
      if (e) return { ok: false, reason: e };
      // a charge limited to that line forgets it; one left with no dish shows on the host's page with a fix
      return { ok: true, state: deleteLine(s, str(op.itemId)).next };
    }
    case "set_charge": {
      const e = hostEdit();
      if (e) return { ok: false, reason: e };
      // every field is checked here, so a malformed charge is a plain rejection and never reaches the database
      const raw = op.charge;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "bad_charge" };
      const c = raw as Record<string, unknown>;
      const id = str(c.id);
      const kind = c.kind as ChargeKind;
      const mode = c.mode === "percent" || c.mode === "amount" ? c.mode : null;
      if (!UUID.test(id) || !CHARGE_KINDS.includes(kind) || !mode) return { ok: false, reason: "bad_charge" };
      let scope: string[] | null = null;
      if (c.scope != null) {
        // a charge on no dish would be charged to nobody: put it on the whole bill (null) or remove it instead
        if (!Array.isArray(c.scope) || c.scope.length === 0 || c.scope.length > 80 || c.scope.some((x) => typeof x !== "string")) return { ok: false, reason: "bad_charge" };
        scope = [...new Set(c.scope as string[])];
        if (scope.some((x) => !itemById(x))) return { ok: false, reason: "scope_not_in_room" };
      }
      // percent is in basis points: 0 to 100.00 %
      const value = mode === "percent" ? int(c.value, 0, 10_000) : int(c.value, -100_000_000, 100_000_000);
      if (value == null) return { ok: false, reason: "bad_charge" };
      const ex = s.charges.findIndex((x) => x.id === id);
      const clean: Charge = {
        id,
        kind,
        label: clip(c.label, 30),
        mode,
        value,
        scope,
        split: c.split === "equal" ? "equal" : "proportional",
        included: c.included === true,
        removed: c.removed === true,
      };
      if (ex >= 0) s.charges[ex] = clean;
      else if (s.charges.length < 12) s.charges.push(clean);
      else return { ok: false, reason: "too_many_charges" };
      return { ok: true, state: s };
    }
    case "set_total": {
      // the Grand Total printed on the bill, corrected by the host (null: the bill has none)
      const e = hostEdit();
      if (e) return { ok: false, reason: e };
      if (op.total === null) s.printedTotal = null;
      else {
        const v = int(op.total, 1, 100_000_000);
        if (v == null) return { ok: false, reason: "bad_total" };
        s.printedTotal = v;
      }
      return { ok: true, state: s };
    }
    case "remove_charge": {
      const e = hostEdit();
      if (e) return { ok: false, reason: e };
      s.charges = s.charges.filter((c) => c.id !== str(op.chargeId));
      return { ok: true, state: s };
    }
    case "add_seat": {
      const e = hostOnly();
      if (e) return { ok: false, reason: e };
      if (s.members.length >= 20) return { ok: false, reason: "too_many_seats" };
      const id = str(op.id);
      if (memberById(id)) return { ok: true, state: s };
      const name = clip(op.name, 24);
      if (!name || !UUID.test(id)) return { ok: false, reason: "bad_seat" };
      const seat = Math.max(0, ...s.members.map((m) => m.seat)) + 1;
      s.members.push({ id, seat, name, joined: false });
      s.payments[id] = { state: "unpaid", amount: null, sentAt: null, confirmedAt: null };
      return { ok: true, state: s };
    }
    case "rename_seat": {
      const m = memberById(str(op.memberId));
      if (!m) return { ok: false, reason: "not_found" };
      if (!own(m.id)) return { ok: false, reason: "not_your_seat" };
      const name = clip(op.name, 24);
      if (!name) return { ok: false, reason: "bad_name" };
      m.name = name;
      return { ok: true, state: s };
    }
    case "reset_seat_device": {
      const e = hostOnly();
      if (e) return { ok: false, reason: e };
      const m = memberById(str(op.memberId));
      if (!m) return { ok: false, reason: "not_found" };
      m.joined = false;
      return { ok: true, state: s };
    }
    case "mark_sent":
    case "unmark_sent": {
      const memberId = str(op.memberId);
      const m = memberById(memberId);
      if (!m) return { ok: false, reason: "not_found" };
      if (!(actor.memberId === memberId || host)) return { ok: false, reason: "not_your_seat" };
      const p: Payment = s.payments[memberId] ?? { state: "unpaid", amount: null, sentAt: null, confirmedAt: null };
      const owed = owedOf(s, billOf(s), memberId);
      if (op.type === "mark_sent") {
        // a seat that has paid up can send again only when its share went up after a change
        if (owed <= 0) return { ok: false, reason: "already_settled" };
        if (p.state === "sent") return { ok: true, state: s };
        s.payments[memberId] = { ...p, paid: paidOf(p), state: "sent", sentAmount: owed, sentAt: now, rejectedAt: null };
      } else {
        if (p.state !== "sent") return { ok: false, reason: "not_sent" };
        s.payments[memberId] = { ...p, paid: paidOf(p), state: paidOf(p) > 0 ? "received" : "unpaid", sentAt: null, sentAmount: null };
      }
      return { ok: true, state: s };
    }
    case "confirm_received":
    case "reject_received":
    case "mark_cash": {
      const e = hostOnly();
      if (e) return { ok: false, reason: e };
      const memberId = str(op.memberId);
      if (!memberById(memberId)) return { ok: false, reason: "not_found" };
      const p: Payment = s.payments[memberId] ?? { state: "unpaid", amount: null, sentAt: null, confirmedAt: null };
      const before = paidOf(p);
      const owed = owedOf(s, billOf(s), memberId);
      if (op.type === "reject_received") {
        if (p.state !== "sent") return { ok: false, reason: "not_sent" };
        s.payments[memberId] = { ...p, paid: before, state: before > 0 ? "received" : "unpaid", sentAt: null, sentAmount: null, rejectedAt: now };
      } else if (op.type === "confirm_received") {
        if (p.state !== "sent") return { ok: false, reason: "not_sent" };
        // the guest sent what they owed when they tapped "sent"; a change since then shows as owing more, or less
        const paid = before + Math.max(0, p.sentAmount ?? owed);
        s.payments[memberId] = { ...p, prevPaid: before, paid, amount: paid, state: "received", sentAmount: null, confirmedAt: now, rejectedAt: null };
      } else {
        if (owed <= 0) return { ok: false, reason: "already_settled" };
        const paid = before + owed;
        s.payments[memberId] = { ...p, prevPaid: before, paid, amount: paid, state: "cash", sentAmount: null, confirmedAt: now, rejectedAt: null };
      }
      return { ok: true, state: s };
    }
    case "undo_confirm": {
      // the host takes back a Received or Cash tapped by mistake: back to "sent" if the guest had sent, else unpaid
      const e = hostOnly();
      if (e) return { ok: false, reason: e };
      const memberId = str(op.memberId);
      const p = s.payments[memberId];
      if (!p || (p.state !== "received" && p.state !== "cash")) return { ok: false, reason: "not_settled" };
      const back = p.prevPaid ?? 0;
      const amount = p.sentAt ? paidOf(p) - back : null;
      s.payments[memberId] = p.sentAt
        ? { ...p, paid: back, amount: back || null, state: "sent", sentAmount: amount, confirmedAt: null }
        : { ...p, paid: back, amount: back || null, state: back > 0 ? "received" : "unpaid", confirmedAt: null };
      return { ok: true, state: s };
    }
    case "lock":
    case "unlock":
    case "finalize":
    case "reopen":
    case "close":
    case "transfer_host": {
      const e = hostOnly();
      if (e) return { ok: false, reason: e };
      // a final bill opens again only through Reopen, which also takes its entry out of the group
      if ((op.type === "lock" || op.type === "unlock") && s.status === "final") return { ok: false, reason: "locked" };
      if (op.type === "lock") s.status = "locked";
      if (op.type === "unlock" || op.type === "reopen") s.status = "open";
      if (op.type === "finalize") {
        // the same rule the room was opened by: every dish and charge on someone, shares = bill
        const c = checkBill(s);
        if (!c.ok) return { ok: false, reason: c.reason ?? "not_balanced" };
        s.status = "final";
      }
      if (op.type === "close") {
        s.status = "closed";
        s.payeeName = "";
        s.members.forEach((m, i) => (m.name = `Seat ${i + 1}`));
      }
      if (op.type === "transfer_host") {
        const m = memberById(str(op.memberId));
        if (!m || !m.joined) return { ok: false, reason: "member_not_joined" };
        s.hostMemberId = m.id;
      }
      return { ok: true, state: s };
    }
  }
  return { ok: false, reason: "unknown_op" };
}

export function isSettled(s: RoomState) {
  const bill = billOf(s);
  return s.members.every((m) => m.id === s.hostMemberId || (["received", "cash"].includes(s.payments[m.id]?.state ?? "unpaid") && owedOf(s, bill, m.id) <= 0));
}
