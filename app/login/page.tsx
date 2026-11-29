import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { OrderPad } from "@/components/khata/OrderPad";
import { langFrom, tr } from "@/lib/i18n";
import { currentUser } from "@/lib/server/auth";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in · KhayaPiya", robots: { index: false } };

/**
 * Where to go after signing in: a path on this site only. "/\evil.example" and "//evil.example" both read as
 * another host to a browser, so the path is resolved against our own origin and must stay on it.
 */
function safeNext(n: string | undefined): string {
  if (!n || !n.startsWith("/") || /[\\\x00-\x1f\x7f]/.test(n)) return "/khata";
  try {
    const base = "https://khaya-piya.invalid";
    const u = new URL(n, base);
    if (u.origin !== base) return "/khata";
    return u.pathname + u.search + u.hash;
  } catch {
    return "/khata";
  }
}

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  const [user, c, h] = await Promise.all([currentUser(), cookies(), headers()]);
  if (user) redirect(next);
  const lang = langFrom(c.get("kp_lang")?.value, h.get("accept-language"));
  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-16 pt-4">
      <Link href="/" className="tap inline-flex items-center gap-1 font-semibold">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
        {tr(lang, "login.backHome")}
      </Link>
      <OrderPad next={next} />
    </main>
  );
}
