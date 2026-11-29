import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { sql, tx } from "@/lib/db";
import { checkBill } from "@/lib/money/check";
import type { RoomState } from "@/lib/room/ops";
import { seatsToPeople } from "@/lib/db/tenant";
import { userFromReq } from "@/lib/server/auth";
import { deviceToken, setDeviceCookie, setHostCookie, syncTables } from "@/lib/server/room";
import { badOrigin, fail, failK, ipHash, limited, PAYEE_RX, readJson, roomCode, sha256, token, tooMany, VPA_RX } from "@/lib/server/security";

export const runtime = "nodejs";

const uuid = z.string().uuid();
const Body = z.object({
  restaurant: z.string().max(60).default(""),
  payeeName: z.string().trim().min(1).max(40),
  vpa: z.string().max(320),
  printedTotal: z.number().int().min(0).max(100_000_000).nullable(),
  members: z.array(z.object({ id: uuid, seat: z.number().int().min(1).max(20), name: z.string().min(1).max(24), personId: uuid.nullable().optional() })).min(1).max(20),
  groupId: uuid.nullable().optional(),
  items: z.array(z.object({ id: uuid, name: z.string().min(1).max(60), qty: z.number().int().min(1).max(99), amount: z.number().int().min(0).max(100_000_000), kind: z.enum(["food", "drink", "other"]) })).max(80),
  charges: z
    .array(
      z.object({
        id: uuid,
        kind: z.enum(["cgst", "sgst", "utgst", "igst", "vat", "service", "packing", "delivery", "tip", "discount", "roundoff", "other"]),
        label: z.string().max(30),
        mode: z.enum(["amount", "percent"]),
        value: z.number().int().min(-100_000_000).max(100_000_000),
        // a charge on no dish would be charged to nobody, so an empty list is refused (null is the whole bill)
        scope: z.array(uuid).min(1).nullable(),
        split: z.enum(["proportional", "equal"]),
        included: z.boolean(),
        removed: z.boolean(),
      }),
    )
    .max(12)
    // percent charges are basis points: 0 to 100.00 %
    .refine((cs) => cs.every((c) => c.mode !== "percent" || (c.value >= 0 && c.value <= 10_000))),
  claims: z.array(z.object({ itemId: uuid, memberId: uuid, weight: z.number().int().min(1).max(12) })).max(1600),
  demo: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  if (badOrigin(req)) return fail("bad_origin", 403);
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await readJson(req));
  } catch {
    return failK("err.badBill");
  }
  const demo = !!body.demo;
  const payeeName = body.payeeName.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!PAYEE_RX.test(payeeName)) return failK("err.payee");
  // a sample room has no UPI ID at all: nothing scannable, nothing that could reach a real account
  const vpa = demo ? null : body.vpa.trim();
  if (!demo && !VPA_RX.test(vpa ?? "")) return failK("err.vpa");
  if (body.items.reduce((a, i) => a + i.amount, 0) > 100_000_000) return failK("err.tooBig");
  const ids = new Set(body.items.map((i) => i.id));
  const mids = new Set(body.members.map((m) => m.id));
  if (body.claims.some((c) => !ids.has(c.itemId) || !mids.has(c.memberId))) return failK("err.badBill");
  if (body.charges.some((c) => c.scope?.some((s) => !ids.has(s)))) return failK("err.badBill");
  // the one rule the phone showed before the button lit up: every dish and charge on someone, shares = bill
  const check = checkBill({ members: body.members, items: body.items, charges: body.charges, claims: body.claims, printedTotal: body.printedTotal });
  if (!check.ok) return failK(check.reason === "unclaimed_items" ? "err.unclaimed" : "err.unbalanced", 400, { reason: check.reason });

  // the phone's own budget is checked first; the IP limit is loose because friends on one Jio or Airtel address share it
  const ip = ipHash(req).toString("hex");
  const dev = deviceToken(req);
  const devH = sha256(dev.tok).toString("hex");

  // the same bill sent again from the same phone (a retry on a bad network) gets the room it already made
  const idem = req.headers.get("idempotency-key") ?? "";
  const createId = /^[\w:.-]{1,80}$/.test(idem) ? uuidFrom(sha256(`create:${dev.tok}:${idem}`)) : null;
  if (createId && !dev.fresh) {
    const hit = await sql<{ code: string }>(
      `select o.room_code as code from ops o join rooms r on r.code = o.room_code where o.op_id = $1 and r.expires_at > now() and r.status <> 'closed'`,
      [createId],
    );
    if (hit[0]) {
      const code = hit[0].code.trim();
      const hostTok = token(32);
      await sql(`update rooms set host_token_hash = $1 where code = $2`, [sha256(hostTok), code]);
      const res = NextResponse.json({ code, version: 1, devToken: dev.tok, repeat: true }, { headers: { "Cache-Control": "no-store" } });
      setHostCookie(res, code, hostTok);
      setDeviceCookie(res, dev.tok);
      return res;
    }
  }
  const wait =
    (await limited(`room:create:dev:${devH}:h`, 10, 3600)) ||
    (await limited(`room:create:dev:${devH}:d`, 30, 86400)) ||
    (await limited(`room:create:ip:${ip}:h`, 30, 3600)) ||
    (await limited(`room:create:ip:${ip}:d`, 120, 86400));
  if (wait) return tooMany(wait);

  const user = await userFromReq(req);
  if (body.groupId && !user) return failK("err.signIn", 401);
  const members = [...body.members].sort((a, b) => a.seat - b.seat).map((m, i) => ({ id: m.id, seat: i + 1, name: m.name, joined: i === 0, personId: null as string | null, wantPerson: m.personId ?? null }));
  // the host's seat may still carry the draft's placeholder ("You", or "Main" in older drafts): friends see the payee's name
  if (/^(main|you|aap|आप)$/i.test(members[0].name.trim())) members[0].name = payeeName.slice(0, 24);
  const state: RoomState = {
    status: "open",
    restaurant: body.restaurant.trim(),
    payeeName,
    printedTotal: body.printedTotal,
    hostMemberId: members[0].id,
    isDemo: demo,
    members: members.map(({ wantPerson: _w, ...m }) => m),
    items: body.items,
    charges: body.charges,
    claims: body.claims,
    payments: Object.fromEntries(members.map((m) => [m.id, { state: "unpaid" as const, amount: null, sentAt: null, confirmedAt: null }])),
  };
  const hostTok = token(32);
  let code = "";
  let groupId: string | null = null;
  await tx(async (q) => {
    if (body.groupId && user && !demo) {
      const map = await seatsToPeople(q, user.id, body.groupId, members.map((m) => ({ id: m.id, name: m.name, personId: m.wantPerson })));
      if (map) {
        groupId = body.groupId;
        for (const m of state.members) m.personId = map[m.id] ?? null;
      }
    }
    for (let tries = 0; tries < 5; tries++) {
      code = roomCode();
      const r = await q.query(
        `insert into rooms (code, status, restaurant, vpa, payee_name, host_token_hash, host_member_id, printed_total_paise, is_demo, snapshot, created_ip_hash, expires_at, group_id, owner_user_id)
         values ($1, 'open', $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + ($11)::interval, $12, $13) on conflict (code) do nothing returning code`,
        [code, state.restaurant || null, vpa, state.payeeName, sha256(hostTok), state.hostMemberId, state.printedTotal, demo, JSON.stringify(state), ipHash(req), demo ? "24 hours" : "30 days", groupId, user?.id ?? null],
      );
      if (r.length) break;
    }
    await syncTables(q, code, state);
    if (createId) await q.query(`insert into ops (room_code, version, op_id, member_id, is_host, type, payload) values ($1, 1, $2, $3, true, 'create', '{}')`, [code, createId, state.hostMemberId]);
    await q.query(`update members set device_hash = $1 where id = $2`, [sha256(dev.tok), state.hostMemberId]);
    await q.query(`insert into devices (id_hash) values ($1) on conflict (id_hash) do update set last_seen = now()`, [sha256(dev.tok)]);
  });
  const res = NextResponse.json({ code, version: 1, devToken: dev.tok }, { headers: { "Cache-Control": "no-store" } });
  setHostCookie(res, code, hostTok);
  setDeviceCookie(res, dev.tok);
  return res;
}

/** A UUID-shaped id from the first 16 bytes of a hash, so a repeat request finds the op its first try wrote. */
function uuidFrom(h: Buffer) {
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}
