import type { NextRequest } from "next/server";
import { purgeEntry, restoreEntry, strikeEntry } from "@/lib/db/tenant";
import { needUser } from "@/lib/server/api";
import { fail, failK, json } from "@/lib/server/security";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string; entryId: string }> };

/**
 * DELETE strikes an entry out: it stays in Saare kharche with who did it, and stops counting.
 * DELETE ?hard=1 erases it for good, which only whoever wrote it or the group's owner may do.
 */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const u = await needUser(req, true);
  if (u instanceof Response) return u;
  const p = await ctx.params;
  if (req.nextUrl.searchParams.get("hard") === "1") {
    const r = await purgeEntry(u.id, p.id, p.entryId);
    if (r === "forbidden") return failK("err.purgeWho", 403);
    return r ? json({ ok: true }) : failK("err.entryNotFound", 404);
  }
  const e = await strikeEntry(u.id, p.id, p.entryId);
  return e ? json({ entry: e }) : failK("err.entryNotFound", 404);
}

/** PATCH {restore: true}: bring a struck entry back. Whoever wrote it, whoever struck it, or the owner. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const u = await needUser(req, true);
  if (u instanceof Response) return u;
  const p = await ctx.params;
  const r = await restoreEntry(u.id, p.id, p.entryId);
  if (r === "forbidden") return failK("err.restoreWho", 403);
  return r ? json({ entry: r }) : failK("err.entryNotFound", 404);
}
