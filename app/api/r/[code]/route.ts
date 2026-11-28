import { NextResponse, type NextRequest } from "next/server";
import { deviceToken, loadRoom, resolveActor, toSnapshot } from "@/lib/server/room";
import { fail, hostCookie, ipHash, limited, tooMany } from "@/lib/server/security";
import { actorTag, type Actor } from "@/lib/room/ops";

export const runtime = "nodejs";

export async function GET(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  const { code } = await ctx.params;
  const c = code.toUpperCase();
  const room = /^[0-9A-HJKMNP-TV-Z]{7}$/.test(c) ? await loadRoom(null, c) : null;
  if (!room) {
    const wait = await limited(`room:miss:ip:${ipHash(req).toString("hex")}`, 30, 60);
    if (wait) return tooMany(wait);
    return fail("Ye room nahi mila. Link check karo.", 404);
  }
  const dev = deviceToken(req);
  const actor: Actor = req.nextUrl.searchParams.get("as") === "guest" ? { isHost: false, memberId: null } : await resolveActor(null, room, req.cookies.get(hostCookie(c))?.value, dev.tok);
  // a 304 only stands when both the version and who it was made for match, so it never locks in the wrong identity
  const tag = `${room.version}.${actorTag(actor)}`;
  const etag = `"v${tag}"`;
  if (req.headers.get("if-none-match") === etag || req.nextUrl.searchParams.get("v") === tag) {
    return new NextResponse(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-store" } });
  }
  return NextResponse.json(toSnapshot(room, actor), { headers: { ETag: etag, "Cache-Control": "no-store" } });
}
