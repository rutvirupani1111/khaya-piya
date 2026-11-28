import type { Metadata } from "next";
import Link from "next/link";
import { Stamp } from "@/components/art";

export const metadata: Metadata = { title: "KhayaPiya: ye page nahi mila", robots: { index: false } };

/** Any address the eatery does not have: the chalk board, and a KOT chit that says so, with the way back. */
export default function NotFound() {
  return (
    <main className="mx-auto grid min-h-dvh max-w-xl place-items-center px-4 py-10">
      <section className="w-full">
        <div className="chalk rounded-xl px-5 pb-6 pt-4 shadow-[inset_0_0_0_6px_#5b3b22]">
          <p className="display text-4xl text-[#F4B400]">KhayaPiya</p>
          <p className="hand mt-1 text-lg">Ye cheez menu mein nahi hai</p>
        </div>
        <div className="kot torn-bottom relative mx-auto -mt-3 w-[92%] -rotate-1 rounded-t px-4 pt-4 shadow-lg">
          <p className="mono text-center text-xs uppercase tracking-widest opacity-70">KOT · 404</p>
          <h1 className="display mt-2 text-3xl">Ye page nahi mila</h1>
          <p className="hand mt-1 text-lg leading-snug">Link aadha copy hua hoga, ya ye page kabhi tha hi nahi. Counter se naya bill shuru karo, ya apna khata kholo.</p>
          <div className="absolute right-3 top-3"><Stamp text="404" color="var(--stamp-red)" rotate={8} /></div>
          <div className="my-3 border-b-2 border-dotted border-[#1B1A1740]" />
          <div className="flex flex-wrap gap-2 pb-2">
            <Link href="/" className="tap press grid flex-1 place-items-center rounded-md bg-[var(--stamp-red-deep)] px-4 font-semibold text-[#F6EED9]">Naya bill baanto</Link>
            <Link href="/khata" className="tap press grid place-items-center rounded-md border-2 border-[#1B1A17] px-4 font-semibold">Khata</Link>
          </div>
        </div>
      </section>
    </main>
  );
}
