import { Counter } from "@/components/studio/Counter";

/** Step 1 on a fresh bill. Gemini is offered for hard bills only when the server holds a key; the phone learns yes or no, never the key. */
export default function Page() {
  return <Counter mode="new" reader={!!process.env.GEMINI_API_KEY} />;
}
