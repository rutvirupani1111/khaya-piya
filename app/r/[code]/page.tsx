import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Room } from "@/components/Room";
import { Money } from "@/components/art";
import { rupees } from "@/lib/money";
import { loadRoom, resolveActor, toSnapshot } from "@/lib/server/room";
import { serverLang } from "@/lib/server/lang";
import { DEV_COOKIE, hostCookie } from "@/lib/server/security";

export const dynamic = "force-dynamic";

/** One read of the room per request, shared by the link preview text and the page. */
const roomFor = cache((code: string) => (/^[0-9A-HJKMNP-TV-Z]{7}$/.test(code) ? loadRoom(null, code) : Promise.resolve(null)));

export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const room = await roomFor((await params).code.toUpperCase()).catch(() => null);
  const s = room && room.snapshot.status !== "closed" ? room.snapshot : null;
  const host = s ? s.payeeName?.trim() || "your friend" : "";
  const place = s?.restaurant || "the restaurant";
  const total = s ? s.printedTotal : null;
  // what WhatsApp prints under the link: who paid, what to do, and a plain "Sample bill" first on a demo
  const description = s
    ? `${s.isDemo ? "Sample bill, no real money. " : ""}${host} paid${total != null ? ` ₹${rupees(total)}` : ""} at ${place}. Open to see your share and pay by UPI.`
    : "Split a restaurant bill with friends and pay your exact share by UPI.";
  const title = s ? `${s.isDemo ? "Sample bill: " : ""}${s.restaurant || "Bill"} · KhayaPiya` : room ? "Bill closed · KhayaPiya" : "Bill not found · KhayaPiya";
  return {
    robots: { index: false, follow: false },
    referrer: "no-referrer",
    title,
    description,
    openGraph: { title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function Page({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ as?: string }> }) {
  const code = (await params).code.toUpperCase();
  if (!/^[0-9A-HJKMNP-TV-Z]{7}$/.test(code)) notFound();
  const room = await roomFor(code);
  if (!room) notFound();
  const c = await cookies();
  const { t } = await serverLang();
  // the host can preview the page exactly as a friend who has not joined sees it
  const preview = (await searchParams).as === "guest";
  const actor = preview ? { isHost: false, memberId: null } : await resolveActor(null, room, c.get(hostCookie(code))?.value, c.get(DEV_COOKIE)?.value || "none");
  const snap = toSnapshot(room, actor);
  const me = actor.memberId;
  return (
    <>
      <noscript>
        <main style={{ padding: 16, maxWidth: 560, margin: "0 auto" }}>
          <h1 style={{ fontSize: 26, fontWeight: 700 }}>{snap.restaurant || "KhayaPiya"}</h1>
          {!me && !preview && (
            <form method="post" action={`/api/r/${code}/form`}>
              <input type="hidden" name="action" value="join" />
              <label>{t("guest.yourName")} <input name="name" maxLength={24} required className="field" style={{ minHeight: 44 }} /></label>
              <button type="submit" className="btn btn-primary" style={{ marginTop: 8 }}>{t("guest.join")}</button>
            </form>
          )}
          <ul>
            {snap.items.map((it) => {
              const mine = snap.claims.some((cl) => cl.itemId === it.id && cl.memberId === me);
              return (
                <li key={it.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "6px 0" }}>
                  <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", fontWeight: mine ? 700 : 400 }}>{it.qty > 1 ? `${it.qty} x ` : ""}{it.name}</span>
                  <Money p={it.amount} className="num" />
                  {me && (
                    <form method="post" action={`/api/r/${code}/form`}>
                      <input type="hidden" name="action" value={mine ? "unclaim" : "claim"} />
                      <input type="hidden" name="itemId" value={it.id} />
                      {/* a plain page without scripts: the button says what it does, the bold name says it is yours */}
                      <button type="submit" className="btn btn-secondary btn-sm">{mine ? t("guest.noJsUntick") : t("guest.noJsTick")}</button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
          {me && (
            <>
              <p>{t("guest.yourShare")} <Money p={snap.bill.perMember[me]?.total ?? 0} /></p>
              {!snap.isDemo && (
                <form method="post" action={`/api/r/${code}/form`}>
                  <input type="hidden" name="action" value="sent" />
                  <button type="submit" className="btn btn-primary">{t("pay.didSend")}</button>
                </form>
              )}
            </>
          )}
        </main>
      </noscript>
      <Room initial={snap} preview={preview} />
    </>
  );
}
