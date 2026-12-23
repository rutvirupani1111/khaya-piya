import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { sql } from "@/lib/db";
import { eraseUser, listGroups, setMyVpa } from "@/lib/db/tenant";
import { SESS_COOKIE, userFromReq } from "@/lib/server/auth";
import { body, needUser } from "@/lib/server/api";
import { cleanText, fail, failK, json, limited, tooMany, VPA_RX } from "@/lib/server/security";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const u = await userFromReq(req);
  if (!u) return json({ user: null, groups: [] });
  return json({ user: { id: u.id, name: u.display_name, vpa: u.default_vpa }, groups: await listGroups(u.id) });
}

const Patch = z.object({ name: z.string().trim().min(1).max(40).optional(), vpa: z.string().trim().max(320).nullable().optional() });

export async function PATCH(req: NextRequest) {
  const u = await needUser(req, true);
  if (u instanceof Response) return u;
  const b = await body(req, (v) => Patch.parse(v));
  if (b instanceof Response) return b;
  if (b.vpa && !VPA_RX.test(b.vpa)) return failK("err.vpa");
  // every UPI ID change is written into each of this person's groups, so the changes a day are capped
  if (b.vpa !== undefined && (b.vpa || null) !== (u.default_vpa ?? null)) {
    const wait = await limited(`me:vpa:${u.id}`, 20, 86400);
    if (wait) return tooMany(wait);
  }
  const name = b.name ? cleanText(b.name) : "";
  if (name) await sql(`update users set display_name = $2 where id = $1`, [u.id, name]);
  // every group this person is in gets the new UPI ID, and each change is written down with who made it
  if (b.vpa !== undefined) await setMyVpa(u.id, b.vpa || null);
  return json({ ok: true });
}

/** "Khata band karo": erase the account, its passkeys, sessions and the groups it made. Asked twice in the page first. */
export async function DELETE(req: NextRequest) {
  const u = await needUser(req, true);
  if (u instanceof Response) return u;
  await eraseUser(u.id);
  const res = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  res.cookies.set(SESS_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}
