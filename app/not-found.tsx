import type { Metadata } from "next";
import Link from "next/link";
import { serverLang } from "@/lib/server/lang";

export const metadata: Metadata = { title: "Page not found · KhayaPiya", robots: { index: false } };

/** Any address the app does not have: say so plainly, with the way back. */
export default async function NotFound() {
  const { t } = await serverLang();
  return (
    <main className="mx-auto grid min-h-dvh max-w-xl place-items-center px-4 py-10">
      <section className="card w-full p-6">
        <Link href="/" className="display text-2xl">KhayaPiya</Link>
        <h1 className="mt-4 text-2xl font-bold">{t("notFound.title")}</h1>
        <p className="mt-2 text-[var(--muted)]">{t("notFound.body")}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link href="/" className="btn btn-primary flex-1">{t("notFound.cta")}</Link>
          <Link href="/khata" className="btn btn-secondary">{t("nav.khata")}</Link>
        </div>
      </section>
    </main>
  );
}
