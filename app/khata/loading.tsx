// Shaped like the groups page at its final size: title, the how-it-works card, the list of groups. No spinner.
export default function Loading() {
  return (
    <main className="mx-auto min-h-dvh max-w-xl px-4 pt-16" aria-busy="true">
      <div className="ph h-9 w-40" />
      <div className="ph mt-3 h-5 w-3/4" />
      <div className="ph mt-6 h-12 w-full rounded-[14px]" />
      <div className="ph mt-8 h-6 w-32" />
      <div className="card mt-2 divide-y divide-[var(--line)]">
        {[0, 1, 2].map((i) => (
          <div key={i} className="px-4 py-3"><div className="ph h-5 w-1/2" /><div className="ph mt-2 h-4 w-1/3" /></div>
        ))}
      </div>
    </main>
  );
}
