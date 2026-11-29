import { Charges } from "@/components/studio/Charges";

export default async function Page({ params }: { params: Promise<{ localId: string }> }) {
  const { localId } = await params;
  return <Charges localId={localId} />;
}
