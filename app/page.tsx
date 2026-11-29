import { Counter } from "@/components/Studio";

/** The Counter. Gemini is offered for hard bills only when the server holds a key; the phone learns yes or no, never the key. */
export default function Page() {
  return <Counter reader={!!process.env.GEMINI_API_KEY} />;
}
