import { NextResponse, type NextRequest } from "next/server";
import { sql } from "@/lib/db";
import { loadRoom } from "@/lib/server/room";
import { badOrigin, fail, hostCookie, json, limited, sha256, token, tooMany } from "@/lib/server/security";

export const runtime = "nodejs";
const CODE = /^[0-9A-HJKMNP-TV-Z]{7}$/;

/**
 * "Galla doosre phone pe": the host asks for a one-time link (10 minutes). The link only opens a page that asks
 * "Galla is phone pe lo?"; the swap happens when that page's button is pressed (a POST, see ./take). The host
 * seat, the UPI ID and every share stay exactly as they were: only who can tap Mila changes.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  if (badOrigin(req)) return fail("bad_origin", 403);
  const code = (await ctx.params).code.toUpperCase();
  if (!CODE.test(code)) return fail("Ye room nahi mila.", 404);
  const room = await loadRoom(null, code);
  if (!room) return fail("Ye room nahi mila.", 404);
  const hostTok = req.cookies.get(hostCookie(code))?.value;
  if (!hostTok || sha256(hostTok).toString("hex") !== room.host_token_hash) return fail("Ye sirf galla wala phone kar sakta hai.", 403);
  if (room.status === "closed") return fail("Room band ho chuka hai.");
  const wait = await limited(`handover:${code}`, 10, 3600);
  if (wait) return tooMany(wait);
  const key = token(24);
  const rows = await sql<{ expires: string }>(
    `update rooms set host_key_hash = $2, host_key_expires = now() + interval '10 minutes' where code = $1 returning host_key_expires as expires`,
    [code, sha256(key)],
  );
  return json({ path: `/r/${code}/galla?k=${key}`, expires: new Date(rows[0].expires).toISOString() });
}

/**
 * Links made before the confirm page existed pointed here. A GET never changes anything any more (a chat app's
 * link preview fetches it too): it only forwards to the page that asks first.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  const code = (await ctx.params).code.toUpperCase();
  const key = req.nextUrl.searchParams.get("k") || "";
  const ok = CODE.test(code) && /^[A-Za-z0-9_-]{30,40}$/.test(key);
  const res = NextResponse.redirect(new URL(ok ? `/r/${code}/galla?k=${key}` : `/r/${CODE.test(code) ? code : ""}`, req.url), 303);
  res.headers.set("Referrer-Policy", "no-referrer");
  res.headers.set("Cache-Control", "no-store");
  return res;
}
