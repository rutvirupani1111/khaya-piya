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
  // Devanagari has no \b word edges in JS, so these match the word anywhere in the head
  [/सीजीएसटी/u, "cgst"],
  [/एसजीएसटी/u, "sgst"],
  [/आईजीएसटी/u, "igst"],
  [/वैट/u, "vat"],
  [/सर्विस\s*चार्ज|सेवा\s*(?:शुल्क|कर)/u, "service"],
  [/छूट|डिस्काउंट/u, "discount"],
  [/राउंड\s*ऑफ/u, "roundoff"],
  [/जीएसटी/u, "cgst"],
];
// whole words only: "table" must not hide "Vegetable Biryani", nor "date" a "Dates shake"
const IGNORE = /\b(?:gstin|fssai|table(?:\s*no)?|waiter|steward|date|time|thank(?:s| you)?|visit again|bill\s*no|invoice|cashier|ph|phone|mob(?:ile)?|address|kot|covers|pax)\b/i;
const GRAND = /grand\s*total|net\s*(?:amount|amt|payable|total)|total\s*(?:payable|amount|amt|due|bill)|amount\s*(?:payable|due)|bill\s*(?:total|amount|amt)|^\W*(?:payable|to\s*pay)\b/i;
/** A line that sums something up ("Food Total", "Amount", "Net"): a total or a sub total, never a dish. */
const TOTALISH = /\b(?:total|amount|amt|payable|net)\b/i;
/** "Total Qty 9", "Total Items 4": a count, not money. */
const COUNT_TOTAL = /\btotal\s*(?:qty|quantity|items?|nos?)\b|\b(?:qty|quantity|items?)\s*total\b|^\W*no\.?\s*of\s*items\b/i;
/** A typed or pasted line about the bill, not on it: "Table 7", "Date 29/11", "GSTIN ...", "Bill No 42", "KOT 12", "Cash 2000". */
const TYPED_IGNORE = /^\W*(?:gstin|gst\s*no|fssai|table(?:\s*no)?|tbl|waiter|steward|captain|date|dt|time|thank(?:s| you)?|visit again|bill\s*no|bill\s*#|invoice|inv\s*no|order\s*no|cashier|ph|phone|tel|mob(?:ile)?|address|kot|covers|pax|guests?|cash|change|tender(?:ed)?|card|upi|paid\s*by|balance)\b/i;
/** The column heads printed above the dishes: "Item Qty Rate Amount", "Particulars Qty Amt". */
const HEADER = /^\W*(?:s\.?\s*no\.?|sr\.?\s*no\.?|sl\.?\s*no\.?|#)?\s*(?:item|items|particulars|description|dish(?:es)?)\b(?:.*\b(?:qty|rate|amount|amt|price|total)\b)?\s*$/i;
const SUBTOTAL_EN = /sub\s*-?\s*total/i;
/** "सब टोटल", "उप योग": the sub total in Hindi. */
const SUBTOTAL_HI = /^\W*(?:सब\s*-?\s*टोटल|उप\s*-?\s*योग)/u;
/** "कुल", "कुल योग", "कुल राशि", "टोटल", "योग", "ग्रैंड टोटल": the bill's total in Hindi, never a dish. */
const GRAND_HI = /^[\s:.\-]*(?:ग्रैंड\s*टोटल|कुल(?:\s*(?:योग|राशि|रकम|बिल|देय|भुगतान))?|टोटल|योग|देय\s*राशि)[\s:.\-=]*$/u;
const SUBTOTAL = { test: (h: string) => SUBTOTAL_EN.test(h) || SUBTOTAL_HI.test(h) };
const isGrand = (h: string) => GRAND.test(h) || GRAND_HI.test(h);

/**
 * Lines that start with a serial number and no dot ("2 Butter Naan x4 @ 60 240", "3 Dal Tadka 220"). A leading
 * number is a serial, not a count, when the rest of the line carries its own count or rate, or when the leading
 * numbers run 1, 2, 3 down the bill. Returns the indexes of those lines.
 */
export function serialLines(parts: string[]): Set<number> {
  const LEAD = /^(\d{1,3})\s+(?![xX×*]\s)(?=\p{L})/u;
  const OWN = [
    /\s(?:[xX×*]\s?)?\d{1,2}\s*(?:[xX×*]\s*@?|@)\s*(?:₹|rs\.?|inr)?\s*\d/i, // "Naan x4 @ 60", "Coke 2 @ 45"
    /\s[xX×*]\s?\d{1,2}\s+(?:₹|rs\.?|inr)?\s*\d/i, // "Naan x4 240"
    /\p{L}.*?\s\d{1,2}\s+(?:₹|rs\.?|inr)?\s*\d+(?:\.\d{1,2})?\s*$/iu, // "Paneer Tikka 1 280", "Bun Maska 2 60 120"
  ];
  const lead: { i: number; n: number; own: boolean }[] = [];
  parts.forEach((p, i) => {
    const t = p.trim();
    const m = t.match(LEAD);
    if (!m) return;
    const rest = t.slice(m[0].length);
    lead.push({ i, n: Number(m[1]), own: OWN.some((rx) => rx.test(" " + rest)) });
  });
  const out = new Set<number>();
  for (const l of lead) if (l.own) out.add(l.i);
  // runs that count up 1, 2, 3... from 1: three or more in a row, or two when one of them is already sure
  let run: typeof lead = [];
  const flush = () => {
    if (run.length >= 3 || (run.length >= 2 && run.some((r) => r.own))) for (const r of run) out.add(r.i);
    run = [];
  };
  for (const l of lead) {
    if (run.length && l.n === run[run.length - 1].n + 1) run.push(l);
    else {
      flush();
      if (l.n === 1) run.push(l);
    }
  }
  flush();
  return out;
}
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
  const raw0 = normaliseDigits(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const serial = serialLines(raw0);
  const raw = raw0.map((l, i) => (serial.has(i) ? l.replace(/^\d{1,3}\s+/, "") : l));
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
    let amount = paise(m[1], m[2]);
    let head = l.slice(0, m.index).trim().replace(/[.:=\-–]+$/, "").trim();
    // "Total Qty 9" is a count, and "Item Qty Rate Amount" the column heads: neither is money
    if (COUNT_TOTAL.test(head) || HEADER.test(l)) continue;
    if (isGrand(head)) {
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
    // "Food Total", "Amount", "Net": a sum, never a dish. Before the taxes it is the sub total, after them the total.
    if (/\btotal\b/i.test(head) || TOTALISH.test(head)) {
      if (!seenCharge) {
        if (subtotal == null) subtotal = amount;
        lines.push({ type: "subtotal", name: head, qty: 1, rate: null, amount, raw: l });
      } else {
        if (total == null) total = amount;
        lines.push({ type: "total", name: head, qty: 1, rate: null, amount, src: i, raw: l });
      }
      continue;
    }
    if (IGNORE.test(head) || !/[a-zऀ-ॿ]/i.test(head)) continue;
    // "Butter Naan x4 @ 60 240", "Coke 2 @ 45": the count and the rate, and the line total when it is printed
    const qr = l.match(NAME_QTY_RATE);
    if (qr) {
      head = qr[1].trim();
      if (!qr[4]) amount = Math.round(Number(qr[3]) * 100) * Number(qr[2]);
    }
    if (pendingName) {
      head = `${pendingName} ${head}`;
      pendingName = "";
    }
    let name = head;
    let qty = 1;
    let rate: number | null = null;
    let mm: RegExpMatchArray | null = null;
    if (qr) {
      qty = Number(qr[2]);
      rate = Math.round(Number(qr[3]) * 100);
    } else if ((mm = head.match(/^(.*?)\s+(\d{1,2})\s*[xX×*]\s*(\d+(?:\.\d{1,2})?)\s*=?$/))) {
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
/** "Garlic Naan 4 x 60", "Butter Naan x4 @ 60", "Coke 2 @ 45", "Irani Chai 3 x 40 = 120": how many at what rate, maybe with the line total. */
const NAME_QTY_RATE = new RegExp(String.raw`^(.+?)\s+(?:[xX×*]\s?)?(\d{1,2})\s*(?:[xX×*]\s*@?|@)\s*${RS}${NUM}(?:\s*[=:]?\s*${RS}${NUM})?$`, "i");
/** "Lassi @ 90": one, at this price. */
const NAME_AT = new RegExp(String.raw`^(.+?)\s*@\s*${RS}${NUM}$`, "i");
/** "Butter Naan x4 240": the count after an "x", then the line total ("each" at the end makes it the rate). */
const NAME_XQTY_AMOUNT = new RegExp(String.raw`^(.+?)\s+[xX×*]\s?(\d{1,2})\s+${RS}${NUM}\s*(each|ek|har)?$`, "i");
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
  if (m) return done(m[1], Number(m[2]), m[4] ? p(m[4]) : p(m[3]) * Number(m[2]));
  m = s.match(NAME_AT);
  if (m) return done(m[1], 1, p(m[2]));
  m = s.match(NAME_XQTY_AMOUNT);
  if (m) return done(m[1], Number(m[2]), m[4] ? p(m[3]) * Number(m[2]) : p(m[3]));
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

type Row = { t: "item"; line: QuickLine } | { t: "charge" | "taxsum"; c: QuickCharge } | { t: "total" | "subtotal" | "plain"; amount: number };
const TAX_KINDS = new Set<ChargeKind>(["cgst", "sgst", "utgst", "igst", "vat"]);
const PLACE = /\b(?:hotel|restaurant|resto|caf[eé]|dhaba|bhavan|bhawan|bar|kitchen|grill|eatery|canteen|mess|sweets|bakery|lounge|bistro|house|inn|corner|palace|vihar|bhojanalaya|mahal|darbar|caterers|foods?|biryani|pub|brewery|udupi)\b/i;
/** "Hotel Saravana Bhavan", "SHREE SAGAR": a line that names a place, not a dish typed without its price. */
function isPlaceName(s: string) {
  const letters = s.replace(/[^\p{L}]/gu, "");
  return PLACE.test(s) || (letters.length >= 4 && letters === letters.toUpperCase() && letters !== letters.toLowerCase());
}
const TAX_SUM =/^\W*(?:total\s+(?:gst|cgst|sgst|igst|tax(?:es)?|vat)|(?:gst|cgst|sgst|igst|tax(?:es)?|vat)\s+total)\b/i;

/** One typed line: a tax, service, discount, round-off or total line (read with the photo reader's words), or a dish. */
function quickRow(part: string): Row | "unread" | null {
  // a serial number in front ("1. Tandoori Roti", "2) Dal") is not part of the name
  const s = part.trim().replace(/\/-$/, "").replace(/\s+/g, " ").replace(/^\d{1,3}\s*[.)]\s*(?=\p{L})/u, "");
  if (!s) return null;
  if (TYPED_IGNORE.test(s) || HEADER.test(s) || COUNT_TOTAL.test(s)) return null;
  // "CGST 2.5%": a percent at the very end is not an amount
  const m = /%\s*$/.test(s) ? null : s.match(TAIL);
  const head = (m ? s.slice(0, m.index) : s).trim().replace(/[.:=\-–]+$/, "").trim();
  const amount = m ? (m[1] ? -1 : 1) * Math.round(Number(m[2]) * 100) : null;
  if (SUBTOTAL.test(head)) return amount != null ? { t: "subtotal", amount: Math.abs(amount) } : "unread";
  if (isGrand(head)) return amount != null ? { t: "total", amount: Math.abs(amount) } : "unread";
  // "Total GST 44" is the taxes summed: kept only when the separate tax lines are not typed too
  const taxSum = TAX_SUM.test(head);
  const kind = chargeKind(head) ?? (taxSum ? "cgst" : null);
  // "Food Total", "Total (incl. GST)", "Amount", "Net": a sum, never a dish. "Discount Amount 100" is still a discount.
  if (!taxSum && (/\btotal\b/i.test(head) || (!kind && TOTALISH.test(head)))) return amount != null ? { t: "plain", amount: Math.abs(amount) } : null;
  if (kind) {
    const pm = head.match(/@?\s*(\d+(?:\.\d+)?)\s*%/);
    const percentBp = pm ? Math.round(Number(pm[1]) * 100) : undefined;
    if (amount == null && percentBp == null) return "unread";
    const signed = amount == null ? null : kind === "discount" ? -Math.abs(amount) : kind === "roundoff" ? amount : Math.abs(amount);
    return { t: taxSum ? "taxsum" : "charge", c: { kind, label: clipName(head, 30), amount: signed, percentBp } };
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
export function parseQuickAll(text: string): { lines: QuickLine[]; charges: QuickCharge[]; total: number | null; unread: string[]; restaurant: string } {
  const lines: QuickLine[] = [];
  const charges: QuickCharge[] = [];
  const taxSums: QuickCharge[] = [];
  const unread: string[] = [];
  let restaurant = "";
  let first = true;
  let grand: number | null = null;
  let plainBefore: number | null = null;
  let plainAfter: number | null = null;
  const joined = normaliseDigits(text).replace(/(\d),(?=\d{3}(?!\d)|\d{2},\d)/g, "$1");
  const parts = joined.split(/[,\n;]/);
  const serial = serialLines(parts);
  for (let pi = 0; pi < parts.length; pi++) {
    const part = serial.has(pi) ? parts[pi].trim().replace(/^\d{1,3}\s+/, "") : parts[pi];
    if (!part.trim()) continue;
    const r = quickRow(part);
    const wasFirst = first;
    first = false;
    if (!r) continue;
    // a printed bill starts with the restaurant's name: a first line of words with no amount that reads like a place
    if (r === "unread" && wasFirst && !/\d/.test(part) && isPlaceName(part)) restaurant = clipName(part.trim(), 60);
    else if (r === "unread") unread.push(part.trim().slice(0, 60));
    else if (r.t === "taxsum") taxSums.push(r.c);
    else if (r.t === "item") lines.push(r.line);
    else if (r.t === "charge") charges.push(r.c);
    else if (r.t === "total") grand = r.amount;
    else if (r.t === "plain") {
      if (charges.length) plainAfter = r.amount;
      else plainBefore = r.amount;
    }
  }
  // "Total GST 44" under "CGST 22" and "SGST 22" would count the tax twice
  if (!charges.some((c) => TAX_KINDS.has(c.kind))) charges.push(...taxSums);
  // a plain "Total" before the taxes is the sub total, unless it already counts them
  const items = lines.reduce((a, l) => a + l.amount, 0);
  const total = grand ?? plainAfter ?? (plainBefore != null && (!charges.length || plainBefore !== items) ? plainBefore : null);
  return { lines, charges, total, unread, restaurant };
}

export function parseQuick(text: string): QuickLine[] {
  return parseQuickAll(text).lines;
}
