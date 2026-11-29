// Indian bill text parser and Quick Type grammar. Pure, runs in the browser.
import type { ChargeKind, Kind } from "./money";

export interface ParsedLine {
  type: "item" | "charge" | "subtotal" | "total" | "ignore";
  name: string;
  qty: number;
  rate: number | null;
  amount: number; // paise
  kind?: Kind;
  chargeKind?: ChargeKind;
  percentBp?: number;
  conf?: number;
  /** index of the source line among the bill's non-empty lines, so a scan can find that line's photo crop */
  src?: number;
  raw: string;
}

const DEV = "०१२३४५६७८९";
export function normaliseDigits(s: string) {
  return s.replace(/[०-९]/g, (d) => String(DEV.indexOf(d)));
}

const DRINK = /\b(beer|whisky|whiskey|vodka|rum|wine|gin|pint|peg|\d+\s?ml|liit|bucket|kingfisher|bira|breezer)\b/i;
export function classify(name: string): Kind {
  return DRINK.test(name) ? "drink" : "food";
}

const CHARGE_RX: [RegExp, ChargeKind][] = [
  [/\bcgst\b/i, "cgst"],
  [/\bsgst\b/i, "sgst"],
  [/\butgst\b/i, "utgst"],
  [/\bigst\b/i, "igst"],
  [/\bvat\b/i, "vat"],
  [/service\s*charge|\bs\.?c\.?\b/i, "service"],
  [/\bdisc(ount)?\b/i, "discount"],
  [/\bpack(ing|aging)\b|\bcontainer\b/i, "packing"],
  [/\bdelivery\b/i, "delivery"],
  [/\btip\b/i, "tip"],
  [/round\s*off|\br\/o\b|roundoff/i, "roundoff"],
  [/\bgst\b/i, "cgst"],
];
// whole words only: "table" must not hide "Vegetable Biryani", nor "date" a "Dates shake"
const IGNORE = /\b(?:gstin|fssai|table(?:\s*no)?|waiter|steward|date|time|thank(?:s| you)?|visit again|bill\s*no|invoice|cashier|ph|phone|mob(?:ile)?|address|kot|covers|pax)\b/i;
const GRAND = /grand\s*total|net\s*(?:amount|payable)|total\s*(?:payable|amount|due)|amount\s*payable|bill\s*total/i;
const SUBTOTAL = /sub\s*-?\s*total/i;
/** The kind of charge a line names (CGST, VAT, service, discount...), or null for a dish. */
export function chargeKind(head: string): ChargeKind | null {
  return CHARGE_RX.find(([rx]) => rx.test(head))?.[1] ?? null;
}
const AMOUNT = /(?:₹|Rs\.?|INR)?\s*(-?\d{1,3}(?:,\d{2,3})+|-?\d+)(?:\.(\d{1,2}))?\s*$/i;

function fixNumberish(s: string) {
  // common OCR mix-ups, only inside number-looking tokens
  return s.replace(/\b[\dOolISB.,]{2,}\b/g, (tok) => (/\d/.test(tok) ? tok.replace(/[Oo]/g, "0").replace(/[lI]/g, "1").replace(/S/g, "5").replace(/B/g, "8") : tok));
}

function paise(intPart: string, dec?: string) {
  const neg = intPart.startsWith("-");
  const v = Number(intPart.replace(/[-,]/g, "")) * 100 + Number((dec || "0").padEnd(2, "0"));
  return neg ? -v : v;
}

export function parseBill(text: string): { lines: ParsedLine[]; subtotal: number | null; total: number | null; restaurant: string } {
  const raw = normaliseDigits(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const lines: ParsedLine[] = [];
  let subtotal: number | null = null;
  let total: number | null = null;
  let restaurant = "";
  let pendingName = "";
  let seenCharge = false;
  for (let i = 0; i < raw.length; i++) {
    const l = fixNumberish(raw[i]);
    const m = l.match(AMOUNT);
    if (!m) {
      if (!restaurant && i < 3 && /[a-z]/i.test(l) && !IGNORE.test(l)) restaurant = l.slice(0, 60);
      else if (!IGNORE.test(l) && /[a-z]/i.test(l) && i + 1 < raw.length && /^\d+\s/.test(raw[i + 1])) pendingName = l;
      continue;
    }
    const amount = paise(m[1], m[2]);
    let head = l.slice(0, m.index).trim().replace(/[.:=\-–]+$/, "").trim();
    if (GRAND.test(head)) {
      total = amount;
      lines.push({ type: "total", name: head, qty: 1, rate: null, amount, src: i, raw: l });
      continue;
    }
    if (SUBTOTAL.test(head) || (/^total\b/i.test(head) && !seenCharge)) {
      subtotal = amount;
      lines.push({ type: "subtotal", name: head, qty: 1, rate: null, amount, raw: l });
      continue;
    }
    if (/^total\b/i.test(head)) {
      if (total == null) total = amount;
      lines.push({ type: "total", name: head, qty: 1, rate: null, amount, raw: l });
      continue;
    }
    const ck = chargeKind(head);
    if (ck) {
      seenCharge = true;
      const pm = head.match(/@?\s*(\d+(?:\.\d+)?)\s*%/);
      lines.push({
        type: "charge",
        name: head.replace(/\s+/g, " ").slice(0, 30),
        qty: 1,
        rate: null,
        amount: ck === "discount" ? -Math.abs(amount) : amount,
        chargeKind: ck,
        percentBp: pm ? Math.round(Number(pm[1]) * 100) : undefined,
        src: i,
        raw: l,
      });
      continue;
    }
    if (IGNORE.test(head) || !/[a-zऀ-ॿ]/i.test(head)) continue;
    if (pendingName) {
      head = `${pendingName} ${head}`;
      pendingName = "";
    }
    let name = head;
    let qty = 1;
    let rate: number | null = null;
    let mm = head.match(/^(.*?)\s+(\d{1,2})\s*[xX×*]\s*(\d+(?:\.\d{1,2})?)\s*=?$/);
    if (mm) {
      name = mm[1];
      qty = Number(mm[2]);
      rate = Math.round(Number(mm[3]) * 100);
    } else if ((mm = head.match(/^(.*?)\s+(\d{1,2})\s+(\d+(?:\.\d{1,2})?)$/))) {
      name = mm[1];
      qty = Number(mm[2]);
      rate = Math.round(Number(mm[3]) * 100);
    } else if ((mm = head.match(/^(\d{1,2})\s+(?:[xX]\s+)?(.+)$/))) {
      qty = Number(mm[1]);
      name = mm[2];
    } else if ((mm = head.match(/^(.*?)\s+(\d{1,2})$/))) {
      name = mm[1];
      qty = Number(mm[2]);
    }
    name = name.replace(/^\d+[.)]\s*/, "").replace(/\s{2,}/g, " ").trim().slice(0, 60);
    if (!name) continue;
    // a printed "qty x rate" must multiply to the amount. One stray or dropped digit in the amount is a far
    // likelier misread than a wrong rate, so the product wins; either way the line is flagged for a look.
    let amt = amount;
    let conf: number | undefined;
    if (rate != null && qty * rate !== amount) {
      const want = qty * rate;
      conf = 45;
      if (digitDistance(String(want), String(Math.abs(amount))) <= 1) amt = want;
    }
    lines.push({ type: "item", name, qty: Math.max(1, Math.min(99, qty)), rate, amount: amt, kind: classify(name), conf, src: i, raw: l });
  }
  return { lines, subtotal, total, restaurant };
}

/** Edit distance between two digit strings (insert, delete, change one digit). */
function digitDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

type QuickLine = { name: string; qty: number; amount: number; kind: Kind };
/** A typed tax, charge or discount. `amount` is signed as it affects the bill; null when only a percent was typed. */
export type QuickCharge = { kind: ChargeKind; label: string; amount: number | null; percentBp?: number };

const NUM = String.raw`(\d+(?:\.\d{1,2})?)`;
const RS = String.raw`(?:₹|rs\.?|inr)?\s*`;
/** "Garlic Naan 4 x 60": a name, then how many at what rate. */
const NAME_QTY_RATE = new RegExp(String.raw`^(.+?)\s+(\d{1,2})\s*[xX×*]\s*${RS}${NUM}$`, "i");
/** "Bun Maska 2 60.00 120.00", copied from a printed bill: name, how many, rate, line total. */
const NAME_QTY_RATE_AMOUNT = new RegExp(String.raw`^(.+?)\s+(\d{1,2})\s+${RS}${NUM}\s+${RS}${NUM}$`, "i");
/** "Paneer Tikka 1 280": name, how many, line total ("each" at the end makes the number the rate). */
const NAME_QTY_AMOUNT = new RegExp(String.raw`^(.*\p{L}.*?)\s+(\d{1,2})\s+${RS}${NUM}\s*(each|ek|har)?$`, "iu");
/** "3 x Chai 15", "2 naan 80", "Paneer tikka 320", "3 chai 15 each". With an "x" or "each" the number is the rate. */
const QTY_NAME_AMOUNT = new RegExp(String.raw`^(?:(\d{1,2})\s*([xX×*])?\s+)?(.+?)\s*[-:=]?\s+${RS}${NUM}\s*(each|ek|har)?$`, "i");
/** "Rs 250 paneer", "₹90 lassi": the amount first. */
const AMOUNT_NAME = new RegExp(String.raw`^(?:₹|rs\.?|inr)\s*${NUM}\s+(.+)$`, "i");
/** The amount at the end of a tax or total line, which may be negative ("Discount -100", "Round off -0.40"). */
const TAIL = /(?:₹|rs\.?|inr)?\s*([-−])?\s*(\d+(?:\.\d{1,2})?)\s*$/i;

/** A long name is cut at a word, never in the middle of one. */
export function clipName(s: string, max = 60) {
  const t = s.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,.-]+$/, "")}…`;
}

function quickLine(s: string): QuickLine | null {
  const done = (rawName: string, qty: number, amount: number): QuickLine | null => {
    const name = clipName(rawName.replace(/[-:=]+$/, ""));
    if (!name || !/\p{L}/u.test(name) || !Number.isFinite(amount) || amount <= 0) return null;
    return { name, qty: Math.max(1, Math.min(99, qty)), amount, kind: classify(name) };
  };
  const p = (n: string) => Math.round(Number(n) * 100);
  let m = s.match(NAME_QTY_RATE);
  if (m) return done(m[1], Number(m[2]), p(m[3]) * Number(m[2]));
  m = s.match(NAME_QTY_RATE_AMOUNT);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 20) return done(m[1], Number(m[2]), p(m[4]));
  // a count of 20 or less right before the amount is a quantity; "Chicken 65 320" keeps its 65
  m = s.match(NAME_QTY_AMOUNT);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 20) return done(m[1], Number(m[2]), m[4] ? p(m[3]) * Number(m[2]) : p(m[3]));
  m = s.match(QTY_NAME_AMOUNT);
  if (m) {
    const qty = m[1] ? Number(m[1]) : 1;
    const num = p(m[4]);
    // an "x" after the count ("3 x chai 15") or "each" at the end means the number is the price of one
    return done(m[3], qty, m[2] || m[5] ? num * qty : num);
  }
  m = s.match(AMOUNT_NAME);
  if (m) return done(m[2], 1, p(m[1]));
  return null;
}

type Row = { t: "item"; line: QuickLine } | { t: "charge"; c: QuickCharge } | { t: "total" | "subtotal" | "plain"; amount: number };

/** One typed line: a tax, service, discount, round-off or total line (read with the photo reader's words), or a dish. */
function quickRow(part: string): Row | "unread" | null {
  const s = part.trim().replace(/\/-$/, "").replace(/\s+/g, " ");
  if (!s) return null;
  // "CGST 2.5%": a percent at the very end is not an amount
  const m = /%\s*$/.test(s) ? null : s.match(TAIL);
  const head = (m ? s.slice(0, m.index) : s).trim().replace(/[.:=\-–]+$/, "").trim();
  const amount = m ? (m[1] ? -1 : 1) * Math.round(Number(m[2]) * 100) : null;
  if (SUBTOTAL.test(head)) return amount != null ? { t: "subtotal", amount: Math.abs(amount) } : "unread";
  if (GRAND.test(head)) return amount != null ? { t: "total", amount: Math.abs(amount) } : "unread";
  if (/^total$/i.test(head)) return amount != null ? { t: "plain", amount: Math.abs(amount) } : "unread";
  const kind = chargeKind(head);
  if (kind) {
    const pm = head.match(/@?\s*(\d+(?:\.\d+)?)\s*%/);
    const percentBp = pm ? Math.round(Number(pm[1]) * 100) : undefined;
    if (amount == null && percentBp == null) return "unread";
    const signed = amount == null ? null : kind === "discount" ? -Math.abs(amount) : kind === "roundoff" ? amount : Math.abs(amount);
    return { t: "charge", c: { kind, label: clipName(head, 30), amount: signed, percentBp } };
  }
  const line = quickLine(s);
  return line ? { t: "item", line } : "unread";
}

/**
 * Quick Type, one line per row of the bill, or commas: "2 naan 80, 3 chai 15 each, Garlic Naan 4 x 60, Biryani 1,250".
 * Tax, service charge, discount and round-off lines become charges, never dishes; "Grand Total" is the printed
 * total and "Sub Total" is left out. A comma inside a number ("1,250" or "1,25,000") is a thousands mark, never a
 * new dish. Anything that cannot be read comes back in `unread`, so the screen can show it instead of dropping it.
 */
export function parseQuickAll(text: string): { lines: QuickLine[]; charges: QuickCharge[]; total: number | null; unread: string[] } {
  const lines: QuickLine[] = [];
  const charges: QuickCharge[] = [];
  const unread: string[] = [];
  let grand: number | null = null;
  let plainBefore: number | null = null;
  let plainAfter: number | null = null;
  const joined = normaliseDigits(text).replace(/(\d),(?=\d{3}(?!\d)|\d{2},\d)/g, "$1");
  for (const part of joined.split(/[,\n;]/)) {
    const r = quickRow(part);
    if (!r) continue;
    if (r === "unread") unread.push(part.trim().slice(0, 60));
    else if (r.t === "item") lines.push(r.line);
    else if (r.t === "charge") charges.push(r.c);
    else if (r.t === "total") grand = r.amount;
    else if (r.t === "plain") {
      if (charges.length) plainAfter = r.amount;
      else plainBefore = r.amount;
    }
  }
  // a plain "Total" before the taxes is the sub total, unless it already counts them
  const items = lines.reduce((a, l) => a + l.amount, 0);
  const total = grand ?? plainAfter ?? (plainBefore != null && (!charges.length || plainBefore !== items) ? plainBefore : null);
  return { lines, charges, total, unread };
}

export function parseQuick(text: string): QuickLine[] {
  return parseQuickAll(text).lines;
}
