import { Counter } from "@/components/studio/Counter";
import { titled } from "@/lib/server/lang";

export const generateMetadata = titled("title.sample", { alternates: { canonical: "/demo" } });

/** The sample bill, always opened fresh, with the "try this" path. */
export default function Page() {
  return <Counter mode="demo" reader={false} />;
}
