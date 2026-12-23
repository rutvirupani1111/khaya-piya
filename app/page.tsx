import type { Metadata } from "next";
import { Counter } from "@/components/studio/Counter";

// one address for search engines, whatever a link adds after it (a shared photo, a group to split for)
export const metadata: Metadata = { alternates: { canonical: "/" } };

/** Step 1 on a fresh bill. Gemini is offered for hard bills only when the server holds a key; the phone learns yes or no, never the key. */
export default function Page() {
  return <Counter mode="new" reader={!!process.env.GEMINI_API_KEY} />;
}
