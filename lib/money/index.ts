// KhayaPiya money engine. Whole paise only, no floats in any calculation.
// Shared by the phone (instant feedback) and the API (source of truth).

export type Kind = "food" | "drink" | "other";
export type ChargeKind =
  | "cgst" | "sgst" | "utgst" | "igst" | "vat" | "service" | "packing"
  | "delivery" | "tip" | "discount" | "roundoff" | "other";

export interface Member { id: string; seat: number; name: string }
export interface Item { id: string; name: string; qty: number; amount: number; kind: Kind }
export interface Charge {
  id: string;
  kind: ChargeKind;
  label: string;
  mode: "amount" | "percent";
  value: number; // paise, or basis points in percent mode
  scope: string[] | null; // item ids, null = every item
  split: "proportional" | "equal";
  included: boolean;
  removed: boolean;
}
export interface Claim { itemId: string; memberId: string; weight: number }

export interface BillInput {
  members: Member[];
  items: Item[];
  charges: Charge[];
  claims: Claim[];
  printedTotal: number | null;
}

export interface Bonus { memberId: string; on: string; label: string }

export interface MemberBill {
  items: number;
  lines: { itemId: string; share: number; weight: number; of: number }[];
  charges: Record<string, number>;
  total: number;
}

export interface BillResult {
  perMember: Record<string, MemberBill>;
  chargeAmounts: Record<string, number>;
  itemsTotal: number;
  chargesTotal: number;
  computedTotal: number;
  unclaimed: string[];
  diff: number; // printed - computed (after auto round-off). 0 when no printed total.
  autoRoundoff: number;
  /** printed total = computed total = the sum of everyone's shares, every dish has someone, every charge lands on someone */
  balanced: boolean;
  discountErrors: string[];
  /** charges with an amount that nobody is charged for: they apply to no dish, or only to dishes worth nothing */
  chargeErrors: string[];
  /** the sum of everyone's totals; equals computedTotal whenever every dish and charge has someone */
  sharesTotal: number;
  bonuses: Bonus[];
}

const UNCLAIMED = "_";

/**
 * Largest-remainder split. A tie on the remainder goes to whoever has had the fewest spare paise so far (`given`,
 * the net spare paise each holder has already taken on this bill), then to the lower seat. Passing `given` through
 * every split of one bill is what keeps identical orders identical: the spare paisa of each tax goes round the
 * table instead of always landing on the first seats.
 */
export function allocate(total: number, weights: number[], seats: number[], given?: number[]): { shares: number[]; bonus: number[] } {
  const n = weights.length;
  const shares = new Array<number>(n).fill(0);
  const bonus = new Array<number>(n).fill(0);
  const W = weights.reduce((a, b) => a + b, 0);
  if (n === 0 || W <= 0 || total === 0) return { shares, bonus };
  const neg = total < 0;
  const T = BigInt(Math.abs(total));
  const BW = BigInt(W);
  const rem: { k: number; r: bigint }[] = [];
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const p = T * BigInt(weights[k]);
    shares[k] = Number(p / BW);
    sum += shares[k];
    rem.push({ k, r: p % BW });
  }
  let left = Math.abs(total) - sum;
  // a spare paisa of a discount is money off, so it goes first to whoever has taken the most spare paise
  const owed = (k: number) => (given ? (neg ? -given[k] : given[k]) : 0);
  rem.sort((a, b) => (a.r !== b.r ? (a.r > b.r ? -1 : 1) : owed(a.k) !== owed(b.k) ? owed(a.k) - owed(b.k) : seats[a.k] - seats[b.k]));
  for (let i = 0; i < rem.length && left > 0; i++) {
    if (weights[rem[i].k] === 0) continue;
    shares[rem[i].k] += 1;
    bonus[rem[i].k] = 1;
    left--;
  }
  if (neg) for (let k = 0; k < n; k++) shares[k] = -shares[k];
  return { shares, bonus };
}

function roundHalfEven(num: bigint, den: bigint): number {
  const q = num / den;
  const r = num % den;
  const twice = r * 2n;
  if (twice > den || (twice === den && q % 2n !== 0n)) return Number(q + 1n);
  return Number(q);
}

export function chargeIsNegative(kind: ChargeKind) {
  return kind === "discount";
}

/** The total of the items a charge applies to: its scope, or every item when it has none. */
export function scopeTotal(c: Pick<Charge, "scope">, items: Item[]) {
  return items.filter((it) => !c.scope || c.scope.includes(it.id)).reduce((a, it) => a + it.amount, 0);
}

/** What a charge adds to the bill (negative for a discount). `ignoreOff` gives what it would add if it were on. */
export function chargeAmount(c: Charge, items: Item[], ignoreOff = false): number {
  if (!ignoreOff && (c.included || c.removed)) return 0;
  let a: number;
  if (c.mode === "percent") a = roundHalfEven(BigInt(Math.abs(c.value)) * BigInt(scopeTotal(c, items)), 10000n);
  else a = Math.abs(c.value);
  if (chargeIsNegative(c.kind)) a = -a;
  else if (c.kind === "roundoff") a = c.value < 0 ? -a : a;
  return a;
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

export function computeBill(input: BillInput): BillResult {
  const members = [...input.members].sort((a, b) => a.seat - b.seat);
  const per: Record<string, MemberBill> = {};
  for (const m of members) per[m.id] = { items: 0, lines: [], charges: {}, total: 0 };
  const bonuses: Bonus[] = [];
  const seatOf = (id: string) => (id === UNCLAIMED ? 9999 : members.find((m) => m.id === id)?.seat ?? 9998);
  const validIds = new Set(members.map((m) => m.id));
  // net spare paise each person has taken so far, so the next tie goes to someone else
  const given: Record<string, number> = {};
  const givenOf = (ids: string[]) => ids.map((h) => given[h] ?? 0);
  const take = (h: string, b: number, neg: boolean) => {
    if (b) given[h] = (given[h] ?? 0) + (neg ? -1 : 1);
  };

  // 1. item shares; unclaimed items go to a pseudo-member so charges are not inflated for claimers
  const itemShare: Record<string, Record<string, number>> = {};
  /** each dish's claims before rounding: [holder, weight] and the weights' sum */
  const itemClaims: Record<string, { W: number; of: [string, number][] }> = {};
  const unclaimed: string[] = [];
  let itemsTotal = 0;
  for (const it of input.items) {
    itemsTotal += it.amount;
    const cl = input.claims.filter((c) => c.itemId === it.id && validIds.has(c.memberId) && c.weight > 0);
    cl.sort((a, b) => seatOf(a.memberId) - seatOf(b.memberId));
    itemShare[it.id] = {};
    if (cl.length === 0) {
      unclaimed.push(it.id);
      itemShare[it.id][UNCLAIMED] = it.amount;
      itemClaims[it.id] = { W: 1, of: [[UNCLAIMED, 1]] };
      continue;
    }
    const W = cl.reduce((a, c) => a + c.weight, 0);
    itemClaims[it.id] = { W, of: cl.map((c) => [c.memberId, c.weight]) };
    const { shares, bonus } = allocate(it.amount, cl.map((c) => c.weight), cl.map((c) => seatOf(c.memberId)), givenOf(cl.map((c) => c.memberId)));
    cl.forEach((c, k) => {
      take(c.memberId, bonus[k], it.amount < 0);
      itemShare[it.id][c.memberId] = shares[k];
      per[c.memberId].items += shares[k];
      per[c.memberId].lines.push({ itemId: it.id, share: shares[k], weight: c.weight, of: W });
      if (bonus[k] && cl.length > 1) bonuses.push({ memberId: c.memberId, on: it.id, label: it.name });
    });
  }

  // 2. charges
  const chargeAmounts: Record<string, number> = {};
  const discountErrors: string[] = [];
  const chargeErrors: string[] = [];
  let chargesTotal = 0;
  const holders = [...members.map((m) => m.id), UNCLAIMED];
  const splitCharge = (c: Charge, amount: number) => {
    const scope = c.scope ? new Set(c.scope) : null;
    const base: Record<string, number> = {};
    for (const h of holders) base[h] = 0;
    for (const it of input.items) {
      if (scope && !scope.has(it.id)) continue;
      for (const [h, s] of Object.entries(itemShare[it.id] || {})) base[h] = (base[h] || 0) + s;
    }
    // What each person had before any rounding, over one common denominator. Weighting a tax by the rounded dish
    // shares would hand the spare paisa of every tax to whoever got the spare paisa of the dishes; with the exact
    // amounts, three people sharing everything equally pay exactly the same. Very mixed splits fall back to the
    // rounded shares rather than risk numbers too large to hold exactly.
    let L = 1;
    for (const it of input.items) {
      if (scope && !scope.has(it.id)) continue;
      const W = itemClaims[it.id]?.W ?? 1;
      L = (L / gcd(L, W)) * W;
      if (L > 1e6) break;
    }
    let exact: Record<string, number> | null = null;
    if (L <= 1e6) {
      exact = {};
      for (const it of input.items) {
        if (scope && !scope.has(it.id)) continue;
        const ic = itemClaims[it.id];
        if (!ic) continue;
        for (const [h, w] of ic.of) exact[h] = (exact[h] || 0) + it.amount * w * (L / ic.W);
      }
      const sum = Object.values(exact).reduce((a, b) => a + Math.abs(b), 0);
      if (!Number.isSafeInteger(sum) || sum > 2 ** 50 || holders.some((h) => (exact![h] || 0) > 0 !== base[h] > 0)) exact = null;
    }
    const ids = holders.filter((h) => base[h] > 0);
    // nobody to charge: the charge applies to no dish, or only to dishes worth nothing
    if (!ids.length) {
      chargeErrors.push(c.id);
      return;
    }
    const weights = ids.map((h) => (c.split === "equal" ? (h === UNCLAIMED ? 0 : 1) : exact ? exact[h] : base[h]));
    if (c.split === "equal" && ids.includes(UNCLAIMED)) {
      // equal split among claimers only; the unclaimed part waits as a proportional slice
      const uncl = base[UNCLAIMED];
      const scopeTotal = Object.values(base).reduce((a, b) => a + b, 0);
      const reserved = scopeTotal > 0 ? Math.floor((amount * uncl) / scopeTotal) : 0;
      const real = ids.filter((h) => h !== UNCLAIMED);
      const { shares, bonus } = allocate(amount - reserved, real.map(() => 1), real.map(seatOf), givenOf(real));
      real.forEach((h, k) => give(c, h, shares[k], bonus[k], real.length, amount < 0));
      return;
    }
    const { shares, bonus } = allocate(amount, weights, ids.map(seatOf), givenOf(ids));
    ids.forEach((h, k) => give(c, h, shares[k], bonus[k], ids.length, amount < 0));
  };
  const give = (c: Charge, h: string, amt: number, b: number, n: number, neg: boolean) => {
    if (h === UNCLAIMED || !per[h]) return;
    take(h, b, neg);
    per[h].charges[c.id] = (per[h].charges[c.id] || 0) + amt;
    if (b && n > 1) bonuses.push({ memberId: h, on: c.id, label: c.label });
  };

  const scopeTotalOf = (c: Charge) => scopeTotal(c, input.items);
  const amountOf = (c: Charge): number => chargeAmount(c, input.items);

  for (const c of input.charges) {
    let a = amountOf(c);
    if (c.kind === "discount" && Math.abs(a) > scopeTotalOf(c)) {
      discountErrors.push(c.id);
      a = 0;
    }
    chargeAmounts[c.id] = a;
    chargesTotal += a;
    if (a !== 0) splitCharge(c, a);
  }

  // 3. auto round-off against the printed grand total
  let computed = itemsTotal + chargesTotal;
  let autoRoundoff = 0;
  const hasRoundoff = input.charges.some((c) => c.kind === "roundoff" && !c.removed);
  if (input.printedTotal != null && !hasRoundoff) {
    const d = input.printedTotal - computed;
    if (d !== 0 && Math.abs(d) <= 100) {
      autoRoundoff = d;
      const ro: Charge = { id: "auto-roundoff", kind: "roundoff", label: "Round off", mode: "amount", value: d, scope: null, split: "proportional", included: false, removed: false };
      chargeAmounts[ro.id] = d;
      chargesTotal += d;
      computed += d;
      splitCharge(ro, d);
    }
  }

  let sharesTotal = 0;
  for (const m of members) {
    const p = per[m.id];
    p.total = p.items + Object.values(p.charges).reduce((a, b) => a + b, 0);
    sharesTotal += p.total;
  }
  const diff = input.printedTotal == null ? 0 : input.printedTotal - computed;
  return {
    perMember: per,
    chargeAmounts,
    itemsTotal,
    chargesTotal,
    computedTotal: computed,
    unclaimed,
    diff,
    autoRoundoff,
    balanced: diff === 0 && unclaimed.length === 0 && chargeErrors.length === 0 && discountErrors.length === 0 && sharesTotal === computed,
    discountErrors,
    chargeErrors,
    sharesTotal,
    bonuses,
  };
}

/** Settle-up plan: equal-and-opposite pairs first, then largest debtor with largest creditor. At most n-1 transfers. */
export function settlePlan(balances: { id: string; net: number }[]): { from: string; to: string; amount: number }[] {
  const out: { from: string; to: string; amount: number }[] = [];
  const b = balances.filter((x) => x.net !== 0).map((x) => ({ ...x }));
  for (const d of b) {
    if (d.net >= 0) continue;
    const c = b.find((x) => x.net === -d.net && x.net > 0);
    if (c) {
      out.push({ from: d.id, to: c.id, amount: c.net });
      c.net = 0;
      d.net = 0;
    }
  }
  for (;;) {
    const debt = b.filter((x) => x.net < 0).sort((x, y) => x.net - y.net)[0];
    const cred = b.filter((x) => x.net > 0).sort((x, y) => y.net - x.net)[0];
    if (!debt || !cred) break;
    const amt = Math.min(-debt.net, cred.net);
    out.push({ from: debt.id, to: cred.id, amount: amt });
    debt.net += amt;
    cred.net -= amt;
  }
  return out;
}

const fmt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function rupees(paise: number): string {
  return fmt.format(paise / 100);
}
export function amountParam(paise: number): string {
  const s = Math.abs(paise);
  return `${Math.floor(s / 100)}.${String(s % 100).padStart(2, "0")}`;
}
/** A typed amount in paise. Takes "1,683", "₹1683.5", "Rs 90" and "90/-"; anything else is null. */
export function toPaise(s: string): number | null {
  const m = s.replace(/[,\s]/g, "").replace(/^(?:₹|rs\.?|inr)/i, "").replace(/\/-$/, "").match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || "0").padEnd(2, "0"));
}
