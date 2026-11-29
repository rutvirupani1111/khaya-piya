import { Counter } from "@/components/studio/Counter";

/** Step 1 again, for a bill already on this phone: Back from step 2 lands here with every line still in place. */
export default async function Page({ params }: { params: Promise<{ localId: string }> }) {
  const { localId } = await params;
  return <Counter mode="load" localId={localId} reader={!!process.env.GEMINI_API_KEY} />;
}
