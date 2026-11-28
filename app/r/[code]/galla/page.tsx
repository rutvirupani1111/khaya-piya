import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Money } from "@/components/art";
import { sql } from "@/lib/db";
import { billOf } from "@/lib/room/ops";
import { loadRoom } from "@/lib/server/room";
import { sha256 } from "@/lib/server/security";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false }, title: "KhayaPiya: galla lo?" };

/**
 * Where a "Galla doosre phone pe" link lands. Opening it changes nothing (a chat app's link preview opens it too);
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
  const host = s.payeeName?.trim() || s.members.find((m) => m.id === s.hostMemberId)?.name || "Host";
  const total = billOf(s).computedTotal;
  return (
    <main className="mx-auto grid min-h-dvh max-w-xl place-items-center px-4 py-8">
      <section className="leather stitch relative w-full max-w-sm rounded-md px-6 pb-7 pt-8 text-center text-[#F6EED9] shadow-2xl">
        <p className="mono text-xs uppercase tracking-widest opacity-70">Room {code.slice(0, 3)} {code.slice(3)}</p>
        <p className="display foil mt-1 text-3xl">{s.restaurant || "KhayaPiya"}</p>
        <p className="mt-2 text-sm opacity-85">{host} ne bill bhara · <Money p={total} /></p>
        {/* a brass galla drawer, slid half open */}
        <svg width="120" height="70" viewBox="0 0 120 70" className="mx-auto mt-5" aria-hidden="true">
          <rect x="6" y="8" width="108" height="40" rx="4" fill="#5b3b22" stroke="#1B1A17" strokeWidth="2" />
          <rect x="14" y="30" width="92" height="32" rx="3" fill="#8a5a34" stroke="#1B1A17" strokeWidth="2" />
          <rect x="48" y="40" width="24" height="7" rx="3.5" fill="#C9A24A" stroke="#1B1A17" strokeWidth="1.5" />
          <circle cx="32" cy="24" r="7" fill="#B87333" stroke="#1B1A17" strokeWidth="1.5" />
          <circle cx="46" cy="22" r="6" fill="#C9A24A" stroke="#1B1A17" strokeWidth="1.5" />
          <circle cx="86" cy="24" r="7" fill="#B87333" stroke="#1B1A17" strokeWidth="1.5" />
        </svg>
        {live ? (
          <>
            <h1 className="display mt-4 text-4xl text-[var(--haldi)]">Galla is phone pe lo?</h1>
            <p className="hand mt-2 text-lg leading-snug">Haan dabate hi Mila aur Nahi aaya yahan se hoga. Pehle wale phone se galla chala jayega. UPI ID aur sabke hisse wahi rahenge.</p>
            <form method="post" action={`/api/r/${code}/handover/take`} className="mt-5">
              <input type="hidden" name="k" value={key} />
              <button type="submit" className="tap press w-full rounded-full bg-[var(--haldi)] px-6 text-lg font-semibold text-[#1B1A17]">Haan, galla is phone pe lo</button>
            </form>
            <a href={`/r/${code}`} className="tap mt-2 inline-grid place-items-center text-sm underline underline-offset-4">Nahi, sirf bill dekhna hai</a>
          </>
        ) : (
          <>
            <h1 className="display mt-4 text-3xl text-[var(--haldi)]">Ye galla link chal chuka</h1>
            <p className="hand mt-2 text-lg leading-snug">Link 10 minute aur ek hi baar ke liye hota hai. Galla wale phone se naya link maango.</p>
            <a href={`/r/${code}`} className="tap press mt-5 inline-grid w-full place-items-center rounded-full border-2 border-[var(--haldi)] px-6 font-semibold">Bill dekho</a>
          </>
        )}
      </section>
    </main>
  );
}
