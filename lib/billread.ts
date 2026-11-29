// The second reader for hard bills ("Gemini se padhwao"): the shape of a checked read, shared by the API route that
// makes it and the Counter that prints it. No zod here, so nothing of the validator ships to the phone; what Gemini is
// asked and how its answer is checked live in lib/server/billread.ts.

/** The biggest photo the route accepts. The phone sends a 1280 px JPEG at quality 0.7, usually 150 to 300 KB. */
export const MAX_BYTES = 1_200_000;
/** Same ceilings the room itself enforces, so a Gemini read can always be opened as a room. */
export const MAX_PAISE = 100_000_000;
export const MAX_LINES = 80;
export const MAX_CHARGES = 12;

export const GEMINI_KINDS = ["gst", "service", "vat", "discount", "roundoff", "other"] as const;
export type GeminiKind = (typeof GEMINI_KINDS)[number];

export interface ReadLine {
  name: string;
  qty: number;
  /** the printed rate, when the bill has one */
  unitPaise: number | null;
  amountPaise: number;
}
export interface ReadCharge {
  label: string;
  kind: GeminiKind;
  /** the printed percent, when the bill has one */
  pct: number | null;
  /** discount: how much is taken off (positive). roundoff: signed. everything else: positive. */
  amountPaise: number;
}
export interface BillRead {
  restaurant: string;
  lines: ReadLine[];
  charges: ReadCharge[];
  totalPaise: number | null;
  /** lines plus charges miss the printed total by more than ₹1 */
  mismatch: boolean;
  /** printed total minus (lines + charges), in paise; 0 when no total was printed */
  diffPaise: number;
}
