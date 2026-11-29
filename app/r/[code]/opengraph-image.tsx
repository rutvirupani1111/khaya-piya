import { ImageResponse } from "next/og";
import { loadRoom } from "@/lib/server/room";

// The link preview a friend sees in WhatsApp: a thermal receipt on the chalkboard.
// It never shows per-person amounts or the UPI ID, only the restaurant, who paid and how many items.
export const runtime = "nodejs";
export const alt = "KhayaPiya: see your share of the bill";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const clean = (s: string, n: number) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, n);

/** The eatery's own letters for the card: just the glyphs this card uses, fetched from Google Fonts as TTF. */
async function font(family: string, text: string): Promise<ArrayBuffer | null> {
  try {
    const css = await (await fetch(`https://fonts.googleapis.com/css2?family=${family}&text=${encodeURIComponent(text)}`)).text();
    const url = css.match(/src: url\((.+?)\) format\('(opentype|truetype)'\)/)?.[1];
    return url ? await (await fetch(url)).arrayBuffer() : null;
  } catch {
    return null;
  }
}

export default async function Image({ params }: { params: Promise<{ code: string }> }) {
  const code = (await params).code.toUpperCase();
  const room = /^[0-9A-HJKMNP-TV-Z]{7}$/.test(code) ? await loadRoom(null, code).catch(() => null) : null;
  const s = room && room.snapshot.status !== "closed" ? room.snapshot : null;
  const live = s !== null;
  const restaurant = s ? clean(s.restaurant || "Bill", 30).toUpperCase() : "KHAYAPIYA";
  // the payee's own name, never the draft's placeholder seat ("You", or "Main" in older bills)
  const seat = s?.members.find((m) => m.id === s.hostMemberId)?.name ?? "";
  const host = s ? clean(s.payeeName?.trim() || (/^(main|you)$/i.test(seat.trim()) ? "" : seat) || "Your friend", 22) : "";
  const count = s ? s.items.length : 0;
  const line = live ? `${host} paid. See your share and pay by UPI.` : "Split the bill. Everyone pays their share by UPI.";
  const foot = live ? `${count} ${count === 1 ? "item" : "items"}` : "khaya-piya.vercel.app";
  const room7 = live ? `ROOM ${code.slice(0, 3)} ${code.slice(3)}` : "";
  const stamp = s?.isDemo ? "SAMPLE BILL" : "UPI";

  const [rozha, mukta] = await Promise.all([
    font("Rozha+One", `KhayaPiya${restaurant}${stamp}`),
    font("Mukta:wght@600", `Split the bill, pay by UPI, to the paisa.${line}${foot}${room7}0123456789`),
  ]);
  const fonts = [
    ...(rozha ? [{ name: "Rozha", data: rozha, weight: 400 as const, style: "normal" as const }] : []),
    ...(mukta ? [{ name: "Mukta", data: mukta, weight: 600 as const, style: "normal" as const }] : []),
  ];
  const display = rozha ? "Rozha" : "serif";
  const hand = mukta ? "Mukta" : "sans-serif";

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#21352b", position: "relative" }}>
        <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 120, background: "linear-gradient(180deg, #8a5a34, #5b3b22)", display: "flex" }} />
        <div style={{ position: "absolute", left: 60, top: 50, display: "flex", color: "#F4B400", fontSize: 64, fontFamily: display }}>KhayaPiya</div>
        <div style={{ position: "absolute", left: 62, top: 140, display: "flex", flexDirection: "column", color: "#f1ecdf", fontSize: 30, lineHeight: 1.3, opacity: 0.85, fontFamily: hand }}>
          <span>Split the bill,</span>
          <span>pay by UPI,</span>
          <span>to the paisa.</span>
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            position: "relative",
            width: 560,
            marginLeft: 380,
            marginTop: 40,
            padding: "40px 44px 48px",
            background: "#f6eed9",
            color: "#1b1a17",
            transform: "rotate(-3deg)",
            boxShadow: "0 30px 60px rgba(0,0,0,.45)",
            borderRadius: 6,
          }}
        >
          {/* the UPI stamp sits up on the chit's corner, clear of the room code */}
          <div style={{ position: "absolute", right: -22, top: -26, display: "flex", padding: "2px 16px", border: "5px solid #a61e1e", color: "#a61e1e", background: "rgba(246,238,217,.9)", fontSize: 34, fontFamily: display, borderRadius: 10, transform: "rotate(9deg)", opacity: 0.9 }}>
            {stamp}
          </div>
          <div style={{ display: "flex", justifyContent: "center", fontSize: 34, letterSpacing: 2, fontFamily: display }}>{restaurant}</div>
          <div style={{ display: "flex", marginTop: 16, borderTop: "3px dashed rgba(27,26,23,.35)" }} />
          <div style={{ display: "flex", marginTop: 24, fontSize: 46, lineHeight: 1.15, fontFamily: hand }}>{line}</div>
          <div style={{ display: "flex", marginTop: 24, borderTop: "3px dashed rgba(27,26,23,.35)" }} />
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 18, fontSize: 26, opacity: 0.8, fontFamily: hand }}>
            <span>{foot}</span>
            <span>{room7}</span>
          </div>
        </div>
      </div>
    ),
    // with no font fetched (offline build, Google down) the card still renders in the default face
    fonts.length ? { ...size, fonts } : size,
  );
}
