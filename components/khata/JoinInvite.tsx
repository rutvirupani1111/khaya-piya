"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/client";
import { usePrefs } from "../Prefs";
import { PersonBadge, firstGrapheme } from "../ui";

/** Signed in with an invite link: pick the name already written for you in the group, or join as yourself. */
export function JoinInvite({ code, seats, me }: { code: string; seats: { id: string; name: string; seat: number }[]; me: string }) {
  const { t } = usePrefs();
  const router = useRouter();
  const guess = seats.find((s) => s.name.trim().toLowerCase() === me.trim().toLowerCase())?.id ?? null;
  const [pick, setPick] = useState<string | null>(guess);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const join = async () => {
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ id: string }>("/api/groups/join", "POST", { code, personId: pick });
      router.push(`/khata/${r.id}`);
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const options = [...seats.map((s) => ({ id: s.id as string | null, label: s.name, seat: s.seat })), { id: null, label: t("khata.newName", { name: me }), seat: seats.length + 1 }];
  return (
    <section className="card mt-4 p-4">
      <h2 className="text-xl font-bold">{t("khata.whoAreYou")}</h2>
      {seats.length > 0 && <p className="mt-1 text-[var(--muted)]">{t("khata.pickOrNew")}</p>}
      <div className="mt-3 grid gap-2" role="radiogroup" aria-label={t("khata.whoAreYou")}>
        {options.map((o) => (
          <button key={o.id ?? "new"} type="button" role="radio" aria-checked={pick === o.id} onClick={() => setPick(o.id)} className={`btn btn-secondary w-full justify-start gap-3 text-left ${pick === o.id ? "border-[var(--primary)] ring-2 ring-[var(--primary)]" : ""}`}>
            <PersonBadge seat={o.seat} label={firstGrapheme(o.id ? o.label : me)} size={28} />
            <span className="wrap-any min-w-0 flex-1">{o.label}</span>
          </button>
        ))}
      </div>
      {err && <p role="alert" className="notice notice-error mt-3">{err}</p>}
      <button type="button" disabled={busy} onClick={join} className="btn btn-primary mt-4 w-full text-lg">{busy ? t("khata.joining") : t("khata.joinBtn")}</button>
    </section>
  );
}
