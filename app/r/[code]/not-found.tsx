import type { Metadata } from "next";
import Link from "next/link";
import { Stamp } from "@/components/art";

export const metadata: Metadata = { title: "KhayaPiya: room band hai", robots: { index: false, follow: false } };

/**
 * A room link from an old chat: rooms close on their own after 30 days (a demo after 24 hours), or when the
 * host closes them. The bill folder is shut, with a torn chit saying so and the two ways on.
 */
export default function RoomNotFound() {
  return (
    <main className="mx-auto grid min-h-dvh max-w-xl place-items-center px-4 py-10">
      <section className="relative w-full max-w-sm">
        <div className="leather stitch rounded-md px-6 pb-8 pt-7 text-center text-[#F6EED9] shadow-2xl">
          <p className="display foil text-3xl">KhayaPiya</p>
          <p className="mono mt-1 text-xs uppercase tracking-widest opacity-70">bill folder</p>
          <div className="mx-auto mt-5 w-fit"><Stamp text="BAND" color="var(--stamp-red)" rotate={-6} /></div>
        </div>
        <div className="kot torn-bottom relative mx-auto -mt-4 w-[90%] rotate-1 rounded-t px-4 pt-4 shadow-lg">
          <h1 className="display text-3xl leading-tight">Ye bill ka room band ho chuka hai</h1>
          <p className="hand mt-2 text-lg leading-snug">Room 30 din baad apne aap band ho jata hai (demo room 24 ghante baad), ya galla wale ne band kar diya. Hisaab pakka hua tha to wo uske khate mein likha hai.</p>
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
