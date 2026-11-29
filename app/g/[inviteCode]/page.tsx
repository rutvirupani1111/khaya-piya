import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { JoinInvite } from "@/components/khata/JoinInvite";
import { OrderPad } from "@/components/khata/OrderPad";
import { Tiffin, tiffinInk } from "@/components/khata/art";
import { inviteInfo, roleIn } from "@/lib/db/tenant";
import { currentUser } from "@/lib/server/auth";
import { ipHash, limited } from "@/lib/server/security";
import { headers } from "next/headers";
import { serverLang } from "@/lib/server/lang";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Group invite · KhayaPiya", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function Page({ params }: { params: Promise<{ inviteCode: string }> }) {
  const code = (await params).inviteCode.toUpperCase();
  const h = await headers();
  // unknown codes are rate-limited like room codes, so nobody can walk the code space
  const ip = ipHash({ headers: h }).toString("hex");
  const info = (await limited(`invite:look:${ip}`, 30, 60)) ? null : await inviteInfo(code);
  const user = await currentUser();
  const { t } = await serverLang();
  if (info && user && (await roleIn(user.id, info.id))) redirect(`/khata/${info.id}`);
  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-16 pt-4">
      <Link href="/" className="tap press inline-flex items-center gap-1 text-sm font-semibold">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        {t("nav.counter")}
      </Link>
      {!info ? (
        <section className="card mt-6 p-5">
          <h1 className="text-2xl font-bold">{t("khata.inviteOld")}</h1>
          <p className="mt-2 text-lg leading-snug">{t("khata.inviteOldBody")}</p>
          <Link href="/khata" className="btn btn-primary mt-4">{t("khata.seeMine")}</Link>
        </section>
      ) : (
        <>
          <section className="cloth mt-3 flex items-end gap-3 rounded-md px-5 pb-4 pt-6 shadow-xl">
            <div className="min-w-0 flex-1">
              <p className="text-lg leading-snug">{t("khata.invitedBy", { name: info.owner })}</p>
              <h1 className="display truncate text-4xl text-[var(--haldi)]">{info.name}</h1>
              <p className="mt-1 text-sm opacity-90">{t("khata.inviteSub")}</p>
            </div>
            <Tiffin n={tiffinInk(info.id)} size={70} />
          </section>
          {user ? (
            <JoinInvite code={code} seats={info.openSeats} me={user.display_name} />
          ) : (
            <>
              <p className="mb-4 mt-4 text-base leading-snug">{t("khata.signUpFirst")}</p>
              <OrderPad next={`/g/${code}`} compact />
            </>
          )}
        </>
      )}
    </main>
  );
}
