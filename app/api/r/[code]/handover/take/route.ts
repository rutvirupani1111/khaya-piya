import { NextResponse, type NextRequest } from "next/server";
import { tx } from "@/lib/db";
import { deviceToken, setDeviceCookie, setHostCookie } from "@/lib/server/room";
import { badFormOrigin, sha256, token } from "@/lib/server/security";

export const runtime = "nodejs";
const CODE = /^[0-9A-HJKMNP-TV-Z]{7}$/;

/**
 * The "Haan, galla lo" button on /r/[code]/galla. Same-origin POST only: the one-time key is checked and used
 * up here, this phone gets a fresh host cookie, and only then does the old phone stop being the galla.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  const code = (await ctx.params).code.toUpperCase();
  const to = (path: string) => {
    const res = NextResponse.redirect(new URL(path, req.url), 303);
    res.headers.set("Referrer-Policy", "no-referrer");
    res.headers.set("Cache-Control", "no-store");
    return res;
  };
  if (!CODE.test(code)) return to("/");
  if (badFormOrigin(req)) return to(`/r/${code}?handover=bad`);
  let key = "";
  try {
    key = String((await req.formData()).get("k") || "");
  } catch {}
  if (!/^[A-Za-z0-9_-]{30,40}$/.test(key)) return to(`/r/${code}?handover=bad`);
  const newTok = token(32);
  const dev = deviceToken(req);
  const ok = await tx(async (q) => {
    const r = await q.query<{ host_member_id: string; version: string }>(
      `update rooms set host_token_hash = $3, host_key_hash = null, host_key_expires = null, version = version + 1, updated_at = now()
        where code = $1 and host_key_hash = $2 and host_key_expires > now() and status <> 'closed' and expires_at > now()
        returning host_member_id, version`,
      [code, sha256(key), sha256(newTok)],
    );
    if (!r[0]) return false;
    // the old phone stops being the host seat; this phone becomes it, unless it already sits at the table as a friend
    const mine = await q.query(`select 1 from members where room_code = $1 and device_hash = $2`, [code, sha256(dev.tok)]);
    await q.query(`update members set device_hash = null where room_code = $1 and id = $2`, [code, r[0].host_member_id]);
    if (!mine.length) await q.query(`update members set device_hash = $3 where room_code = $1 and id = $2`, [code, r[0].host_member_id, sha256(dev.tok)]);
    await q.query(`insert into devices (id_hash) values ($1) on conflict (id_hash) do update set last_seen = now()`, [sha256(dev.tok)]);
    // the version moves on, so the old phone's next poll fetches the room again and sees it is no longer the galla
    await q.query(`insert into ops (room_code, version, op_id, member_id, is_host, type, payload) values ($1, $2, gen_random_uuid(), null, true, 'handover', '{}'::jsonb)`, [code, r[0].version]);
    return true;
  });
  if (!ok) return to(`/r/${code}?handover=expired`);
  const res = to(`/r/${code}`);
  setHostCookie(res, code, newTok);
  if (dev.fresh) setDeviceCookie(res, dev.tok);
  return res;
}
