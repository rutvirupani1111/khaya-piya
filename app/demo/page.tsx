import type { Metadata } from "next";
import { Counter } from "@/components/studio/Counter";

export const metadata: Metadata = { title: "Sample bill · KhayaPiya" };

/** The sample bill, always opened fresh, with the "try this" path. */
export default function Page() {
  return <Counter mode="demo" reader={false} />;
}
