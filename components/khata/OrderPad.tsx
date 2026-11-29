"use client";
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/client";
import { usePrefs } from "../Prefs";

/** Passkey sign-up and sign-in. Nothing here is required to split a bill. */
export function OrderPad({ next = "/khata", compact = false }: { next?: string; compact?: boolean }) {
  const { t } = usePrefs();
  const router = useRouter();
  const [tab, setTab] = useState<"new" | "back">("new");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState(true);
  const [stamped, setStamped] = useState(false);
  useEffect(() => setOk(browserSupportsWebAuthn()), []);

  const finish = () => {
    setStamped(true);
    setTimeout(() => {
      router.replace(next);
      router.refresh();
    }, 520);
  };
  const explain = (e: unknown) => {
    const n = (e as { name?: string })?.name;
    if (n === "NotAllowedError" || n === "AbortError") return t("login.stopped");
    if (n === "InvalidStateError") return t("login.exists");
    if (e instanceof ApiError) return e.message;
    return t("login.failed");
  };
  const create = async () => {
    if (!name.trim()) return setErr(t("err.needName"));
    setBusy(true);
    setErr("");
    try {
      const options = await api<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/api/auth/passkey/register/options", "POST", { name: name.trim() });
      const resp = await startRegistration({ optionsJSON: options });
      await api("/api/auth/passkey/register/verify", "POST", resp);
      finish();
    } catch (e) {
      setErr(explain(e));
      setBusy(false);
    }
  };
  const signin = async () => {
    setBusy(true);
    setErr("");
    try {
      const options = await api<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("/api/auth/passkey/login/options", "POST", {});
      const resp = await startAuthentication({ optionsJSON: options });
      await api("/api/auth/passkey/login/verify", "POST", resp);
      finish();
    } catch (e) {
      setErr(explain(e));
      setBusy(false);
    }
  };

  return (
    <section className={`card mx-auto w-full max-w-md p-4 ${compact ? "" : "mt-4"}`}>
      <div role="tablist" aria-label={t("login.title")} className="grid grid-cols-2 gap-1 rounded-[12px] border-[1.5px] border-[var(--line-strong)] p-1">
        {(["new", "back"] as const).map((k) => (
          <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => { setTab(k); setErr(""); }} className={`tap rounded-[9px] font-semibold ${tab === k ? "bg-[var(--chip-on)] text-[var(--chip-on-text)]" : ""}`}>
            {k === "new" ? t("login.new") : t("login.back")}
          </button>
        ))}
      </div>
      {tab === "new" ? (
        <div className="mt-4">
          <label htmlFor="kp-name" className="block font-semibold">{t("login.name")}</label>
          <input id="kp-name" value={name} maxLength={40} autoComplete="nickname" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()} className="field mt-1" />
          <button type="button" disabled={busy || !ok || stamped} onClick={create} className="btn btn-primary mt-4 w-full text-lg">{busy ? t("login.wait") : t("login.create")}</button>
        </div>
      ) : (
        <div className="mt-4">
          <p className="leading-snug">{t("login.samePhone")}</p>
          <button type="button" disabled={busy || !ok || stamped} onClick={signin} className="btn btn-primary mt-4 w-full text-lg">{busy ? t("login.wait") : t("login.signin")}</button>
        </div>
      )}
      {!ok && <p role="alert" className="notice notice-error mt-3 font-semibold">{t("login.noSupport")}</p>}
      {err && <p role="alert" className="notice notice-error mt-3 font-semibold">{err}</p>}
      <p className="mt-4 text-[15px] text-[var(--muted)]">{t("login.what")}</p>
    </section>
  );
}
