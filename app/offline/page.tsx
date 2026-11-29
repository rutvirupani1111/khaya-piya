import type { Metadata } from "next";
import { serverLang } from "@/lib/server/lang";

export const metadata: Metadata = { title: "Offline · KhayaPiya", robots: { index: false } };

/** What the service worker shows for a page it has never cached, when there is no network. */
export default async function Offline() {
  const { t } = await serverLang();
  return (
    <main className="mx-auto grid min-h-dvh max-w-xl place-items-center px-4 py-10">
      <section className="card w-full p-6">
        <p className="display text-2xl">KhayaPiya</p>
        <h1 className="mt-4 text-2xl font-bold">{t("offline.title")}</h1>
        <p className="mt-2 text-[var(--muted)]">{t("offline.body")}</p>
        <a href="/" className="btn btn-primary mt-5 w-full">{t("offline.cta")}</a>
      </section>
    </main>
  );
}
