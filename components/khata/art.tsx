// The group mark: a small steel tiffin carrier, shown next to "This bill will be added to Flat 302". Decoration only.
import { ink } from "../art";

/** Each group keeps one band ink wherever its mark appears. */
export const tiffinInk = (id: string) => ([...id].reduce((a, c) => a + c.charCodeAt(0), 0) % 6) + 1;

/** A three-tier steel tiffin carrier. `n` picks the band ink. */
export function Tiffin({ n, tiers = 3, ghost, size = 96 }: { n: number; tiers?: number; ghost?: boolean; size?: number }) {
  const band = ink(n).fill;
  const h = 34 + tiers * 26;
  const id = `tf${n}${ghost ? "g" : ""}`;
  return (
    <svg width={size} height={(size * (h + 6)) / 100} viewBox={`0 0 100 ${h + 6}`} aria-hidden="true" style={{ overflow: "visible" }}>
      <defs>
        <linearGradient id={id} x1="0" x2="1">
          <stop offset="0" stopColor="#7d898e" />
          <stop offset=".28" stopColor="#e6ecee" />
          <stop offset=".5" stopColor="#b8c2c6" />
          <stop offset=".78" stopColor="#dfe5e7" />
          <stop offset="1" stopColor="#7d898e" />
        </linearGradient>
      </defs>
      {/* handle */}
      <path d="M30 26V12q0-9 9-9h22q9 0 9 9v14" fill="none" stroke={ghost ? "currentColor" : "#5F6B70"} strokeWidth="4" strokeLinecap="round" strokeDasharray={ghost ? "5 5" : undefined} />
      {/* side clamps */}
      <path d={`M14 26V${h - 4}M86 26V${h - 4}`} stroke={ghost ? "currentColor" : "#5F6B70"} strokeWidth="3" strokeLinecap="round" strokeDasharray={ghost ? "5 5" : undefined} />
      {Array.from({ length: tiers }).map((_, i) => {
        const y = 28 + i * 26;
        return ghost ? (
          <rect key={i} x="18" y={y} width="64" height="24" rx="7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="5 4" />
        ) : (
          <g key={i}>
            <rect x="18" y={y} width="64" height="24" rx="7" fill={`url(#${id})`} stroke="#1B1A17" strokeWidth="1.5" />
            <path d={`M20 ${y + 5}h60`} stroke="#fff" strokeOpacity=".55" strokeWidth="1.5" strokeLinecap="round" />
          </g>
        );
      })}
      {/* lid with the group's ink band */}
      {!ghost && <rect x="16" y="22" width="68" height="9" rx="4.5" fill={band} stroke="#1B1A17" strokeWidth="1.5" />}
      {!ghost && <rect x="34" y={h - 2} width="32" height="6" rx="3" fill="rgba(0,0,0,.22)" />}
    </svg>
  );
}
