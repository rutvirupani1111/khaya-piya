import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Room } from "@/components/Room";
import { Money } from "@/components/art";
import { loadRoom, resolveActor, toSnapshot } from "@/lib/server/room";
import { DEV_COOKIE, hostCookie } from "@/lib/server/security";

export const dynamic = "force-dynamic";

/** One read of the room per request, shared by the link preview text and the page. */
const roomFor = cache((code: string) => (/^[0-9A-HJKMNP-TV-Z]{7}$/.test(code) ? loadRoom(null, code) : Promise.resolve(null)));

export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const room = await roomFor((await params).code.toUpperCase()).catch(() => null);
  const s = room && room.snapshot.status !== "closed" ? room.snapshot : null;
  const host = s ? s.payeeName?.trim() || s.members.find((m) => m.id === s.hostMemberId)?.name || "Host" : "";
  // what WhatsApp prints under the preview card: who paid, and what to do, in the words the table uses
  const description = s ? `${s.restaurant || "Bill"}: ${host} ne bill bhara. Apna hissa dekh aur UPI se bhej.` : "KhayaPiya: bill baanto, apna hissa dekho, UPI se bhejo.";
  return {
    robots: { index: false, follow: false },
    referrer: "no-referrer",
    title: s ? `${s.restaurant || "Bill"} · KhayaPiya` : "KhayaPiya bill",
    description,
    openGraph: { title: s ? `${s.restaurant || "Bill"} ka hisaab` : "KhayaPiya", description },
  };
}

export default async function Page({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ as?: string }> }) {
  const code = (await params).code.toUpperCase();
  if (!/^[0-9A-HJKMNP-TV-Z]{7}$/.test(code)) notFound();
  const room = await roomFor(code);
  if (!room) notFound();
  const c = await cookies();
  // "Dost ke phone jaisa dekho": the host previews the folder exactly as a friend who has not joined sees it
  const preview = (await searchParams).as === "guest";
  const actor = preview ? { isHost: false, memberId: null } : await resolveActor(null, room, c.get(hostCookie(code))?.value, c.get(DEV_COOKIE)?.value || "none");
  const snap = toSnapshot(room, actor);
  const me = actor.memberId;
  return (
    <>
      <noscript>
        <style>{`.kp-folder{display:none}`}</style>
        <main style={{ padding: 16, maxWidth: 560, margin: "0 auto" }}>
          <h1 className="display" style={{ fontSize: 28 }}>{snap.restaurant || "Bill"}</h1>
          {!me && !preview && (
            <form method="post" action={`/api/r/${code}/form`}>
              <input type="hidden" name="action" value="join" />
              <label>Tera naam? <input name="name" maxLength={24} required className="kot" style={{ minHeight: 44 }} /></label>
              <button type="submit" style={{ minHeight: 44, marginLeft: 8 }}>Andar aao</button>
            </form>
          )}
          <ul>
            {snap.items.map((it) => {
              const mine = snap.claims.some((cl) => cl.itemId === it.id && cl.memberId === me);
              return (
                <li key={it.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "6px 0" }}>
                  <span className="mono">{it.name}</span>
                  <Money p={it.amount} />
                  {me && (
                    <form method="post" action={`/api/r/${code}/form`}>
                      <input type="hidden" name="action" value={mine ? "unclaim" : "claim"} />
                      <input type="hidden" name="itemId" value={it.id} />
                      <button type="submit" style={{ minHeight: 44 }}>{mine ? "Mera nahi" : "Maine khaya"}</button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
          {me && (
            <>
              <p>Tera hissa: <Money p={snap.bill.perMember[me]?.total ?? 0} /></p>
              <form method="post" action={`/api/r/${code}/form`}>
                <input type="hidden" name="action" value="sent" />
                <button type="submit" style={{ minHeight: 44 }}>Bhej diya</button>
              </form>
            </>
          )}
        </main>
      </noscript>
      <Room initial={snap} preview={preview} />
    </>
  );
}
