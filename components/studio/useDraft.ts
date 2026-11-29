"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { DEMO_ID, DEMO_V, clearOldDemos, demoDraft, loadDraft, newDraft, onDraftSaved, saveDraft, type Draft } from "@/lib/draft";

/** Old sample drafts are swept once per visit, whichever page the visit starts on. */
let swept = false;

/** The draft id from the address bar. Offline, the service worker serves one cached shell for every id. */
function idFromPath(fallback: string) {
  if (typeof window === "undefined") return fallback;
  const m = window.location.pathname.match(/^\/bill\/([^/]+)/);
  return m ? decodeURIComponent(m[1]) : fallback;
}

/**
 * The bill being split, with its own undo and redo. `mode`: "new" starts a fresh bill (the home page), "demo"
 * starts the sample bill afresh, "load" reads the bill with this id from the phone. A bill that is not on this
 * phone (a link opened elsewhere) comes back as `missing`, and nothing is created under its id.
 */
export function useDraft(localId: string | null, mode: "new" | "demo" | "load", seed?: (d: Draft) => Draft) {
  // the sample bill is filled in on the first render, so its lines arrive with the page instead of after the scripts
  const [d, setD] = useState<Draft | null>(() => (mode === "new" ? newDraft() : mode === "demo" ? (seed ? seed(demoDraft()) : demoDraft()) : null));
  const [missing, setMissing] = useState(false);
  const [depth, setDepth] = useState({ back: 0, fwd: 0 });
  const hist = useRef<Draft[]>([]);
  const fut = useRef<Draft[]>([]);
  const sync = () => setDepth({ back: hist.current.length, fwd: fut.current.length });

  useEffect(() => {
    if (!swept) {
      swept = true;
      clearOldDemos().catch(() => {});
    }
    if (mode === "demo" && d) saveDraft(d).catch(() => {});
    if (mode !== "load" || !localId) return;
    const id = idFromPath(localId);
    // every address of the sample bill opens the sample, fresh: old "demo-xxxx" links, a link copied from the
    // sample onto another phone, and an older sample still saved on this one
    if (id.startsWith("demo-")) {
      window.location.replace("/demo");
      return;
    }
    let live = true;
    loadDraft(id)
      .then((x) => {
        if (!live) return;
        if (id === DEMO_ID && (!x || x.demoV !== DEMO_V)) return window.location.replace("/demo");
        if (x) setD(x);
        else setMissing(true);
      })
      .catch(() => live && setMissing(true));
    return () => {
      live = false;
    };
    // the demo is saved once, as it was first drawn
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localId, mode]);

  // the same bill changed in another tab: take its copy, so neither tab quietly overwrites the other
  const id = d?.id;
  useEffect(() => {
    if (!id) return;
    return onDraftSaved((savedId) => {
      if (savedId !== id) return;
      loadDraft(id)
        .then((x) => {
          if (!x) return;
          hist.current = [];
          fut.current = [];
          sync();
          setD(x);
        })
        .catch(() => {});
    });
  }, [id]);

  const update = useCallback((fn: (d: Draft) => Draft) => {
    setD((prev) => {
      if (!prev) return prev;
      hist.current = [...hist.current.slice(-29), prev];
      fut.current = [];
      const next = fn(structuredClone(prev));
      saveDraft(next).catch(() => {});
      return next;
    });
    setTimeout(sync, 0);
  }, []);
  /** A change that does not get its own undo step (the lines of one scan arriving band by band). */
  const replace = useCallback((fn: (d: Draft) => Draft) => {
    setD((prev) => {
      if (!prev) return prev;
      const next = fn(structuredClone(prev));
      saveDraft(next).catch(() => {});
      return next;
    });
  }, []);
  /** Mark the point an undo should return to, before a series of replace() calls. */
  const checkpoint = useCallback((snapshot: Draft) => {
    hist.current = [...hist.current.slice(-29), snapshot];
    fut.current = [];
    setTimeout(sync, 0);
  }, []);
  const undo = useCallback(() => {
    setD((cur) => {
      const p = hist.current.pop();
      if (!p || !cur) return cur;
      fut.current.push(cur);
      saveDraft(p).catch(() => {});
      return p;
    });
    setTimeout(sync, 0);
  }, []);
  const redo = useCallback(() => {
    setD((cur) => {
      const n = fut.current.pop();
      if (!n || !cur) return cur;
      hist.current.push(cur);
      saveDraft(n).catch(() => {});
      return n;
    });
    setTimeout(sync, 0);
  }, []);
  /** Start over from a fresh copy (the demo's "Reset sample bill"), with no history. */
  const reset = useCallback((next: Draft) => {
    hist.current = [];
    fut.current = [];
    sync();
    setD(next);
    saveDraft(next).catch(() => {});
  }, []);
  return { d, missing, update, replace, checkpoint, undo, redo, reset, canUndo: depth.back > 0, canRedo: depth.fwd > 0 };
}
