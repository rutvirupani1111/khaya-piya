import { notFound, redirect } from "next/navigation";
import { Ledger } from "@/components/khata/Ledger";
import { getGroup } from "@/lib/db/tenant";
import { currentUser } from "@/lib/server/auth";
import { titled } from "@/lib/server/lang";

export const dynamic = "force-dynamic";
export const generateMetadata = titled("title.group", { robots: { index: false } });

export default async function Page({ params }: { params: Promise<{ groupId: string }> }) {
  const { groupId } = await params;
  const user = await currentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/khata/${groupId}`)}`);
  // getGroup checks the membership first: someone else's tiffin is simply not found
  const group = await getGroup(user.id, groupId);
  if (!group) notFound();
  return <Ledger initial={group} />;
}
