import { BillsPage } from "@/components/studio/Bills";
import { titled } from "@/lib/server/lang";

export const generateMetadata = titled("title.bills", { robots: { index: false } });

/** Every bill started on this phone. They live in this phone's storage, so the page is drawn on the phone. */
export default function Page() {
  return <BillsPage />;
}
