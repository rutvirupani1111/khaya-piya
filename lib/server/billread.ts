// What Gemini is asked for a bill photo, and how its answer is checked before a single line reaches the KOT.
// Server only: the route validates with it; the phone gets just the checked BillRead.
import { z } from "zod";
import { GEMINI_KINDS, MAX_CHARGES, MAX_LINES, MAX_PAISE, type BillRead, type GeminiKind, type ReadCharge, type ReadLine } from "@/lib/billread";

/** Structured output: Gemini answers in exactly this JSON shape. */
export const BILL_SCHEMA = {
  type: "object",
  properties: {
    restaurant: { type: "string", description: "Restaurant name printed at the top, or empty" },
    lines: {
      type: "array",
      description: "Every dish or drink, in printed order",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          qty: { type: "integer" },
          unitPaise: { type: "integer", description: "Printed rate in paise, if printed" },
          amountPaise: { type: "integer", description: "Printed line amount in paise" },
        },
        required: ["name", "qty", "amountPaise"],
      },
    },
    charges: {
      type: "array",
      description: "Every tax and adjustment printed below the dishes, one entry each",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          kind: { type: "string", enum: [...GEMINI_KINDS] },
          pct: { type: "number", description: "Printed percent, if printed" },
          amountPaise: { type: "integer" },
        },
        required: ["label", "kind", "amountPaise"],
      },
    },
    totalPaise: { type: "integer", description: "Final amount to pay, in paise, if visible" },
  },
  required: ["lines", "charges"],
} as const;

export const PROMPT = `You are reading one photo of a restaurant bill from India. Copy what is printed. Do not guess.

Answer with JSON in the given schema:
- restaurant: the restaurant's name as printed at the top, or "" if there is none.
- lines: one entry per dish or drink, in printed order. name exactly as printed (keep Hindi in Devanagari). qty is 1 when no quantity is printed. unitPaise is the printed rate, only if a rate is printed. amountPaise is the line's printed amount.
- charges: every tax and adjustment printed below the dishes, each one separately. CGST, SGST, IGST, UTGST and GST are kind "gst". Service charge is "service". VAT is "vat". Discount is "discount". Round off is "roundoff". Anything else (packing, delivery, tip, cess) is "other". label as printed. pct only when a percent is printed.
- totalPaise: the final amount to pay (Grand Total, Net Amount, Total Payable). Leave it out if it is not visible.

Money rules:
- Every amount is in paise: rupees times 100, as a whole number. Rs 1,234.50 is 123450. Rs 80 is 8000.
- Convert Devanagari digits (०१२३४५६७८९) to 0-9.
- A discount's amountPaise is positive: how much it takes off. A round off is negative when it lowers the bill.
- Sub Total, Total, GSTIN, FSSAI, table, waiter, date, time, bill number, phone numbers and people's names are not lines or charges.
- Never add a line, charge or amount that is not printed on the bill. If a line's amount cannot be read, leave that line out.`;

const num = z.number().finite();
const Raw = z.object({
  restaurant: z.string().optional().nullable(),
  lines: z.array(z.unknown()).max(400),
  charges: z.array(z.unknown()).max(100),
  totalPaise: num.optional().nullable(),
});
const RawLine = z.object({ name: z.string(), qty: num.optional().nullable(), unitPaise: num.optional().nullable(), amountPaise: num });
const RawCharge = z.object({ label: z.string().optional().nullable(), kind: z.string(), pct: num.optional().nullable(), amountPaise: num });

const DEFAULT_LABEL: Record<GeminiKind, string> = { gst: "GST", service: "Service charge", vat: "VAT", discount: "Discount", roundoff: "Round off", other: "Other" };
const DEV = "०१२३४५६७८९";
const clean = (s: string) => s.normalize("NFC").replace(/[०-९]/g, (d) => String(DEV.indexOf(d))).replace(/\s+/g, " ").trim();
/** Whole paise only: a fraction of a paisa is not something a bill prints, so such a value is dropped, never rounded. */
const paise = (v: number | null | undefined) => (v != null && Number.isSafeInteger(v) ? v : null);

/** What the route hands back: only lines that are real money, then the printed total checked against them. */
export function cleanRead(raw: unknown): BillRead | null {
  const r = Raw.safeParse(raw);
  if (!r.success) return null;
  const lines: ReadLine[] = [];
  for (const x of r.data.lines) {
    const l = RawLine.safeParse(x);
    if (!l.success) continue;
    const name = clean(l.data.name);
    const amount = paise(l.data.amountPaise);
    if (!name || name.length > 60 || amount == null || amount <= 0 || amount > MAX_PAISE) continue;
    const q = l.data.qty;
    const qty = q != null && Number.isInteger(q) && q >= 1 && q <= 99 ? q : 1;
    const unit = paise(l.data.unitPaise);
    lines.push({ name, qty, unitPaise: unit != null && unit > 0 && unit <= amount ? unit : null, amountPaise: amount });
    if (lines.length >= MAX_LINES) break;
  }
  // A reply in rupees instead of paise is self-consistent (its total matches too) and would print every dish at a
  // hundredth of its price. A dish under Rs 5 is rare on a restaurant bill; most of them under Rs 5 means the model
  // answered in rupees. Such a read is refused, so the next model gets a go, never rescaled.
  if (lines.length && lines.filter((l) => l.amountPaise < 500).length * 2 > lines.length) return null;
  const charges: ReadCharge[] = [];
  for (const x of r.data.charges) {
    const c = RawCharge.safeParse(x);
    if (!c.success) continue;
    const kind: GeminiKind = (GEMINI_KINDS as readonly string[]).includes(c.data.kind) ? (c.data.kind as GeminiKind) : "other";
    let amount = paise(c.data.amountPaise);
    if (amount == null || amount === 0 || Math.abs(amount) > MAX_PAISE) continue;
    // a round off is a few rupees at most; anything bigger is a misread total, not an adjustment
    if (kind === "roundoff" && Math.abs(amount) > 10_000) continue;
    if (kind !== "roundoff") amount = Math.abs(amount);
    const label = clean(c.data.label ?? "").slice(0, 30) || DEFAULT_LABEL[kind];
    const pct = c.data.pct != null && c.data.pct > 0 && c.data.pct <= 100 ? c.data.pct : null;
    charges.push({ label, kind, pct, amountPaise: amount });
    if (charges.length >= MAX_CHARGES) break;
  }
  const t = paise(r.data.totalPaise);
  const totalPaise = t != null && t > 0 && t <= MAX_PAISE ? t : null;
  const sum = lines.reduce((a, l) => a + l.amountPaise, 0) + charges.reduce((a, c) => a + (c.kind === "discount" ? -c.amountPaise : c.amountPaise), 0);
  const diffPaise = totalPaise == null ? 0 : totalPaise - sum;
  return { restaurant: clean(r.data.restaurant ?? "").slice(0, 60), lines, charges, totalPaise, mismatch: Math.abs(diffPaise) > 100, diffPaise };
}

/** The model's text, read as JSON. Structured output is plain JSON, but a stray code fence is tolerated. */
export function parseReply(text: string | undefined): unknown {
  if (!text) return null;
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}
