import { dictFor, type Lang } from "@/lib/i18n";

/** One language's words, fetched when the reader switches language on the page. */
export const dynamic = "force-static";
export function generateStaticParams() {
  return [{ lang: "en" }, { lang: "hi" }, { lang: "hinglish" }];
}

export async function GET(_req: Request, { params }: { params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  if (lang !== "en" && lang !== "hi" && lang !== "hinglish") return new Response("Not found", { status: 404 });
  return Response.json(dictFor(lang as Lang), { headers: { "Cache-Control": "public, max-age=600" } });
}
