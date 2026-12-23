import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { sql, tx } from "@/lib/db";
import { checkBill } from "@/lib/money/check";
import type { RoomState } from "@/lib/room/ops";
import { seatsToPeople } from "@/lib/db/tenant";
import { userFromReq } from "@/lib/server/auth";
import { deviceToken, setDeviceCookie, setHostCookie, syncTables } from "@/lib/server/room";
import { badOrigin, cleanText, fail, failK, ipHash, jsonb, limited, PAYEE_RX, readJson, roomCode, sha256, token, tooMany, VPA_RX } from "@/lib/server/security";

export const runtime = "nodejs";

const uuid = z.string().uuid();
const Body = z.object({
  restaurant: z.string().max(60).default(""),
  payeeName: z.string().trim().min(1).max(40),
  vpa: z.string().max(320),
  // amounts over the ceiling are refused below with the words that say why, not as a broken bill
  printedTotal: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  members: z.array(z.object({ id: uuid, seat: z.number().int().min(1).max(20), name: z.string().min(1).max(24), personId: uuid.nullable().optional() })).min(1).max(20),
  groupId: uuid.nullable().optional(),
  items: z.array(z.object({ id: uuid, name: z.string().min(1).max(60), qty: z.number().int().min(1).max(99), amount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), kind: z.enum(["food", "drink", "other"]) })).max(80),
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
    // a big table's bill is bigger than other requests: 20 people sharing 80 dishes is about 180 KB of claims
    body = Body.parse(await readJson(req, 256 * 1024));
  } catch {
    return failK("err.badBill");
  }
  const demo = !!body.demo;
  const payeeName = body.payeeName.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!PAYEE_RX.test(payeeName)) return failK("err.payee");
  // a sample room has no UPI ID at all: nothing scannable, nothing that could reach a real account
  const vpa = demo ? null : body.vpa.trim();
  if (!demo && !VPA_RX.test(vpa ?? "")) return failK("err.vpa");
  // ids in lower case, the way Postgres stores and returns them; names without stray spaces or half an emoji
  const low = (s: string) => s.toLowerCase();
  let seats = body.members.map((m) => ({ ...m, id: low(m.id), name: cleanText(m.name), personId: m.personId ? low(m.personId) : null }));
  let items = body.items.map((i) => ({ ...i, id: low(i.id), name: cleanText(i.name) }));
  if (seats.some((m) => !m.name)) return failK("err.name");
  if (items.some((i) => !i.name)) return failK("err.badBill");
  if (items.reduce((a, i) => a + i.amount, 0) > 100_000_000 || (body.printedTotal ?? 0) > 100_000_000) return failK("err.tooBig");
  const ids = new Set(items.map((i) => i.id));
  const mids = new Set(seats.map((m) => m.id));
  // one id twice would be one seat, dish or charge written over another
  const twice = (xs: string[]) => new Set(xs).size !== xs.length;
  if (twice(seats.map((m) => m.id)) || twice(items.map((i) => i.id)) || twice(body.charges.map((c) => low(c.id)))) return failK("err.badBill");
  // a claim or a charge's dish that is no longer on the bill counts for nothing on the phone either, so it is
  // dropped here rather than refusing the whole bill
  let claims = body.claims.map((c) => ({ ...c, itemId: low(c.itemId), memberId: low(c.memberId) })).filter((c) => ids.has(c.itemId) && mids.has(c.memberId));
  if (twice(claims.map((c) => `${c.itemId}:${c.memberId}`))) return failK("err.badBill");
  let charges = body.charges.map((c) => ({ ...c, id: low(c.id), label: cleanText(c.label), scope: c.scope ? c.scope.map(low).filter((s) => ids.has(s)) : null }));
  // the one rule the phone showed before the button lit up: every dish and charge on someone, shares = bill
  const check = checkBill({ members: seats, items, charges, claims, printedTotal: body.printedTotal });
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
  // ids come from the phone. One that already belongs to another bill (this draft sent a second time, or ids
  // copied from someone else's link) gets a fresh one here, so a resend never fails and no bill writes over another
  const taken = new Set(
    (
      await sql<{ id: string }>(
        `select id::text as id from members where id = any($1::uuid[])
         union all select id::text from items where id = any($2::uuid[])
         union all select id::text from charges where id = any($3::uuid[])`,
        [seats.map((m) => m.id), items.map((i) => i.id), charges.map((c) => c.id)],
      )
    ).map((r) => r.id),
  );
  if (taken.size) {
    const fresh = new Map<string, string>();
    const re = (id: string) => {
      if (!taken.has(id)) return id;
      let n = fresh.get(id);
      if (!n) fresh.set(id, (n = crypto.randomUUID()));
      return n;
    };
    seats = seats.map((m) => ({ ...m, id: re(m.id) }));
    items = items.map((i) => ({ ...i, id: re(i.id) }));
    charges = charges.map((c) => ({ ...c, id: re(c.id), scope: c.scope ? c.scope.map(re) : null }));
    claims = claims.map((c) => ({ ...c, itemId: re(c.itemId), memberId: re(c.memberId) }));
  }
  const members = [...seats].sort((a, b) => a.seat - b.seat).map((m, i) => ({ id: m.id, seat: i + 1, name: m.name, joined: i === 0, personId: null as string | null, wantPerson: m.personId }));
  // the host's seat may still carry the draft's placeholder ("You", or "Main" in older drafts): friends see the payee's name
  if (/^(main|you|aap|आप)$/i.test(members[0].name.trim())) members[0].name = payeeName.slice(0, 24);
  const state: RoomState = {
    status: "open",
    restaurant: cleanText(body.restaurant),
    payeeName,
    printedTotal: body.printedTotal,
    hostMemberId: members[0].id,
    isDemo: demo,
    members: members.map(({ wantPerson: _w, ...m }) => m),
    items,
    charges,
    claims,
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
    let made = false;
    for (let tries = 0; tries < 5 && !made; tries++) {
      code = roomCode();
      const r = await q.query(
        `insert into rooms (code, status, restaurant, vpa, payee_name, host_token_hash, host_member_id, printed_total_paise, is_demo, snapshot, created_ip_hash, expires_at, group_id, owner_user_id)
         values ($1, 'open', $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + ($11)::interval, $12, $13) on conflict (code) do nothing returning code`,
        [code, state.restaurant || null, vpa, state.payeeName, sha256(hostTok), state.hostMemberId, state.printedTotal, demo, jsonb(state), ipHash(req), demo ? "24 hours" : "30 days", groupId, user?.id ?? null],
      );
      made = r.length > 0;
    }
    // never write this bill's rows under a code that belongs to someone else's bill
    if (!made) throw new Error("no_free_code");
    await syncTables(q, code, state);
    // the key of a closed or expired room may still be in the log: this bill simply goes without one
    if (createId) await q.query(`insert into ops (room_code, version, op_id, member_id, is_host, type, payload) values ($1, 1, $2, $3, true, 'create', '{}') on conflict (op_id) do nothing`, [code, createId, state.hostMemberId]);
    await q.query(`update members set device_hash = $1 where id = $2 and room_code = $3`, [sha256(dev.tok), state.hostMemberId, code]);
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
