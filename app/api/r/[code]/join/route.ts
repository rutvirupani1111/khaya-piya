import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { deviceToken, joinGate, joinRoom, setDeviceCookie, toSnapshot } from "@/lib/server/room";
import { badOrigin, fail, hostCookie, readJson, tooMany, waitWords } from "@/lib/server/security";

export const runtime = "nodejs";
const Body = z.object({ name: z.string().trim().min(1).max(24), seat: z.string().uuid().nullable().optional() });

export async function POST(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  if (badOrigin(req)) return fail("bad_origin", 403);
  const code = (await ctx.params).code.toUpperCase();
  if (!/^[0-9A-HJKMNP-TV-Z]{7}$/.test(code)) return fail("Ye room nahi mila.", 404);
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await readJson(req));
  } catch {
    return fail("Naam 1 se 24 akshar ka ho.");
  }
  const dev = deviceToken(req);
  // a phone that already has a seat gets it back without touching the budget; only new seats are counted
  const r = await joinRoom(code, dev.tok, req.cookies.get(hostCookie(code))?.value, body.name, body.seat ?? null, joinGate(code, dev.tok));
  if ("error" in r) {
    if (r.error === "slow") return tooMany(r.wait, `Is phone se bahut seats li ja chuki hain. ${waitWords(r.wait)} baad try karo.`);
    if (r.error === "full") return fail("Room bhar gaya: 20 log baith chuke hain. Galla wale se seat khali karwao.", 409);
    if (r.error === "closed") return fail("Ye room band ho chuka hai.", 409);
    return fail("Ye room nahi mila.", 404);
  }
  const res = NextResponse.json({ ...toSnapshot(r.room, r.actor), memberId: r.actor.memberId, devToken: dev.tok }, { headers: { "Cache-Control": "no-store" } });
  setDeviceCookie(res, dev.tok);
  return res;
}
