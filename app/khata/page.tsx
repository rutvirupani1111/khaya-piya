import { cookies, headers } from "next/headers";
import { HowItWorks, KhataHome } from "@/components/khata/Home";
import { OrderPad } from "@/components/khata/OrderPad";
import { AppHeader } from "@/components/ui";
import { history, listGroups } from "@/lib/db/tenant";
import { currentUser } from "@/lib/server/auth";
import { langFrom, tr } from "@/lib/i18n";
import { titled } from "@/lib/server/lang";

export const dynamic = "force-dynamic";
export const generateMetadata = titled("title.groups", { robots: { index: false } });

export default async function Page() {
  const user = await currentUser();
  if (!user) {
    const lang = langFrom((await cookies()).get("kp_lang")?.value, (await headers()).get("accept-language"));
    return (
      <main className="mx-auto min-h-dvh max-w-xl px-4 pb-16">
        <AppHeader />
        <section className="mt-6">
          <h1 className="display text-3xl">{tr(lang, "nav.khata")}</h1>
          <p className="mt-2 text-lg leading-snug">{tr(lang, "khata.hero")}</p>
        </section>
        <HowItWorks />
        <h2 className="mt-6 text-lg font-bold">{tr(lang, "login.title")}</h2>
        <OrderPad next="/khata" />
      </main>
    );
  }
  const [groups, hist] = await Promise.all([listGroups(user.id), history(user.id, "")]);
  return <KhataHome user={{ name: user.display_name, vpa: user.default_vpa }} groups={groups} history={hist} />;
}
