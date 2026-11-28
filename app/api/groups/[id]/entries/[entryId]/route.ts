import type { NextRequest } from "next/server";
import { purgeEntry, restoreEntry, strikeEntry } from "@/lib/db/tenant";
import { needUser } from "@/lib/server/api";
import { fail, json } from "@/lib/server/security";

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
    if (r === "forbidden") return fail("Hamesha ke liye sirf likhne wala ya group banane wala mita sakta hai. Kaat ke chhod do.", 403);
    return r ? json({ ok: true }) : fail("Ye entry nahi mili.", 404);
  }
  const e = await strikeEntry(u.id, p.id, p.entryId);
  return e ? json({ entry: e }) : fail("Ye entry nahi mili.", 404);
}

/** PATCH {restore: true}: bring a struck entry back. Whoever wrote it, whoever struck it, or the owner. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const u = await needUser(req, true);
  if (u instanceof Response) return u;
  const p = await ctx.params;
  const r = await restoreEntry(u.id, p.id, p.entryId);
  if (r === "forbidden") return fail("Wapas sirf likhne wala, kaatne wala ya group banane wala la sakta hai.", 403);
  return r ? json({ entry: r }) : fail("Ye entry nahi mili.", 404);
}
