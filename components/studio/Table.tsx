"use client";
// Step 2: who had what. One row per dish with a name button for each person; tap the people who had it.
import { AnimatePresence } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { allocate, computeBill } from "@/lib/money";
import { splitUnits } from "@/lib/money/check";
import { isPlaceholder, kvGet, uid, type Draft } from "@/lib/draft";
import { Money } from "../art";
import { Tiffin, tiffinInk } from "../khata/art";
import { usePrefs } from "../Prefs";
import { AppHeader, BottomBar, Confirm, DemoGuide, MissingDraft, PersonBadge, Sheet, StepHeader, badgesFor, useSnack } from "../ui";
import { detachGroup, fetchGroup, seatsFromGroup, type GroupLite } from "./Counter";
import { useDraft } from "./useDraft";

interface GroupRef { id: string; name: string; kind: string; people: number }

/** "1/3", "2/3": a share of a dish as people say it. */
function frac(w: number, of: number) {
  if (w === of) return "";
  const g = (a: number, b: number): number => (b ? g(b, a % b) : a);
  const k = g(w, of);
  return `${w / k}/${of / k}`;
}

export function Table({ localId }: { localId: string }) {
  const { t, calm } = usePrefs();
  const router = useRouter();
  const { d, missing, update, undo, canUndo } = useDraft(localId, "load");
  const [friend, setFriend] = useState("");
  const [uneven, setUneven] = useState<string | null>(null);
  const [person, setPerson] = useState<string | null>(null);
  const [groups, setGroups] = useState<GroupRef[] | null>(null);
  const [groupSheet, setGroupSheet] = useState(false);
  const [canContacts, setCanContacts] = useState(false);
  const [askHost, setAskHost] = useState(false);
  const [hostName, setHostName] = useState("");
  const named = useRef(false);
  const rows = useRef(new Map<string, HTMLElement>());
  const snack = useSnack();

  const [meName, setMeName] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    fetch("/api/me", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { user: { name?: string } | null; groups?: GroupRef[] }) => {
        if (j.user && j.groups?.length) setGroups(j.groups);
        setMeName(j.user?.name?.trim() || null);
      })
      .catch(() => setMeName(null));
    setCanContacts("contacts" in navigator && "ContactsManager" in window);
  }, []);
  // seat 1 is the person splitting the bill: take their account name or the name from their last room, else ask
  useEffect(() => {
    if (!d || d.demo || named.current || meName === undefined) return;
    named.current = true;
    if (!isPlaceholder(d.members[0]?.name)) return;
    (async () => {
      const saved = await kvGet<{ payee?: string }>("host").catch(() => undefined);
      const known = (meName || saved?.payee || "").trim().slice(0, 24);
      if (known) update((x) => ({ ...x, members: x.members.map((mm, i) => (i === 0 ? { ...mm, name: known } : mm)) }));
      else setAskHost(true);
    })();
  }, [d, meName, update]);

  const bill = useMemo(() => (d ? computeBill({ members: d.members, items: d.items, charges: d.charges, claims: d.claims, printedTotal: d.printedTotal }) : null), [d]);
  if (missing) return <MissingDraft />;
  if (!d || !bill) return <TableSkeleton />;

  const badges = badgesFor(d.members);
  const nameOf = (id: string) => {
    const mm = d.members.find((x) => x.id === id);
    if (!mm) return "";
    return isPlaceholder(mm.name) ? t("you") : mm.name;
  };
  const toggle = (itemId: string, memberId: string) =>
    update((x) => {
      const has = x.claims.some((c) => c.itemId === itemId && c.memberId === memberId);
      x.claims = has ? x.claims.filter((c) => !(c.itemId === itemId && c.memberId === memberId)) : [...x.claims, { itemId, memberId, weight: 1 }];
      return x;
    });
  const everyone = (itemId: string, on: boolean) =>
    update((x) => ({ ...x, claims: [...x.claims.filter((c) => c.itemId !== itemId), ...(on ? x.members.map((mm) => ({ itemId, memberId: mm.id, weight: 1 })) : [])] }));
  const addFriend = () => {
    const n = friend.trim().slice(0, 24);
    if (!n || d.members.length >= 20) return;
    update((x) => ({ ...x, members: [...x.members, { id: uid(), seat: Math.max(0, ...x.members.map((mm) => mm.seat)) + 1, name: n }] }));
    setFriend("");
  };
  const fromContacts = async () => {
    try {
      const nav = navigator as Navigator & { contacts?: { select: (props: string[], opts?: { multiple?: boolean }) => Promise<{ name?: string[] }[]> } };
      const picked = (await nav.contacts?.select(["name"], { multiple: true })) ?? [];
      const names = picked.map((c) => (c.name?.[0] ?? "").trim().slice(0, 24)).filter(Boolean);
      if (names.length) update((x) => ({ ...x, members: [...x.members, ...names.slice(0, 20 - x.members.length).map((n, i) => ({ id: uid(), seat: Math.max(0, ...x.members.map((mm) => mm.seat)) + 1 + i, name: n }))] }));
    } catch {}
  };
  const left = bill.unclaimed.length;
  const goNext = () => {
    if (left) {
      const first = bill.unclaimed[0];
      const el = rows.current.get(first);
      el?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" });
      el?.querySelector<HTMLButtonElement>("button[aria-pressed]")?.focus({ preventScroll: true });
      return;
    }
    router.push(`/bill/${d.id}/charges`);
  };
  // the sample bill starts again from /demo, which always opens it fresh
  const resetDemo = () => router.replace("/demo");

  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-36 lg:max-w-6xl lg:pb-16">
      <AppHeader />
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:items-start lg:gap-10">
        <div className="min-w-0">
          <StepHeader step={2} back={`/bill/${d.id}/edit`} backLabel={t("back.bill")} />
          {d.demo && <DemoGuide at={2} done={left === 0} onReset={resetDemo} />}
          <h1 className="display mt-4 text-3xl">{t("table.title")}</h1>
          <p className="mt-1 text-[var(--muted)]">{t("table.pick")}</p>

          {askHost && isPlaceholder(d.members[0]?.name) && (
            <form onSubmit={(e) => { e.preventDefault(); const n = hostName.trim().slice(0, 24); if (!n) return; update((x) => ({ ...x, members: x.members.map((mm, i) => (i === 0 ? { ...mm, name: n } : mm)) })); setAskHost(false); }} className="card mt-3 p-3">
              <label htmlFor="kp-host" className="block font-semibold">{t("table.hostAsk")}</label>
              <div className="mt-2 flex gap-2">
                <input id="kp-host" value={hostName} maxLength={24} onChange={(e) => setHostName(e.target.value)} autoComplete="given-name" className="field min-w-0 flex-1" />
                <button type="submit" disabled={!hostName.trim()} className="btn btn-primary shrink-0">{t("save")}</button>
              </div>
            </form>
          )}

          {/* running totals where the dishes are being given out; the full list with Add sits below (beside, on a laptop) */}
          <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[15px] lg:hidden" aria-label={t("table.people")}>
            {d.members.map((mm) => (
              <li key={mm.id} className="flex min-w-0 max-w-full items-center gap-1.5">
                <PersonBadge seat={mm.seat} label={badges[mm.id]} size={22} />
                <span className="wrap-any min-w-0" title={mm.name}>{nameOf(mm.id)}</span>
                <Money p={bill.perMember[mm.id]?.total ?? 0} className="num shrink-0 font-semibold" />
              </li>
            ))}
          </ul>
          <ul className="mt-4 space-y-3" aria-label={t("table.dishes")}>
            {d.items.map((it, idx) => {
              const cl = d.claims.filter((c) => c.itemId === it.id);
              const W = cl.reduce((a, c) => a + c.weight, 0);
              const all = d.members.length > 1 && d.members.every((mm) => cl.some((c) => c.memberId === mm.id));
              const un = cl.length === 0;
              const firstOpen = d.demo && bill.unclaimed[0] === it.id;
              const evenly = cl.every((c) => c.weight === cl[0]?.weight);
              const who = un
                ? t("table.nobody")
                : cl.length === 1
                  ? nameOf(cl[0].memberId)
                  : evenly
                    ? t("table.sharedEven", { n: cl.length, f: frac(1, cl.length) })
                    : cl.map((c) => `${nameOf(c.memberId)} ${frac(c.weight, W)}`).join(", ");
              return (
                <li key={it.id} ref={(el) => { if (el) rows.current.set(it.id, el); else rows.current.delete(it.id); }} className={`card scroll-mt-24 p-3 ${un ? "border-l-4 border-l-[var(--warn-line)]" : ""} ${firstOpen ? "guide-next" : ""}`}>
                  <div className="flex items-baseline justify-between gap-3">
                    <h2 className="wrap-any min-w-0 font-semibold leading-snug" id={`dish-${idx}`}>{it.qty > 1 ? `${it.qty} x ` : ""}{it.name}</h2>
                    <Money p={it.amount} className="num shrink-0 font-semibold" />
                  </div>
                  <p className={`mt-0.5 text-[15px] ${un ? "font-semibold text-[var(--warn-text)]" : "text-[var(--muted)]"}`}>{who}</p>
                  <div className="mt-2 flex flex-wrap gap-2" role="group" aria-labelledby={`dish-${idx}`}>
                    {d.members.map((mm) => {
                      const on = cl.some((c) => c.memberId === mm.id);
                      return (
                        <button key={mm.id} type="button" aria-pressed={on} onClick={() => toggle(it.id, mm.id)} className="chip">
                          <PersonBadge seat={mm.seat} label={badges[mm.id]} size={28} />
                          <span className="wrap-any clamp-2 min-w-0">{nameOf(mm.id)}</span>
                        </button>
                      );
                    })}
                    {d.members.length > 1 && (
                      <button type="button" aria-pressed={all} onClick={() => everyone(it.id, !all)} className="chip chip-plain">{t("table.everyone")}</button>
                    )}
                  </div>
                  {(cl.length > 1 || it.qty > 1) && (
                    <div className="mt-1 flex flex-wrap gap-x-2">
                      {cl.length > 1 && <button type="button" onClick={() => setUneven(it.id)} className="btn-quiet tap text-[15px]">{t("table.uneven")}</button>}
                      {it.qty > 1 && it.qty <= 20 && (
                        <button type="button" onClick={() => { update((x) => splitUnits(x, it.id, Array.from({ length: it.qty - 1 }, () => uid())) ?? x); snack.show(t("table.splitDone", { n: it.qty, name: it.name }), undo); }} className="btn-quiet tap text-[15px]">
                          {t("table.units", { n: it.qty })}
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        <aside className="min-w-0 lg:sticky lg:top-4">
          <section className="card mt-5 p-3 lg:mt-10" aria-labelledby="kp-people">
            <div className="flex items-baseline justify-between gap-2">
              <h2 id="kp-people" className="text-lg font-bold">{t("table.people")}</h2>
              <span className="text-sm text-[var(--muted)]">{t("table.soFar")}</span>
            </div>
            <ul className="mt-2 divide-y divide-[var(--line)]">
              {d.members.map((mm, i) => (
                <li key={mm.id}>
                  <button type="button" onClick={() => setPerson(mm.id)} className="flex min-h-12 w-full items-center gap-2 py-1.5 text-left" aria-label={t("table.editPerson", { name: nameOf(mm.id) })}>
                    <PersonBadge seat={mm.seat} label={badges[mm.id]} />
                    <span className="wrap-any clamp-2 min-w-0 flex-1 font-semibold" title={mm.name}>{nameOf(mm.id)}{i === 0 && !isPlaceholder(mm.name) ? <span className="font-normal text-[var(--muted)]"> ({t("you.lower")})</span> : null}</span>
                    <Money p={bill.perMember[mm.id]?.total ?? 0} className="num shrink-0" />
                  </button>
                </li>
              ))}
            </ul>
            {d.members.length < 20 && (
              <form onSubmit={(e) => { e.preventDefault(); addFriend(); }} className="mt-2 flex gap-2">
                <label htmlFor="kp-friend" className="sr-only">{t("table.friendName")}</label>
                <input id="kp-friend" value={friend} maxLength={24} onChange={(e) => setFriend(e.target.value)} placeholder={t("table.friendName")} autoComplete="off" className="field min-w-0 flex-1" />
                <button type="submit" disabled={!friend.trim()} className="btn btn-secondary shrink-0">{t("table.addFriend")}</button>
              </form>
            )}
            {friend.length >= 20 && <p className="mt-1 text-sm text-[var(--muted)]">{t("table.nameLimit", { n: 24 - friend.length })}</p>}
            <div className="mt-1 flex flex-wrap gap-x-3">
              {canContacts && <button type="button" onClick={fromContacts} className="btn-quiet tap text-[15px]">{t("table.contacts")}</button>}
              {groups && !d.demo && <button type="button" onClick={() => setGroupSheet(true)} className="btn-quiet tap text-[15px]">{t("table.fromGroup")}</button>}
            </div>
            {d.groupId && (
              <p className="mt-2 flex items-center gap-2 text-[15px]">
                <Tiffin n={tiffinInk(d.groupId)} size={20} />
                <span className="wrap-any min-w-0 flex-1">{t("counter.forGroup", { name: d.groupName ?? "" })}</span>
                <button type="button" onClick={() => update(detachGroup)} className="btn-quiet tap text-sm">{t("remove")}</button>
              </p>
            )}
          </section>
          <p className="mt-3 text-[15px] text-[var(--muted)]">{t("table.taxNote")}</p>
          <BottomBar>
            {canUndo && <button type="button" onClick={undo} className="btn btn-secondary">{t("undo")}</button>}
            <button type="button" aria-disabled={left > 0} onClick={goNext} className={`btn btn-primary flex-1 text-lg ${d.demo && left === 0 ? "guide-next" : ""}`}>
              {left ? t(left === 1 ? "table.leftOne" : "table.left", { n: left }) : t("table.next")}
            </button>
          </BottomBar>
        </aside>
      </div>

      <AnimatePresence>{uneven && <UnevenSheet key={uneven} d={d} itemId={uneven} nameOf={nameOf} onClose={() => setUneven(null)} update={update} />}</AnimatePresence>
      <AnimatePresence>
        {person && (
          <PersonSheet key={person} d={d} memberId={person} nameOf={nameOf} onClose={() => setPerson(null)}
            onRemove={(name) => { update((x) => ({ ...x, members: x.members.filter((mm) => mm.id !== person).map((mm, i) => ({ ...mm, seat: i + 1 })), claims: x.claims.filter((c) => c.memberId !== person) })); snack.show(t("table.personRemoved", { name }), undo); }}
            onRename={(name) => update((x) => ({ ...x, members: x.members.map((mm) => (mm.id === person ? { ...mm, name } : mm)) }))} />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {groupSheet && groups && (
          <GroupSheet groups={groups} onClose={() => setGroupSheet(false)} onPick={(g, onlyLast) => { update((x) => seatsFromGroup(x, g, onlyLast)); setGroupSheet(false); }} />
        )}
      </AnimatePresence>
      {snack.node}
    </main>
  );
}

/** Uneven shares of one dish: each person gets a number of shares, and the amounts follow, to the paisa. */
function UnevenSheet({ d, itemId, nameOf, onClose, update }: { d: Draft; itemId: string; nameOf: (id: string) => string; onClose: () => void; update: (fn: (d: Draft) => Draft) => void }) {
  const { t } = usePrefs();
  const cl = d.claims.filter((c) => c.itemId === itemId);
  const it = d.items.find((i) => i.id === itemId);
  if (!it) return null;
  const seat = (id: string) => d.members.find((x) => x.id === id)?.seat ?? 99;
  // the same split the bill uses, so the preview never differs from the charge by a paisa
  const { shares } = allocate(it.amount, cl.map((c) => c.weight), cl.map((c) => seat(c.memberId)));
  const set = (memberId: string, w: number) => update((x) => ({ ...x, claims: x.claims.map((c) => (c.itemId === itemId && c.memberId === memberId ? { ...c, weight: Math.max(1, Math.min(12, w)) } : c)) }));
  const equal = () => update((x) => ({ ...x, claims: x.claims.map((c) => (c.itemId === itemId ? { ...c, weight: 1 } : c)) }));
  return (
    <Sheet title={<>{t("uneven.title", { name: it.name })} <Money p={it.amount} className="num font-normal text-[var(--muted)]" /></>} onClose={onClose}>
      <p className="mt-1 text-[15px] text-[var(--muted)]">{t("uneven.hint")}</p>
      <ul className="mt-3 divide-y divide-[var(--line)]">
        {cl.map((c, k) => (
          <li key={c.memberId} className="flex items-center gap-3 py-2">
            <span className="wrap-any clamp-2 min-w-0 flex-1 font-semibold">{nameOf(c.memberId)}</span>
            <Money p={shares[k]} className="num shrink-0 text-[var(--muted)]" />
            <span className="flex shrink-0 items-center gap-1" role="group" aria-label={t("uneven.sharesOf", { name: nameOf(c.memberId) })}>
              <button type="button" aria-label={t("uneven.less", { name: nameOf(c.memberId) })} disabled={c.weight <= 1} className="btn btn-secondary w-11 px-0 text-xl" onClick={() => set(c.memberId, c.weight - 1)}>−</button>
              <span className="num w-7 text-center font-semibold" aria-live="polite">{c.weight}</span>
              <button type="button" aria-label={t("uneven.more", { name: nameOf(c.memberId) })} disabled={c.weight >= 12} className="btn btn-secondary w-11 px-0 text-xl" onClick={() => set(c.memberId, c.weight + 1)}>+</button>
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={equal} className="btn btn-secondary flex-1">{t("uneven.equal")}</button>
        <button type="button" data-autofocus onClick={onClose} className="btn btn-primary flex-1">{t("done")}</button>
      </div>
    </Sheet>
  );
}

/** Rename a person, or take them off the bill (their dishes go back to "not given yet"). */
function PersonSheet({ d, memberId, nameOf, onClose, onRemove, onRename }: { d: Draft; memberId: string; nameOf: (id: string) => string; onClose: () => void; onRemove: (name: string) => void; onRename: (name: string) => void }) {
  const { t } = usePrefs();
  const mm = d.members.find((x) => x.id === memberId);
  const [name, setName] = useState(mm && !isPlaceholder(mm.name) ? mm.name : "");
  const [sure, setSure] = useState(false);
  if (!mm) return null;
  const first = d.members[0]?.id === memberId;
  const had = d.claims.filter((c) => c.memberId === memberId).length;
  return (
    <Sheet title={nameOf(memberId)} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); const n = name.trim().slice(0, 24); if (n) { onRename(n); onClose(); } }}>
        <label htmlFor="kp-pname" className="mt-3 block font-semibold">{first ? t("table.yourName") : t("person.name")}</label>
        <input id="kp-pname" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} className="field mt-1" />
        <p className="mt-1 text-sm text-[var(--muted)]">{t("person.limit", { n: 24 - name.length })}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          {!first && <button type="button" onClick={() => setSure(true)} className="btn btn-danger">{t("person.remove")}</button>}
          <button type="submit" disabled={!name.trim()} className="btn btn-primary flex-1">{t("save")}</button>
        </div>
      </form>
      <AnimatePresence>
        {sure && (
          <Confirm title={t("person.removeQ", { name: nameOf(memberId) })} body={had ? t("person.removeBody", { n: had }) : undefined} yes={t("person.removeYes")} onYes={() => { onRemove(nameOf(memberId)); onClose(); }} onClose={() => setSure(false)} />
        )}
      </AnimatePresence>
    </Sheet>
  );
}

/** Add the people of one of your groups; "Same as last time" is just the people on its last bill. */
function GroupSheet({ groups, onClose, onPick }: { groups: GroupRef[]; onClose: () => void; onPick: (g: GroupLite, onlyLast: boolean) => void }) {
  const { t } = usePrefs();
  const [loading, setLoading] = useState<string | null>(null);
  const [g, setG] = useState<GroupLite | null>(null);
  const [err, setErr] = useState("");
  const choose = async (id: string) => {
    setLoading(id);
    setErr("");
    try {
      const x = await fetchGroup(id);
      if (!x) throw new Error("gone");
      if (!x.entries.some((e) => e.kind === "bill")) return onPick(x, false);
      setG(x);
    } catch {
      setErr(t("group.loadFail"));
    }
    setLoading(null);
  };
  const last = g?.entries.find((e) => e.kind === "bill");
  const lastNames = g && last ? g.people.filter((p) => p.id === g.me || last.shares.some((x) => x.personId === p.id)).map((p) => p.name) : [];
  return (
    <Sheet title={g ? g.name : t("table.fromGroup")} onClose={onClose}>
      {!g ? (
        <ul className="mt-3 grid gap-2">
          {groups.map((x) => (
            <li key={x.id}>
              <button type="button" disabled={!!loading} onClick={() => choose(x.id)} className="btn btn-secondary w-full justify-between">
                <span className="wrap-any min-w-0 text-left">{x.name}</span>
                <span className="shrink-0 font-normal text-[var(--muted)]">{loading === x.id ? t("loading") : t("group.people", { n: x.people })}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="mt-3 grid gap-2">
          <button type="button" onClick={() => onPick(g, true)} className="btn btn-secondary h-auto flex-col items-start py-2 text-left">
            <span>{t("group.lastTime")}</span>
            <span className="wrap-any font-normal text-[var(--muted)]">{lastNames.join(", ")}</span>
          </button>
          <button type="button" onClick={() => onPick(g, false)} className="btn btn-secondary h-auto flex-col items-start py-2 text-left">
            <span>{t("group.everyone", { n: g.people.length })}</span>
            <span className="wrap-any font-normal text-[var(--muted)]">{g.people.map((p) => p.name).join(", ")}</span>
          </button>
        </div>
      )}
      {err && <p role="alert" className="mt-2 font-semibold text-[var(--error)]">{err}</p>}
      <p className="mt-3 text-sm text-[var(--muted)]">{t("group.writes")}</p>
    </Sheet>
  );
}

function TableSkeleton() {
  return (
    <main className="mx-auto max-w-xl px-4 pt-16" aria-busy="true">
      <div className="ph h-9 w-56" />
      <div className="ph mt-2 h-5 w-72" />
      {[0, 1, 2].map((i) => <div key={i} className="ph mt-4 h-28 w-full" />)}
    </main>
  );
}

