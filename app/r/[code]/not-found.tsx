import type { Metadata } from "next";
import Link from "next/link";
import { serverLang } from "@/lib/server/lang";

export const metadata: Metadata = { title: "Bill not found · KhayaPiya", robots: { index: false, follow: false } };

/** A room link that leads nowhere: mistyped, closed by the host, or past its 30 days (a sample: 24 hours). */
export default async function RoomNotFound() {
  const { t } = await serverLang();
  return (
    <main className="mx-auto grid min-h-dvh max-w-xl place-items-center px-4 py-10">
      <section className="card w-full p-6">
        <Link href="/" className="display text-2xl">KhayaPiya</Link>
        <h1 className="mt-4 text-2xl font-bold">{t("roomMissing.title")}</h1>
        <p className="mt-2 text-[var(--muted)]">{t("roomMissing.body")}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link href="/" className="btn btn-primary flex-1">{t("notFound.cta")}</Link>
        </div>
      </section>
    </main>
  );
}
