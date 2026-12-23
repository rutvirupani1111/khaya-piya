import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { deviceToken, joinGate, joinRoom, setDeviceCookie, toSnapshot } from "@/lib/server/room";
import { badOrigin, cleanText, fail, failK, hostCookie, readJson, tooMany } from "@/lib/server/security";

export const runtime = "nodejs";
const Body = z.object({ name: z.string().trim().min(1).max(24), seat: z.string().uuid().nullable().optional() });

export async function POST(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  if (badOrigin(req)) return fail("bad_origin", 403);
  const code = (await ctx.params).code.toUpperCase();
  if (!/^[0-9A-HJKMNP-TV-Z]{7}$/.test(code)) return failK("err.roomNotFound", 404);
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await readJson(req));
  } catch {
    return failK("err.name");
  }
  const name = cleanText(body.name);
  if (!name) return failK("err.name");
  const dev = deviceToken(req);
  // a phone that already has a seat gets it back without touching the budget; only new seats are counted
  const r = await joinRoom(code, dev.tok, req.cookies.get(hostCookie(code))?.value, name, body.seat ?? null, joinGate(code, dev.tok));
  if ("error" in r) {
    if (r.error === "slow") return tooMany(r.wait);
    if (r.error === "full") return failK("err.roomFull", 409);
    if (r.error === "closed") return failK("err.roomClosed", 409);
    return failK("err.roomNotFound", 404);
  }
  const res = NextResponse.json({ ...toSnapshot(r.room, r.actor), memberId: r.actor.memberId, devToken: dev.tok }, { headers: { "Cache-Control": "no-store" } });
  setDeviceCookie(res, dev.tok);
  return res;
}
