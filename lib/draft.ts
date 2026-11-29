"use client";
// Local bill draft, kept in IndexedDB on this phone until the room opens.
import type { Charge, Claim, Item, Member } from "./money";

/** A seat on this phone's draft. personId is set when the seat came from a group. */
export type DraftMember = Member & { personId?: string | null };

export interface Draft {
  id: string;
  restaurant: string;
  printedTotal: number | null;
  members: DraftMember[];
  items: Item[];
  charges: Charge[];
  claims: Claim[];
  demo: boolean;
  roomCode?: string;
  /** the sample bill's version; an older sample on this phone is started again fresh */
  demoV?: number;
  /** the group this bill will be written to when the room opens */
  groupId?: string | null;
  groupName?: string | null;
  updatedAt: number;
}

const DB = "khayapiya";
function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("drafts", { keyPath: "id" });
      r.result.createObjectStore("kv");
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => res(req.result as T);
    req.onerror = () => rej(req.error);
  });
}

/** Other tabs on this phone hear about every save, so two tabs on one bill never quietly overwrite each other. */
const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("kp-drafts") : null;
export function onDraftSaved(fn: (id: string, updatedAt: number) => void) {
  if (!channel) return () => {};
  const h = (e: MessageEvent) => {
    const m = e.data as { id?: string; updatedAt?: number } | null;
    if (m?.id && typeof m.updatedAt === "number") fn(m.id, m.updatedAt);
  };
  channel.addEventListener("message", h);
  return () => channel.removeEventListener("message", h);
}

export async function saveDraft(d: Draft) {
  const updatedAt = Date.now();
  const r = await run<IDBValidKey>("drafts", "readwrite", (s) => s.put({ ...d, updatedAt }));
  try {
    channel?.postMessage({ id: d.id, updatedAt });
  } catch {}
  return r;
}
export const loadDraft = (id: string) => run<Draft | undefined>("drafts", "readonly", (s) => s.get(id));
export const deleteDraft = (id: string) => run<undefined>("drafts", "readwrite", (s) => s.delete(id));
/** This phone's own bills with at least one line, newest first. The sample bill is not one of them. */
export async function listDrafts(): Promise<Draft[]> {
  const all = await run<Draft[]>("drafts", "readonly", (s) => s.getAll());
  return all.filter((d) => !d.demo && !d.id.startsWith("demo") && (d.items?.length || d.charges?.length)).sort((a, b) => b.updatedAt - a.updatedAt);
}
export const kvGet = <T,>(k: string) => run<T | undefined>("kv", "readonly", (s) => s.get(k));
export const kvSet = (k: string, v: unknown) => run<IDBValidKey>("kv", "readwrite", (s) => s.put(v, k));

/** Older versions saved a new demo draft on every visit; the demo now reuses one. */
export async function clearOldDemos() {
  const keys = await run<IDBValidKey[]>("drafts", "readonly", (s) => s.getAllKeys());
  for (const k of keys) if (typeof k === "string" && k.startsWith("demo-")) await run("drafts", "readwrite", (s) => s.delete(k));
}

export const uid = () => crypto.randomUUID();

/** The host's own seat before they have typed a name. Older drafts said "Main" (Hindi for "me"). */
export const PLACEHOLDER = "You";
export const isPlaceholder = (name: string | undefined) => /^(main|you|aap|आप)$/i.test((name ?? "").trim());

export function newDraft(): Draft {
  return { id: uid().slice(0, 8), restaurant: "", printedTotal: null, members: [{ id: uid(), seat: 1, name: PLACEHOLDER }], items: [], charges: [], claims: [], demo: false, updatedAt: Date.now() };
}

/** The sample bill, read by the same parser as a photo. Its Grand Total is the sum of its lines, to the paisa. */
export const DEMO_TEXT = `CORNER IRANI CAFE
Table 7
Bun Maska 2 60.00 120.00
Irani Chai 3 x 40 = 120.00
Keema Pav 1 240.00 240.00
Berry Pulao 2 380.00 760.00
Kingfisher 650 ml 1 290.00 290.00
Sub Total 1530.00
CGST @2.5% 31.00
SGST @2.5% 31.00
VAT 5% 14.50
Service Charge 5% 76.50
Grand Total 1683.00`;

export const DEMO_ID = "demo";
export const DEMO_V = 2;
/** Any address of the sample bill: "demo", and the "demo-xxxx" ids older versions made. */
export const isDemoId = (id: string) => id === DEMO_ID || id.startsWith("demo-");
export const DEMO_HOST = "Asha";
export const DEMO_PLACE = "Corner Irani Cafe";

export function demoDraft(): Draft {
  const m = [DEMO_HOST, "Zoya", "Kabir", "Tanvi"].map((name, i) => ({ id: uid(), seat: i + 1, name }));
  return { ...newDraft(), id: DEMO_ID, restaurant: DEMO_PLACE, members: m, demo: true, demoV: DEMO_V };
}
