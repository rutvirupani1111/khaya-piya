import { redirect } from "next/navigation";

/** The old address of step 3. Links already shared keep working. */
export default async function Page({ params }: { params: Promise<{ localId: string }> }) {
  const { localId } = await params;
  redirect(`/bill/${encodeURIComponent(localId)}/charges`);
}
