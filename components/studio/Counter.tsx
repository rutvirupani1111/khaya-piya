"use client";
// Step 1: the bill. Take a photo, pick one from the gallery, or type the dishes; check the lines against the
// printed Grand Total; then go on to who had what.
import { AnimatePresence, m } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { MAX_BYTES, type BillRead, type ReadCharge } from "@/lib/billread";
import { computeBill, rupees, toPaise, type Charge, type ChargeKind, type Item } from "@/lib/money";
import { deleteLine } from "@/lib/money/check";
import type { OcrLine } from "@/lib/ocr";
import { classify, parseBill, parseQuickAll } from "@/lib/parse";
import { DEMO_TEXT, demoDraft, kvGet, kvSet, saveDraft, uid, type Draft, type DraftMember } from "@/lib/draft";
import { Money, Printer, ink } from "../art";
import { Tiffin, tiffinInk } from "../khata/art";
import { usePrefs } from "../Prefs";
import { AppHeader, BottomBar, DemoGuide, MissingDraft, Sheet, StepHeader, useSnack } from "../ui";
import { ContinueBill } from "./Bills";
import { useDraft } from "./useDraft";

/** Ids that stay the same each time a growing scan is parsed again, so lines already shown do not jump. */
interface Stable { items: string[]; charges: string[] }
const stableId = (arr: string[] | undefined, k: number) => (arr ? (arr[k] ??= uid()) : uid());

function parsedParts(text: string, stable?: Stable) {
  const p = parseBill(text);
  const itemLines = p.lines.filter((l) => l.type === "item");
  const items: Item[] = itemLines.map((l, k) => ({ id: stableId(stable?.items, k), name: l.name, qty: l.qty, amount: l.amount, kind: l.kind ?? "food" }));
  const src = new Map(itemLines.map((l, k) => [items[k].id, l.src ?? -1]));
  /** lines whose qty x rate did not match the printed amount */
  const shaky = new Set(itemLines.flatMap((l, k) => (l.conf != null && l.conf < 70 ? [items[k].id] : [])));
  const charges = chargeLines(items, p.lines.filter((l) => l.type === "charge").map((l) => ({ kind: l.chargeKind as ChargeKind, label: l.name, amount: l.amount })), stable);
  return { p, items, charges, src, shaky };
}

/**
 * The bill's printed charges, at their printed amounts. VAT is a tax on alcohol, so it covers only the drinks;
 * when a bill has VAT and both kinds of line, GST covers only the food.
 */
function chargeLines(items: Item[], printed: { kind: ChargeKind; label: string; amount: number | null; percentBp?: number }[], stable?: Stable): Charge[] {
  const drinkIds = items.filter((i) => i.kind === "drink").map((i) => i.id);
  const foodIds = items.filter((i) => i.kind !== "drink").map((i) => i.id);
  const hasVat = printed.some((c) => c.kind === "vat");
  return printed.map(({ kind, label, amount, percentBp }, k) => {
    const gst = ["cgst", "sgst", "igst", "utgst"].includes(kind);
    return {
      id: stableId(stable?.charges, k),
      kind,
      label: label.slice(0, 30),
      // a typed "Service charge 10%" with no amount is kept as the percent
      mode: amount == null ? ("percent" as const) : ("amount" as const),
      value: amount == null ? percentBp ?? 0 : kind === "roundoff" ? amount : Math.abs(amount),
      scope: kind === "vat" && drinkIds.length ? drinkIds : gst && hasVat && drinkIds.length && foodIds.length ? foodIds : null,
      split: "proportional" as const,
      included: false,
      removed: false,
    };
  });
}

/** Gemini's five kinds of charge onto ours: GST by its printed label, "other" by what it is for. */
function chargeKindOf(c: ReadCharge): ChargeKind {
  const l = c.label;
  if (c.kind === "gst") return /\bsgst\b/i.test(l) ? "sgst" : /\bigst\b/i.test(l) ? "igst" : /\butgst\b/i.test(l) ? "utgst" : "cgst";
  if (c.kind !== "other") return c.kind;
  return /\bpack(ing|aging)?\b|container|parcel/i.test(l) ? "packing" : /deliver/i.test(l) ? "delivery" : /\btip\b/i.test(l) ? "tip" : "other";
}

/** A checked Gemini read in the same parts a phone scan makes, so it shows and merges the same way. */
function readParts(read: BillRead, stable: Stable) {
  const items: Item[] = read.lines.map((l, k) => ({ id: stableId(stable.items, k), name: l.name, qty: l.qty, amount: l.amountPaise, kind: classify(l.name) }));
  const shaky = new Set(read.lines.flatMap((l, k) => (l.unitPaise != null && l.unitPaise * l.qty !== l.amountPaise ? [items[k].id] : [])));
  const charges = chargeLines(items, read.charges.map((c) => ({ kind: chargeKindOf(c), label: c.label, amount: c.amountPaise })), stable);
  return { p: { restaurant: read.restaurant, total: read.totalPaise, subtotal: null }, items, charges, shaky };
}

/** Put a scan's lines on the draft: earlier copies of the same scan are replaced, everything else is kept. */
function mergeParsed(d: Draft, parts: { p: { restaurant: string; total: number | null; subtotal: number | null }; items: Item[]; charges: Charge[] }, stable: Stable, restaurant?: string): Draft {
  const mine = new Set(stable.items);
  const mineC = new Set(stable.charges);
  const kept = new Set(parts.items.map((i) => i.id));
  return {
    ...d,
    restaurant: restaurant ?? (d.restaurant || parts.p.restaurant),
    printedTotal: parts.p.total ?? d.printedTotal ?? parts.p.subtotal,
    items: [...d.items.filter((i) => !mine.has(i.id)), ...parts.items],
    charges: [...d.charges.filter((c) => !mineC.has(c.id)), ...parts.charges],
    claims: d.claims.filter((c) => !mine.has(c.itemId) || kept.has(c.itemId)),
  };
}

function applyParsed(d: Draft, text: string): Draft {
  const stable: Stable = { items: [], charges: [] };
  return mergeParsed(d, parsedParts(text, stable), stable);
}

interface GroupLite { id: string; name: string; me: string | null; people: { id: string; name: string; seat: number }[]; entries: { kind: string; shares: { personId: string }[] }[] }
/** Seat a group's people: the signed-in person keeps the first seat, the rest follow in the group's order. */
export function seatsFromGroup(d: Draft, g: GroupLite, onlyLast: boolean): Draft {
  let people = [...g.people].sort((a, b) => a.seat - b.seat);
  const last = g.entries.find((e) => e.kind === "bill");
  if (onlyLast && last) {
    const ids = new Set(last.shares.map((x) => x.personId));
    if (g.me) ids.add(g.me);
    people = people.filter((p) => ids.has(p.id));
  }
  const host = d.members[0];
  const mine = people.find((p) => p.id === g.me);
  const used = new Set<string>([host.id]);
  const members: DraftMember[] = [{ ...host, seat: 1, name: mine ? mine.name.slice(0, 24) : host.name, personId: mine?.id ?? null }];
  for (const p of people) {
    if (p === mine) continue;
    const ex = d.members.find((x) => !used.has(x.id) && (x.personId === p.id || x.name.trim().toLowerCase() === p.name.trim().toLowerCase()));
    const id = ex?.id ?? uid();
    used.add(id);
    members.push({ id, seat: members.length + 1, name: p.name.slice(0, 24), personId: p.id });
  }
  for (const x of d.members) if (!used.has(x.id)) members.push({ ...x, seat: members.length + 1, personId: null });
  const kept = members.slice(0, 20);
  const ids = new Set(kept.map((x) => x.id));
  return { ...d, members: kept, claims: d.claims.filter((c) => ids.has(c.memberId)), groupId: g.id, groupName: g.name };
}
export const detachGroup = (d: Draft): Draft => ({ ...d, groupId: null, groupName: null, members: d.members.map((x) => ({ ...x, personId: null })) });
export async function fetchGroup(id: string): Promise<GroupLite | null> {
  const r = await fetch(`/api/groups/${id}`, { cache: "no-store" });
  return r.ok ? ((await r.json()) as GroupLite) : null;
}
export type { GroupLite };

type InstallPrompt = { prompt: () => Promise<unknown> };
/** What a scan knows about each line: the photo crop it came from, whether a number looked unsure, and who read it. */
type LineMeta = { crop: string; low: boolean; source: "phone" | "gemini" };

const uniq = (xs: string[]) => {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = x.trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/**
 * `mode`: "new" on the home page, "demo" for the sample bill, "load" for /bill/<id>/edit. `reader` is on only when
 * the server holds a Gemini key; the page passes the yes or no, never the key.
 */
export function Counter({ mode = "new", localId = null, reader = false }: { mode?: "new" | "demo" | "load"; localId?: string | null; reader?: boolean }) {
  const { t, calm, fast } = usePrefs();
  const router = useRouter();
  const { d, missing, update, replace, checkpoint, undo, canUndo, reset } = useDraft(localId, mode, mode === "demo" ? (x) => applyParsed(x, DEMO_TEXT) : undefined);
  const dRef = useRef(d);
  dRef.current = d;
  const [printing, setPrinting] = useState<"idle" | "warm" | "reading" | "asking">("idle");
  const [hardScan, setHardScan] = useState(false);
  const [askSheet, setAskSheet] = useState(false);
  const [geminiRead, setGeminiRead] = useState<Blob | null>(null);
  const askCtl = useRef<{ ctl: AbortController; stopped: boolean } | null>(null);
  const printTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [progress, setProgress] = useState(0);
  const [band, setBand] = useState<{ done: number; of: number } | null>(null);
  const [photos, setPhotos] = useState(0);
  const [hindiHint, setHindiHint] = useState(false);
  const [typing, setTyping] = useState(false);
  const [quick, setQuick] = useState("");
  const [unread, setUnread] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  const [err, setErr] = useState("");
  const [visible, setVisible] = useState(9999);
  const [recent, setRecent] = useState<string[]>([]);
  const [gt, setGt] = useState<string | null>(null);
  const [gtErr, setGtErr] = useState(false);
  const [, bump] = useState(0);
  const meta = useRef(new Map<string, LineMeta>());
  const lastScan = useRef<{ file: Blob; stable: Stable } | null>(null);
  /** the restaurant name as the phone read it, so Gemini can replace it but never a name the person typed */
  const phonePlace = useRef("");
  const quickRef = useRef<HTMLTextAreaElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const [install, setInstall] = useState<InstallPrompt | null>(null);
  const snack = useSnack();
  const ready = !!d;
  const demo = !!d?.demo;

  // dish names this phone has typed before, plus the signed-in person's dishes from their groups
  useEffect(() => {
    kvGet<string[]>("recentItems").then((r) => r?.length && setRecent((cur) => uniq([...r, ...cur]).slice(0, 300))).catch(() => {});
    fetch("/api/me/items", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { items?: string[] } | null) => j?.items?.length && setRecent((cur) => uniq([...cur, ...j.items!]).slice(0, 300)))
      .catch(() => {});
  }, []);
  const learn = (names: string[]) => {
    setRecent((cur) => {
      const next = uniq([...names, ...cur]).slice(0, 300);
      kvSet("recentItems", next).catch(() => {});
      return next;
    });
  };

  // "Add to home screen": only after this phone has finished two splits, and never again once refused
  useEffect(() => {
    const check = () => {
      try {
        const ev = (window as unknown as { __kpInstall?: InstallPrompt }).__kpInstall;
        if (!ev || localStorage.getItem("kp_install_no") === "1") return;
        const finals = JSON.parse(localStorage.getItem("kp_finals") || "[]") as string[];
        if (finals.length >= 2) setInstall(ev);
      } catch {}
    };
    check();
    window.addEventListener("kp-install", check);
    return () => window.removeEventListener("kp-install", check);
  }, []);

  useEffect(
    () => () => {
      askCtl.current?.ctl.abort();
      printTimers.current.forEach(clearTimeout);
    },
    [],
  );

  const stopPrintTimers = () => {
    printTimers.current.forEach(clearTimeout);
    printTimers.current = [];
  };

  /** Read a photo band by band. Each band's lines show as soon as it is read; the whole scan is one undo step. */
  const scan = async (file: Blob, again?: "eng+hin") => {
    if (!dRef.current || printing !== "idle") return;
    const rescan = !!again && !!lastScan.current;
    if (!rescan && photos >= 3) return setErr(t("counter.maxPhotos"));
    const stable: Stable = rescan ? lastScan.current!.stable : { items: [], charges: [] };
    lastScan.current = { file, stable };
    checkpoint(dRef.current);
    stopPrintTimers();
    setErr("");
    setHindiHint(false);
    setHardScan(false);
    setPrinting("warm");
    setProgress(0);
    setBand(null);
    setVisible(9999);
    const lang = again ?? "eng";
    try {
      const { readPhoto, cropLine } = await import("@/lib/ocr");
      const photo = await readPhoto(file, lang, {
        onWarm: (p) => setProgress(p),
        onBand: (lines: OcrLine[], done, of) => {
          setPrinting("reading");
          setBand({ done, of });
          const parts = parsedParts(lines.map((l) => l.text).join("\n"), stable);
          replace((x) => mergeParsed(x, parts, stable));
        },
      });
      const parts = parsedParts(photo.lines.map((l) => l.text).join("\n"), stable);
      for (const it of parts.items) {
        const l = photo.lines[parts.src.get(it.id) ?? -1];
        if (l) meta.current.set(it.id, { crop: cropLine(photo.canvas, l.box), low: l.numConf < 70 || parts.shaky.has(it.id), source: "phone" });
      }
      replace((x) => {
        const next = mergeParsed(x, parts, stable);
        if (!x.restaurant) phonePlace.current = next.restaurant;
        return next;
      });
      if (!rescan) setPhotos((n) => n + 1);
      learn(parts.items.map((i) => i.name));
      if (lang === "eng" && photo.nonAscii > 0.15 && photo.meanConf < 70) setHindiHint(true);
      setHardScan(photo.meanConf < 70 || !parts.items.length);
      if (!parts.items.length) {
        setErr(t("counter.fail"));
        setTyping(true);
      }
    } catch {
      setErr(t("counter.fail"));
      setHardScan(true);
      setTyping(true);
    } finally {
      setPrinting("idle");
      setBand(null);
    }
  };

  /** "Yes, send it": the last photo, shrunk on the phone, goes to /api/bill/read once, as one undo step. */
  const askGemini = async () => {
    const last = lastScan.current;
    setAskSheet(false);
    if (!last || !dRef.current || printing !== "idle") return;
    const ask = { ctl: new AbortController(), stopped: false };
    askCtl.current = ask;
    const timer = setTimeout(() => ask.ctl.abort(), 40_000);
    stopPrintTimers();
    setErr("");
    setPrinting("asking");
    try {
      const { photoForReader } = await import("@/lib/ocr");
      const body = await photoForReader(last.file, MAX_BYTES);
      const r = await fetch("/api/bill/read", { method: "POST", headers: { "Content-Type": "image/jpeg" }, body, signal: ask.ctl.signal, cache: "no-store" });
      const j = (await r.json().catch(() => null)) as (BillRead & { error?: string; code?: string }) | null;
      if (!r.ok || !j || !Array.isArray(j.lines) || !Array.isArray(j.charges) || !j.lines.length) {
        setErr(t("gemini.fail"));
        if (r.status === 429 || r.status === 503 || r.status === 422) setGeminiRead(last.file);
        return;
      }
      const fresh: Stable = { items: [], charges: [] };
      const parts = readParts(j, fresh);
      const before = dRef.current;
      if (!before) return;
      checkpoint(before);
      for (const it of parts.items) meta.current.set(it.id, { crop: "", low: parts.shaky.has(it.id), source: "gemini" });
      lastScan.current = { file: last.file, stable: fresh };
      setGeminiRead(last.file);
      setHindiHint(false);
      setHardScan(false);
      // Gemini read the whole photo again, so its name for the place replaces what the phone made of it, unless
      // the person typed one themselves after the phone read
      const typed = before.restaurant.trim() && before.restaurant !== phonePlace.current ? before.restaurant : null;
      replace((x) => mergeParsed(x, parts, last.stable, typed ?? (j.restaurant?.trim() || "")));
      learn(parts.items.map((i) => i.name));
    } catch {
      if (!ask.stopped) setErr(navigator.onLine === false ? t("gemini.offline") : t("gemini.fail"));
    } finally {
      clearTimeout(timer);
      if (askCtl.current === ask) askCtl.current = null;
      setPrinting("idle");
    }
  };
  const stopGemini = () => {
    const a = askCtl.current;
    if (!a) return;
    a.stopped = true;
    a.ctl.abort();
  };

  // arrivals: "Split a bill" from a group (?tiffin=id) and a photo shared into the app (?shared=1)
  useEffect(() => {
    if (!ready || mode !== "new") return;
    const q = new URLSearchParams(window.location.search);
    const tiffin = q.get("tiffin");
    const shared = q.get("shared");
    if (tiffin || shared) window.history.replaceState(null, "", "/");
    if (tiffin && /^[0-9a-f-]{36}$/.test(tiffin)) {
      fetchGroup(tiffin)
        .then((g) => {
          if (g) update((x) => (x.groupId === g.id ? x : seatsFromGroup(x, g, false)));
        })
        .catch(() => {});
    }
    if (shared === "1" && "caches" in window) {
      (async () => {
        const c = await caches.open("kp-share");
        const r = await c.match("/__shared-bill");
        if (!r) return;
        const b = await r.blob();
        await c.delete("/__shared-bill");
        scan(new File([b], "bill", { type: b.type || "image/jpeg" }));
      })().catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, mode]);

  // a new bill gets its own address as soon as its first line lands, so a reload, Back or a closed tab finds it again
  const hasLines = !!d && (d.items.length > 0 || d.charges.length > 0);
  useEffect(() => {
    if (mode !== "new" || !hasLines || !d || window.location.pathname !== "/") return;
    window.history.replaceState(window.history.state, "", `/bill/${encodeURIComponent(d.id)}/edit`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, hasLines]);

  // arriving on the edit page from a new bill's "Next": go straight on, leaving this page as Back's target
  useEffect(() => {
    if (mode !== "load" || !d) return;
    let go: string | null = null;
    try {
      go = sessionStorage.getItem("kp_go");
      if (go) sessionStorage.removeItem("kp_go");
    } catch {}
    if (go && go === d.id) router.push(`/bill/${d.id}`);
  }, [mode, d, router]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/"));
      if (f) scan(f);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  if (missing) return <MissingDraft />;
  if (!d) return <CounterSkeleton />;

  const bill = computeBill({ members: d.members, items: d.items, charges: d.charges, claims: [], printedTotal: d.printedTotal });
  const lineSum = bill.computedTotal - bill.autoRoundoff;
  // a rupee or less between the lines and the total is the restaurant rounding it off: the bill carries it as a
  // round off line, so it is never called a missing dish or a line read twice
  const rounded = bill.autoRoundoff;
  const gap = d.printedTotal != null && !rounded ? d.printedTotal - lineSum : 0;
  const lines = d.items;
  const busy = printing !== "idle";
  const showBill = lines.length > 0 || busy || typing || d.charges.length > 0;
  // items over the bill: the likeliest double read is a line with the same amount right after its twin
  const dupId = gap < 0 ? (lines.find((it, i) => i > 0 && it.amount === lines[i - 1].amount && it.amount === -gap) ?? lines.find((it, i) => i > 0 && it.amount === lines[i - 1].amount))?.id : undefined;

  const seg = quick.split(/[,\n]/).pop() ?? "";
  const partial = seg.replace(/^\s*\d{1,2}\s*[xX]?\s+/, "").trim();
  const sugg =
    partial.length >= 2 && !/\d/.test(partial)
      ? recent
          .filter((n) => n.toLowerCase().includes(partial.toLowerCase()) && n.toLowerCase() !== partial.toLowerCase())
          .sort((a, b) => Number(!a.toLowerCase().startsWith(partial.toLowerCase())) - Number(!b.toLowerCase().startsWith(partial.toLowerCase())))
          .slice(0, 5)
      : [];
  const pick = (name: string) => {
    const head = quick.slice(0, quick.length - seg.length);
    const lead = seg.match(/^\s*(\d{1,2}\s*[xX]?\s+)?/)?.[0] ?? "";
    setQuick(`${head}${lead}${name} `);
    quickRef.current?.focus();
  };
  const preview = parseQuickAll(quick);
  const previewN = preview.lines.length + preview.charges.length;
  const addQuick = () => {
    const { lines: parsed, charges: typedCharges, total: typedTotal, unread: bad, restaurant } = parseQuickAll(quick);
    // the restaurant's name typed as the bill's first line fills the Restaurant field, if it is still empty
    const place = restaurant && !d.restaurant.trim() ? restaurant : "";
    setUnread(bad);
    if (!parsed.length && !typedCharges.length && typedTotal == null && !place) return;
    // taxes, service and discounts typed with the dishes are charges, split by what each person had; a typed
    // Grand Total becomes the bill's total, so the lines are checked against it
    update((x) => {
      const items = [...x.items, ...parsed.map((p) => ({ id: uid(), ...p }))];
      return { ...x, restaurant: place || x.restaurant, items, charges: [...x.charges, ...chargeLines(items, typedCharges)], printedTotal: typedTotal ?? x.printedTotal };
    });
    if (typedTotal != null) setGt(null);
    learn(parsed.map((p) => p.name));
    // what could not be read stays in the box, so nothing typed is lost
    setQuick(bad.join("\n"));
  };

  const saveTotal = (raw: string) => {
    const v = raw.trim();
    if (!v) {
      setGtErr(false);
      setGt(null);
      if (d.printedTotal != null) update((x) => ({ ...x, printedTotal: null }));
      return;
    }
    const p = toPaise(v);
    if (p == null || p <= 0 || p > 100_000_000) return setGtErr(true);
    setGtErr(false);
    setGt(null);
    if (p !== d.printedTotal) update((x) => ({ ...x, printedTotal: p }));
  };

  const goTable = async () => {
    if (!d.items.length || busy) return;
    await saveDraft(d);
    learn(d.items.map((i) => i.name));
    // Back from the next step has to come back to this bill, not to a fresh one. So a new bill first becomes its
    // own edit page in the history, and that page walks on to the next step (see the effect below).
    if (mode !== "load") {
      try {
        sessionStorage.setItem("kp_go", d.id);
        return router.replace(`/bill/${d.id}/edit`, { scroll: false });
      } catch {}
    }
    router.push(`/bill/${d.id}`);
  };
  const resetDemo = () => {
    // on /bill/demo/edit the sample starts again from /demo, which always opens it fresh
    if (mode === "load") return router.replace("/demo");
    stopPrintTimers();
    meta.current.clear();
    reset(applyParsed(demoDraft(), DEMO_TEXT));
    setVisible(9999);
  };

  const scanned = lastScan.current;
  const askable = reader && !busy && !!scanned && scanned.file !== geminiRead && (hardScan || hindiHint || (d.printedTotal != null && gap !== 0 && lines.length > 0));
  const byGemini = d.items.some((i) => meta.current.get(i.id)?.source === "gemini");
  const pickPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) scan(f);
  };
  const empty = !showBill;
  const openType = () => {
    setTyping(true);
    setTimeout(() => quickRef.current?.focus(), 30);
  };

  // on a laptop the sample has nothing for a second column: one centred column, the button at the end of the bill
  const side = typing || !demo;
  return (
    <main className={`mx-auto min-h-dvh max-w-xl px-4 pb-36 lg:pb-16 ${side ? "lg:max-w-6xl" : "lg:max-w-2xl"}`}>
      <AppHeader />
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={pickPhoto} />
      <input ref={galleryRef} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={pickPhoto} />

      <div className={side ? "lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start lg:gap-10" : ""}>
        <div className="min-w-0">
          {mode === "new" && empty ? (
            <section className="pt-6 lg:pt-12">
              <h1 className="display text-[2.15rem] leading-[1.1] sm:text-5xl">{t("home.title")}</h1>
              <p className="mt-3 text-lg text-[var(--muted)]">{t("home.sub")}</p>
              <div className="mt-6 grid gap-2 sm:max-w-md">
                <button type="button" onClick={() => cameraRef.current?.click()} className="btn btn-primary w-full text-lg"><CameraIcon />{t("home.photo")}</button>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => galleryRef.current?.click()} className="btn btn-secondary">{t("home.gallery")}</button>
                  <button type="button" onClick={openType} className="btn btn-secondary">{t("home.type")}</button>
                </div>
                <a href="/demo" className="btn btn-quiet mt-1 self-start px-0">{t("home.sample")}</a>
              </div>
              {/* a bill left half done, read from this phone after the page has drawn: it goes under the buttons,
                  so nothing the first tap is aimed at moves when it appears */}
              <ContinueBill />
            </section>
          ) : (
            <>
              <StepHeader step={1} />
              {demo && <DemoGuide at={1} onReset={resetDemo} />}
              <h1 className="display mt-4 text-3xl">{t("counter.title")}</h1>
              {!demo && <p className="mt-1 text-[var(--muted)]">{t("counter.sub")}</p>}
              {!demo && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" disabled={busy || photos >= 3} onClick={() => cameraRef.current?.click()} className="btn btn-secondary btn-sm"><CameraIcon />{photos > 0 ? t("counter.morePhoto") : t("home.photo")}</button>
                  <button type="button" disabled={busy || photos >= 3} onClick={() => galleryRef.current?.click()} className="btn btn-secondary btn-sm">{t("home.gallery")}</button>
                  {!typing && <button type="button" onClick={openType} className="btn btn-secondary btn-sm">{t("home.type")}</button>}
                </div>
              )}
              {d.groupId && (
                <p className="card mt-3 flex items-center gap-2 px-3 py-1">
                  <Tiffin n={tiffinInk(d.groupId)} size={22} />
                  <span className="wrap-any min-w-0 flex-1">{t("counter.forGroup", { name: d.groupName ?? "" })}</span>
                  <button type="button" onClick={() => update(detachGroup)} className="btn-quiet tap text-sm">{t("remove")}</button>
                </p>
              )}
            </>
          )}

          {busy && (
            <div className="card mt-4 p-4" role="status" aria-live="polite">
              <div className="mx-auto max-w-[220px]" aria-hidden="true"><Printer busy /></div>
              <p className="mt-2 text-center font-semibold">
                {printing === "asking" ? t("gemini.reading") : printing === "warm" ? t("counter.warm") : t("counter.reading")}
                {band && band.of > 1 ? ` · ${t("counter.part", { done: band.done, of: band.of })}` : ""}
              </p>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--line)]">
                {printing === "asking" ? (
                  <m.div className="h-full w-1/3 rounded-full bg-[var(--green)]" initial={{ x: "-100%" }} animate={calm ? { x: "100%" } : { x: ["-100%", "300%"] }} transition={calm ? { duration: 0 } : { duration: 1.4, repeat: Infinity, ease: "easeInOut" }} />
                ) : (
                  <m.div className="h-full origin-left rounded-full bg-[var(--green)]" animate={{ scaleX: printing === "warm" ? Math.max(0.04, progress) : band ? band.done / band.of : 0.05 }} transition={{ duration: 0.2 }} />
                )}
              </div>
              {printing === "asking" && <button type="button" onClick={stopGemini} className="btn btn-quiet mx-auto mt-1 flex">{t("gemini.stop")}</button>}
            </div>
          )}

          {showBill && (
            <section aria-label={t("counter.billLabel")} className="kot torn-bottom mt-4 rounded-t-lg px-4 pt-4 shadow-md">
              <label className="block text-sm font-semibold" htmlFor="kp-rest">{t("counter.restaurant")}</label>
              <input id="kp-rest" value={d.restaurant} onChange={(e) => update((x) => ({ ...x, restaurant: e.target.value.slice(0, 60) }))} placeholder={t("counter.restaurantPh")} className="mt-1 w-full border-b-2 border-dashed border-[#1B1A1766] bg-transparent py-2 text-lg font-semibold outline-none placeholder:font-normal placeholder:text-[#5a5346]" />
              {byGemini && <p className="mt-2 text-sm font-semibold text-[#176b6b]">{t("gemini.tag")}</p>}
              {!lines.length && !busy && <p className="py-4 text-[#5a5346]">{t("counter.empty")}</p>}
              <ul className="mt-2 divide-y divide-dashed divide-[#1B1A1740]">
                <AnimatePresence initial={false}>
                  {lines.map((it, i) =>
                    i < visible ? (
                      <m.li key={it.id} initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} className={dupId === it.id ? "dup-pulse" : undefined}>
                        <button type="button" onClick={() => setEditing(it.id)} aria-label={t("line.editAria", { name: it.name })} className="flex min-h-11 w-full items-baseline gap-2 py-2 text-left">
                          <span className="wrap-any min-w-0 flex-1">{it.qty > 1 ? `${it.qty} x ` : null}{it.name}</span>
                          {meta.current.get(it.id)?.low && <span className="shrink-0 rounded bg-[var(--haldi)] px-1.5 text-xs font-bold text-[#1B1A17]">{t("counter.check")}</span>}
                          <Money p={it.amount} className="num shrink-0" />
                        </button>
                        {dupId === it.id && <p className="pb-2 text-sm font-semibold text-[#8c1818]">{t("counter.dup")}</p>}
                      </m.li>
                    ) : null,
                  )}
                </AnimatePresence>
              </ul>
              <button type="button" onClick={() => setEditing(null)} className="btn-quiet tap -ml-2 mt-1 text-[15px]">{t("line.add")}</button>
              {d.charges.length > 0 && (
                <div className="mt-2 border-t border-dashed border-[#1B1A1766] pt-2">
                  <p className="text-sm font-semibold">{t("counter.taxes")}</p>
                  <ul className="mt-1">
                    {d.charges.map((c) => (
                      <li key={c.id} className="flex items-baseline justify-between gap-3 py-1 text-[15px]">
                        <span className="wrap-any min-w-0">{c.label || t(`kind.${c.kind}` as "kind.other")}</span>
                        <Money p={bill.chargeAmounts[c.id] ?? 0} sign className="num shrink-0" />
                      </li>
                    ))}
                  </ul>
                  <p className="text-sm text-[#5a5346]">{t("counter.taxesLater")}</p>
                </div>
              )}
              <div className="mt-3 border-t border-dashed border-[#1B1A1766] pt-3">
                <label htmlFor="gt" className="block text-sm font-semibold">{t("counter.total")}</label>
                <div className="mt-1 flex items-center gap-2">
                  <span className="text-lg" aria-hidden="true">₹</span>
                  <input id="gt" inputMode="decimal" value={gt ?? (d.printedTotal != null ? (d.printedTotal / 100).toFixed(2) : "")} onChange={(e) => { setGt(e.target.value); setGtErr(false); }} onBlur={(e) => saveTotal(e.target.value)} onKeyDown={(e) => e.key === "Enter" && saveTotal((e.target as HTMLInputElement).value)}
                    placeholder={t("counter.totalPh")} aria-invalid={gtErr} aria-describedby="gt-hint" className="num w-full max-w-[12rem] border-b-2 border-[#1B1A17] bg-transparent py-1.5 text-lg outline-none placeholder:text-[#5a5346]" />
                </div>
                <p id="gt-hint" className={`mt-1 text-sm ${gtErr ? "font-semibold text-[#8c1818]" : "text-[#5a5346]"}`}>{gtErr ? t("counter.totalBad") : t("counter.totalHint")}</p>
              </div>
              {d.printedTotal != null && lines.length > 0 && !busy && (
                gap === 0 ? (
                  <p role="status" className="mt-3 rounded-lg bg-[#e3f1e6] px-3 py-2 font-semibold text-[#14532d]">{t("counter.match", { total: `₹${rupees(d.printedTotal)}` })}{rounded ? ` (${t("charges.roundoff")} ${rounded > 0 ? "+" : "−"}₹${rupees(Math.abs(rounded))})` : ""}</p>
                ) : (
                  <div role="status" className="mt-3 rounded-lg bg-[#fff0c2] px-3 py-2 text-[#4d3a00]">
                    <p>{gap > 0 ? t("counter.short", { sum: `₹${rupees(lineSum)}`, total: `₹${rupees(d.printedTotal)}`, gap: `₹${rupees(gap)}` }) : t("counter.over", { sum: `₹${rupees(lineSum)}`, total: `₹${rupees(d.printedTotal)}`, gap: `₹${rupees(-gap)}` })}</p>
                    {gap > 0 && (
                      <button type="button" onClick={() => { const id = uid(); update((x) => ({ ...x, items: [...x.items, { id, name: t("counter.missingLine"), qty: 1, amount: gap, kind: "food" }] })); setEditing(id); }} className="btn btn-secondary btn-sm mt-2 border-[#4d3a00] bg-transparent text-[#4d3a00]">
                        {t("counter.addMissing", { gap: `₹${rupees(gap)}` })}
                      </button>
                    )}
                  </div>
                )
              )}
              {hindiHint && !busy && lastScan.current && (
                <button type="button" onClick={() => scan(lastScan.current!.file, "eng+hin")} className="btn btn-secondary mt-3 w-full border-[#1B1A17] bg-transparent text-[#1B1A17]">{t("counter.hindiAsk")}</button>
              )}
              {askable && (
                <button type="button" onClick={() => setAskSheet(true)} className="btn btn-secondary mt-3 w-full border-[#176b6b] bg-transparent text-[#176b6b]">{t("counter.askGemini")}</button>
              )}
            </section>
          )}
          {err && <p role="alert" className="notice notice-error mt-3 font-semibold">{err}</p>}
          {d.items.length > 0 && (
            <BottomBar>
              {canUndo && <button type="button" onClick={undo} className="btn btn-secondary">{t("undo")}</button>}
              <button type="button" aria-disabled={!d.items.length || busy} onClick={goTable} className="btn btn-primary flex-1 text-lg">
                {d.items.length ? t("counter.next") : t("counter.needLines")}
              </button>
            </BottomBar>
          )}
        </div>

        <aside className="min-w-0">
          {typing && (
            <section className="card mt-4 p-4 lg:mt-14">
              <label htmlFor="qt" className="block text-lg font-bold">{t("type.title")}</label>
              <p id="qt-hint" className="mt-0.5 text-[15px] text-[var(--muted)]">{t("type.hint")}</p>
              <textarea id="qt" ref={quickRef} value={quick} aria-describedby="qt-hint" onChange={(e) => { setQuick(e.target.value); setUnread([]); }}
                onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); addQuick(); } }}
                rows={4} placeholder={t("type.placeholder")} autoComplete="off" className="field mt-2 font-[inherit]" />
              {sugg.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5" aria-label={t("type.suggest")}>
                  {sugg.map((n) => (
                    <button key={n} type="button" onClick={() => pick(n)} className="chip chip-plain">{n}</button>
                  ))}
                </div>
              )}
              {(previewN > 0 || preview.total != null) && (
                <ul className="mt-2 space-y-0.5 text-[15px]" aria-label={t("type.preview")}>
                  {preview.lines.map((p, i) => (
                    <li key={`${i}-${p.name}`} className="flex justify-between gap-3"><span className="wrap-any min-w-0">{p.qty > 1 ? `${p.qty} x ` : ""}{p.name}</span><Money p={p.amount} className="num shrink-0" /></li>
                  ))}
                  {preview.charges.map((c, i) => (
                    <li key={`c${i}`} className="flex justify-between gap-3 text-[var(--muted)]"><span className="wrap-any min-w-0">{c.label}</span>{c.amount == null ? <span className="num shrink-0">{(c.percentBp ?? 0) / 100}%</span> : <Money p={c.amount} sign className="num shrink-0" />}</li>
                  ))}
                  {preview.total != null && <li className="flex justify-between gap-3 border-t border-[var(--line)] pt-0.5 font-semibold"><span>{t("counter.total")}</span><Money p={preview.total} className="num shrink-0" /></li>}
                </ul>
              )}
              {unread.length > 0 && <p role="alert" className="notice notice-warn mt-2 text-[15px]">{t("type.unread", { lines: unread.join(", ") })}</p>}
              <button type="button" onClick={addQuick} disabled={!previewN && preview.total == null} className="btn btn-primary mt-3 w-full">{previewN > 1 ? t("type.addN", { n: previewN }) : t("type.add")}</button>
            </section>
          )}
          {!typing && !empty && !demo && <HowItWorks gemini={reader} className="mt-4 hidden lg:mt-14 lg:block" />}
          {empty && <HowItWorks gemini={reader} className="mt-8 lg:mt-14" />}
          {install && !demo && (
            <div className="card mt-4 p-4" role="note">
              <p className="font-bold">{t("install.title")}</p>
              <p className="text-[15px] text-[var(--muted)]">{t("install.body")}</p>
              <div className="mt-2 flex gap-2">
                <button type="button" className="btn btn-primary btn-sm" onClick={async () => { await install.prompt().catch(() => {}); setInstall(null); }}>{t("install.yes")}</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => { try { localStorage.setItem("kp_install_no", "1"); } catch {} setInstall(null); }}>{t("install.no")}</button>
              </div>
            </div>
          )}
        </aside>
      </div>

      <AnimatePresence>
        {editing !== undefined && (
          <LineSheet key={editing ?? "new"} d={d} id={editing} crop={editing ? meta.current.get(editing)?.crop : undefined}
            onClose={() => setEditing(undefined)}
            onSaved={() => {
              const mt = editing ? meta.current.get(editing) : undefined;
              if (editing && mt?.low) meta.current.set(editing, { ...mt, low: false });
              bump((n) => n + 1);
            }}
            onDeleted={(name) => snack.show(t("line.removed", { name }), undo)}
            update={update} />
        )}
      </AnimatePresence>
      <AnimatePresence>{askSheet && <GeminiSheet key="gemini" onYes={askGemini} onNo={() => setAskSheet(false)} />}</AnimatePresence>
      {snack.node}
    </main>
  );
}

function CameraIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" className="shrink-0">
      <path d="M2.5 6.5a1.5 1.5 0 0 1 1.5-1.5h2.2l1.3-2h5l1.3 2H16a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <circle cx="10" cy="10.3" r="3" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

/** Three plain steps, so a first-time visitor knows what happens after the photo. */
function HowItWorks({ className = "", gemini = false }: { className?: string; gemini?: boolean }) {
  const { t } = usePrefs();
  const steps = [
    { k: "how.1", s: gemini ? "how.1bGemini" : "how.1b" },
    { k: "how.2", s: "how.2b" },
    { k: "how.3", s: "how.3b" },
  ] as const;
  return (
    <section aria-labelledby="kp-how" className={className}>
      <h2 id="kp-how" className="text-lg font-bold">{t("how.title")}</h2>
      <ol className="mt-3 space-y-3">
        {steps.map((st, i) => (
          <li key={st.k} className="flex gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--chip-on)] font-bold text-[var(--chip-on-text)]">{i + 1}</span>
            <span className="min-w-0">
              <span className="block font-semibold leading-snug">{t(st.k)}</span>
              <span className="block text-[15px] leading-snug text-[var(--muted)]">{t(st.s)}</span>
            </span>
          </li>
        ))}
      </ol>
      <TableArt className="mt-10 hidden w-full max-w-md md:block" />
    </section>
  );
}

/** Decoration for wide screens only: the bill on the table and what each of four friends pays, from the sample. */
function TableArt({ className = "" }: { className?: string }) {
  const seats = [
    { x: 64, y: 54, l: "A", amt: "₹99" },
    { x: 336, y: 54, l: "Z", amt: "₹517" },
    { x: 64, y: 148, l: "K", amt: "₹616" },
    { x: 336, y: 148, l: "T", amt: "₹451" },
  ];
  return (
    <svg viewBox="0 0 400 230" className={className} aria-hidden="true" focusable="false">
      <rect x="8" y="12" width="384" height="206" rx="28" strokeWidth="1.5" style={{ fill: "var(--surface)", stroke: "var(--line)" }} />
      {seats.map((p, i) => (
        <line key={`l${i}`} x1={p.x < 200 ? p.x + 24 : p.x - 24} y1={p.y} x2={p.x < 200 ? 150 : 250} y2={p.y < 100 ? 80 : 140} strokeWidth="1.5" strokeDasharray="4 5" style={{ stroke: "var(--line-strong)" }} />
      ))}
      <path d="M150 34h100v148l-8.3 6-8.4-6-8.3 6-8.4-6-8.3 6-8.3-6-8.4 6-8.3-6-8.4 6-8.3-6-8.3 6-8.4-6z" fill="#fffaf0" stroke="#1B1A17" strokeWidth="1.5" strokeLinejoin="round" />
      <rect x="166" y="50" width="68" height="7" rx="3.5" fill="#A61E1E" />
      {[70, 86, 102, 118].map((y, i) => (
        <g key={y}>
          <rect x="166" y={y} width={[40, 32, 44, 28][i]} height="5" rx="2.5" fill="#5F6B70" opacity="0.55" />
          <rect x="220" y={y} width="14" height="5" rx="2.5" fill="#5F6B70" opacity="0.55" />
        </g>
      ))}
      <line x1="166" y1="138" x2="234" y2="138" stroke="#1B1A17" strokeWidth="1" strokeDasharray="3 3" />
      <rect x="166" y="148" width="30" height="7" rx="3.5" fill="#1B1A17" />
      <rect x="212" y="148" width="22" height="7" rx="3.5" fill="#1B1A17" />
      {seats.map((p, i) => {
        const c = ink(i + 1);
        return (
          <g key={p.l}>
            <circle cx={p.x} cy={p.y} r="22" style={{ fill: c.badge }} />
            <text x={p.x} y={p.y + 7} textAnchor="middle" fontSize="20" fontWeight="700" style={{ fill: c.on }}>{p.l}</text>
            <text x={p.x} y={p.y + 44} textAnchor="middle" fontSize="16" fontWeight="600" style={{ fill: "var(--text)" }}>{p.amt}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** The one question before a photo leaves the phone, with where it goes said plainly. "No" is where focus lands. */
function GeminiSheet({ onYes, onNo }: { onYes: () => void; onNo: () => void }) {
  const { t } = usePrefs();
  return (
    <Sheet title={t("gemini.title")} onClose={onNo}>
      <p className="mt-2 leading-snug">{t("gemini.body")}</p>
      <p className="mt-2 text-[15px] text-[var(--muted)]">{t("gemini.kept")}</p>
      <div className="mt-5 grid gap-2 sm:grid-cols-2">
        <button type="button" data-autofocus onClick={onNo} className="btn btn-secondary">{t("gemini.no")}</button>
        <button type="button" onClick={onYes} className="btn btn-primary">{t("gemini.yes")}</button>
      </div>
    </Sheet>
  );
}

/**
 * One line of the bill: its name, how many, and the amount for the whole line. Delete is here, and asks what to do
 * with a tax that was only on this dish.
 */
function LineSheet({ d, id, crop, onClose, onSaved, onDeleted, update }: { d: Draft; id: string | null; crop?: string; onClose: () => void; onSaved: () => void; onDeleted: (name: string) => void; update: (fn: (d: Draft) => Draft) => void }) {
  const { t } = usePrefs();
  const it = id ? d.items.find((i) => i.id === id) : undefined;
  const [name, setName] = useState(it?.name ?? "");
  const [amt, setAmt] = useState(it ? (it.amount / 100).toFixed(2) : "");
  const [qty, setQty] = useState(it?.qty ?? 1);
  const [err, setErr] = useState("");
  const [orphan, setOrphan] = useState<string[] | null>(null);
  if (id && !it) return null;
  const save = () => {
    const p = toPaise(amt);
    if (!name.trim()) return setErr(t("line.needName"));
    if (p == null) return setErr(t("line.badAmount"));
    // the same ceiling the bill is sent with, said here instead of at the last step
    if (p > 100_000_000) return setErr(t("err.tooBig"));
    if (it) update((x) => ({ ...x, items: x.items.map((i) => (i.id === it.id ? { ...i, name: name.trim().slice(0, 60), qty, amount: p } : i)) }));
    else update((x) => ({ ...x, items: [...x.items, { id: uid(), name: name.trim().slice(0, 60), qty, amount: p, kind: classify(name) }] }));
    onSaved();
    onClose();
  };
  const remove = (charges: "keep" | "drop" | "whole") => {
    if (!it) return;
    update((x) => {
      const { next, emptied } = deleteLine(x, it.id);
      if (charges === "drop") next.charges = next.charges.filter((c) => !emptied.includes(c.id));
      if (charges === "whole") next.charges = next.charges.map((c) => (emptied.includes(c.id) ? { ...c, scope: null } : c));
      return next;
    });
    onDeleted(it.name);
    onClose();
  };
  const tryDelete = () => {
    if (!it) return;
    const emptied = deleteLine(d, it.id).emptied;
    if (emptied.length) setOrphan(emptied);
    else remove("keep");
  };
  const orphanCharges = (orphan ?? []).map((cid) => d.charges.find((c) => c.id === cid)).filter((c): c is Charge => !!c);
  const orphanNames = orphanCharges.map((c) => c.label || c.kind.toUpperCase()).join(", ");
  const bill = computeBill({ members: d.members, items: d.items, charges: d.charges, claims: [], printedTotal: null });
  const orphanAmount = orphanCharges.reduce((a, c) => a + (bill.chargeAmounts[c.id] ?? 0), 0);
  return (
    <Sheet title={it ? t("line.title") : t("line.new")} onClose={onClose}>
      {crop && (
        <figure className="mt-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={crop} alt={t("counter.photoLineAlt", { name: it?.name ?? "" })} className="w-full rounded-md border border-[var(--line)] bg-white" />
          <figcaption className="mt-1 text-sm text-[var(--muted)]">{t("counter.photoLine")}</figcaption>
        </figure>
      )}
      <label className="mt-3 block font-semibold" htmlFor="ln-name">{t("line.name")}</label>
      <input id="ln-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="field mt-1" autoComplete="off" />
      <div className="mt-3 grid grid-cols-[auto_1fr] items-end gap-4">
        <div>
          <span className="block font-semibold" id="ln-qty">{t("line.qty")}</span>
          <div className="mt-1 flex items-center gap-1" role="group" aria-labelledby="ln-qty">
            <button type="button" aria-label={t("line.less")} disabled={qty <= 1} className="btn btn-secondary w-12 px-0 text-xl" onClick={() => setQty((q) => Math.max(1, q - 1))}>−</button>
            <span className="num w-9 text-center text-lg font-semibold" aria-live="polite">{qty}</span>
            <button type="button" aria-label={t("line.more")} disabled={qty >= 99} className="btn btn-secondary w-12 px-0 text-xl" onClick={() => setQty((q) => Math.min(99, q + 1))}>+</button>
          </div>
        </div>
        <div className="min-w-0">
          <label className="block font-semibold" htmlFor="ln-amt">{t("line.amount")}</label>
          <div className="relative mt-1">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true">₹</span>
            <input id="ln-amt" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} className="field num pl-7" placeholder="0.00" />
          </div>
        </div>
      </div>
      <p className="mt-1 text-sm text-[var(--muted)]">{t("line.amountHint")}</p>
      {err && <p role="alert" className="mt-2 font-semibold text-[var(--error)]">{err}</p>}
      <div className="mt-5 flex flex-wrap gap-2">
        {it && <button type="button" onClick={tryDelete} className="btn btn-danger">{t("line.delete")}</button>}
        <button type="button" onClick={save} className="btn btn-primary flex-1">{t("save")}</button>
      </div>
      <AnimatePresence>
        {orphan && it && (
          <Sheet title={t("line.orphanTitle", { name: it.name })} onClose={() => setOrphan(null)} labelledBy="kp-orphan">
            <p className="mt-2">{t("line.orphanBody", { name: it.name, charge: orphanNames, amount: `₹${rupees(orphanAmount)}` })}</p>
            <div className="mt-5 grid gap-2">
              <button type="button" onClick={() => remove("whole")} className="btn btn-primary">{t("line.orphanWhole", { charge: orphanNames })}</button>
              <button type="button" onClick={() => remove("drop")} className="btn btn-secondary">{t("line.orphanDrop", { charge: orphanNames })}</button>
              <button type="button" data-autofocus onClick={() => setOrphan(null)} className="btn btn-quiet">{t("cancel")}</button>
            </div>
          </Sheet>
        )}
      </AnimatePresence>
    </Sheet>
  );
}

function CounterSkeleton() {
  return (
    <main className="mx-auto max-w-xl px-4 pt-14" aria-busy="true">
      <div className="ph h-10 w-3/4" />
      <div className="ph mt-3 h-5 w-1/2" />
      <div className="ph mt-8 h-12 w-full" />
      <div className="mt-2 grid grid-cols-2 gap-2"><div className="ph h-12" /><div className="ph h-12" /></div>
    </main>
  );
}
