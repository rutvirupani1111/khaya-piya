import type { NextConfig } from "next";

// Everything the app needs and nothing more: its own origin, the OCR scripts, wasm and trained data from
// jsDelivr (run in a blob: worker), photos as data:/blob: URLs. Next's inline bootstrap scripts need 'unsafe-inline'.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net",
  "worker-src 'self' blob: https://cdn.jsdelivr.net",
  "connect-src 'self' https://cdn.jsdelivr.net",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "manifest-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join("; ");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async redirects() {
    // the sample bill's old per-visit ids ("demo-29f8"), on any step: they open the sample afresh
    return [
      { source: "/bill/:id(demo-[^/]+)", destination: "/demo", permanent: false },
      { source: "/bill/:id(demo-[^/]+)/:rest*", destination: "/demo", permanent: false },
      // browsers ask for /favicon.ico on their own; the app icon answers instead of a 404
      { source: "/favicon.ico", destination: "/icon-192.png", permanent: true },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "X-Frame-Options", value: "DENY" },
          // other sites learn only that a visit came from this site, never which bill or page (the rules below are stricter still)
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "geolocation=(), microphone=()" },
          { key: "Content-Security-Policy", value: CSP },
        ],
      },
      {
        source: "/r/:code*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex" },
        ],
      },
      {
        // the galla confirm page posts its one-time key back to this site; a same-origin policy keeps the
        // browser's Origin header on that form post while still never sending the URL to anyone else
        source: "/r/:code/galla",
        headers: [{ key: "Referrer-Policy", value: "same-origin" }],
      },
      {
        // invite links carry a code that lets someone into a khata
        source: "/g/:code*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex" },
        ],
      },
      {
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache" }],
      },
    ];
  },
};

export default nextConfig;
