import type { NextRequest } from "next/server";
import { z } from "zod";
import { deleteGroup, getGroup, renameGroup } from "@/lib/db/tenant";
import { body, needUser } from "@/lib/server/api";
import { cleanText, fail, failK, json } from "@/lib/server/security";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const u = await needUser(req);
  if (u instanceof Response) return u;
  const g = await getGroup(u.id, (await ctx.params).id);
  return g ? json(g) : failK("err.groupNotFound", 404);
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const u = await needUser(req, true);
  if (u instanceof Response) return u;
  const b = await body(req, (v) => z.object({ name: z.string().trim().min(1).max(40) }).parse(v));
  if (b instanceof Response) return b;
  // no half emoji: the database is reached over HTTP here, and a lone surrogate would fail the whole request
  const name = cleanText(b.name);
  if (!name) return failK("err.details");
  return (await renameGroup(u.id, (await ctx.params).id, name)) ? json({ ok: true }) : failK("err.groupNotFound", 404);
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const u = await needUser(req, true);
  if (u instanceof Response) return u;
  const r = await deleteGroup(u.id, (await ctx.params).id);
  if (r === "ok") return json({ ok: true });
  if (r === "forbidden") return failK("err.ownerDelete", 403);
  return failK("err.deleteLater", 409);
}
