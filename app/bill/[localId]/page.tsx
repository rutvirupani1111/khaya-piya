import { Table } from "@/components/studio/Table";

export default async function Page({ params }: { params: Promise<{ localId: string }> }) {
  const { localId } = await params;
  return <Table localId={localId} />;
}
