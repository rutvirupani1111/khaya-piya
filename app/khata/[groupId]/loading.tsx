// Shaped like a group's page at its final size: back link, name, who owes what, the expenses. No spinner.
export default function Loading() {
  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pt-16" aria-busy="true">
      <div className="flex justify-between"><div className="ph h-6 w-24" /><div className="ph h-6 w-32" /></div>
      <div className="ph mt-5 h-9 w-56" />
      <div className="ph mt-2 h-4 w-40" />
      <div className="card mt-4 divide-y divide-[var(--line)]">
        <div className="px-4 py-3"><div className="ph h-6 w-36" /></div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-3 px-4 py-3"><div className="ph size-7 rounded-full" /><div className="ph h-5 flex-1" /><div className="ph h-5 w-16" /></div>
        ))}
      </div>
      <div className="ph mt-6 h-6 w-32" />
      <div className="card mt-2 divide-y divide-[var(--line)]">
        {[0, 1].map((i) => (
          <div key={i} className="px-4 py-3"><div className="ph h-5 w-1/2" /><div className="ph mt-2 h-4 w-1/3" /></div>
        ))}
      </div>
    </main>
  );
}
