import type { NextRequest } from "next/server";
import { z } from "zod";
import { upsertPeople } from "@/lib/db/tenant";
import { body, needUser } from "@/lib/server/api";
import { fail, failK, json, limited, tooMany, VPA_RX } from "@/lib/server/security";

export const runtime = "nodejs";
const Body = z.object({
  people: z.array(z.object({ id: z.string().uuid().optional(), name: z.string().trim().min(1).max(24), vpa: z.string().trim().max(320).nullable().optional() })).min(1).max(20),
});

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await needUser(req, true);
  if (u instanceof Response) return u;
  // each UPI ID change is written down for the whole group to see, so one account's edits an hour are capped
  const wait = await limited(`group:people:${u.id}`, 120, 3600);
  if (wait) return tooMany(wait);
  const b = await body(req, (v) => Body.parse(v));
  if (b instanceof Response) return b;
  if (b.people.some((p) => p.vpa && !VPA_RX.test(p.vpa))) return failK("err.vpa");
  const r = await upsertPeople(u.id, (await ctx.params).id, b.people.map((p) => ({ id: p.id, name: p.name, vpa: p.vpa || null })));
  if (!r) return failK("err.groupNotFound", 404);
  // someone who joined with their own account is the only one who changes their name or UPI ID
  if (r.refused.length) return json({ error: `${r.refused.join(", ")}: they change their own name and UPI ID from their own account.`, code: "khata.lockedPerson", names: r.refused, people: r.people }, 403);
  return json({ people: r.people });
}
