import type { Metadata } from "next";
import { BillsPage } from "@/components/studio/Bills";

export const metadata: Metadata = { title: "Your bills · KhayaPiya", robots: { index: false } };

/** Every bill started on this phone. They live in this phone's storage, so the page is drawn on the phone. */
export default function Page() {
  return <BillsPage />;
}
