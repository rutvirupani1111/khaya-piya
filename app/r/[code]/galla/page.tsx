import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { sql } from "@/lib/db";
import { billOf } from "@/lib/room/ops";
import { loadRoom } from "@/lib/server/room";
import { sha256 } from "@/lib/server/security";
import { serverLang } from "@/lib/server/lang";
import { rupees } from "@/lib/money";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false }, title: "Take over this bill · KhayaPiya" };

/**
 * Where a "Move to another phone" link lands. Opening it changes nothing (a chat app's link preview opens it too);
 * the swap happens only when this phone presses the button, which posts the key once.
 */
export default async function Page({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ k?: string }> }) {
  const code = (await params).code.toUpperCase();
  if (!/^[0-9A-HJKMNP-TV-Z]{7}$/.test(code)) notFound();
  const room = await loadRoom(null, code);
  if (!room) notFound();
  const key = (await searchParams).k ?? "";
  const shaped = /^[A-Za-z0-9_-]{30,40}$/.test(key);
  // read-only look: is the key still good? The real check runs again, inside the swap
  const live = shaped
    ? (await sql<{ ok: boolean }>(`select (host_key_hash = $2 and host_key_expires > now() and status <> 'closed') as ok from rooms where code = $1`, [code, sha256(key)]))[0]?.ok === true
    : false;
  const s = room.snapshot;
  const { t } = await serverLang();
  const host = s.payeeName?.trim() || s.members.find((m) => m.id === s.hostMemberId)?.name || "";
  const total = s.printedTotal ?? billOf(s).computedTotal;
  return (
    <main className="mx-auto grid min-h-dvh max-w-xl place-items-center px-4 py-8">
      <section className="card w-full p-6">
        <p className="display text-2xl">KhayaPiya</p>
        <p className="mt-3 text-[var(--muted)]">{s.restaurant || t("host.yourBill")} · {t("galla.paidBy", { name: host, total: `₹${rupees(total)}` })}</p>
        {live ? (
          <>
            <h1 className="mt-2 text-2xl font-bold">{t("galla.title")}</h1>
            <p className="mt-2">{t("galla.body")}</p>
            <form method="post" action={`/api/r/${code}/handover/take`} className="mt-5">
              <input type="hidden" name="k" value={key} />
              <button type="submit" className="btn btn-primary w-full">{t("galla.yes")}</button>
            </form>
            <a href={`/r/${code}`} className="btn btn-quiet mt-2 w-full">{t("galla.no")}</a>
          </>
        ) : (
          <>
            <h1 className="mt-2 text-2xl font-bold">{t("galla.used")}</h1>
            <p className="mt-2">{t("galla.usedBody")}</p>
            <a href={`/r/${code}`} className="btn btn-secondary mt-5 w-full">{t("galla.see")}</a>
          </>
        )}
      </section>
    </main>
  );
}
