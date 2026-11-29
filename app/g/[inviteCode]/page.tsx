import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { JoinInvite } from "@/components/khata/JoinInvite";
import { OrderPad } from "@/components/khata/OrderPad";
import { AppHeader } from "@/components/ui";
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
    <main className="mx-auto min-h-dvh max-w-xl px-4 pb-16">
      <AppHeader />
      {!info ? (
        <section className="card mt-6 p-5">
          <h1 className="text-2xl font-bold leading-tight">{t("khata.inviteOld")}</h1>
          <p className="mt-2 text-lg leading-snug">{t("khata.inviteOldBody")}</p>
          <p className="mt-3 text-[var(--muted)]">{t("khata.inviteWhat")}</p>
          <Link href="/" className="btn btn-primary mt-4 w-full">{t("khata.goHome")}</Link>
        </section>
      ) : (
        <>
          <section className="card mt-6 p-5">
            <p className="text-lg leading-snug text-[var(--muted)]">{t("khata.invitedBy", { name: info.owner })}</p>
            <h1 className="display wrap-any mt-1 text-3xl">{info.name}</h1>
            <p className="mt-2 leading-snug">{t("khata.inviteSub")}</p>
          </section>
          {user ? (
            <JoinInvite code={code} seats={info.openSeats} me={user.display_name} />
          ) : (
            <>
              <p className="mb-4 mt-5 text-lg leading-snug">{t("khata.signUpFirst")}</p>
              <OrderPad next={`/g/${code}`} compact />
            </>
          )}
        </>
      )}
    </main>
  );
}
