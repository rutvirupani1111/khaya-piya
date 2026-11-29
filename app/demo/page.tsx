import { Counter } from "@/components/Studio";

export default function Page() {
  return <Counter demo reader={!!process.env.GEMINI_API_KEY} />;
}
