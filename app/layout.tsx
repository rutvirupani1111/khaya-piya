import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { IBM_Plex_Mono, Mukta, Rozha_One } from "next/font/google";
import { dictFor, htmlLang, langFrom } from "@/lib/i18n";
import { Prefs } from "@/components/Prefs";
import "./globals.css";

// Only Latin files are preloaded for first paint. The Devanagari faces are still declared (by unicode-range),
// so the browser fetches them only when Hindi text is actually on the page.
const rozha = Rozha_One({ weight: "400", subsets: ["latin"], variable: "--f-rozha", display: "swap", preload: false });
const mukta = Mukta({ weight: ["400", "600"], subsets: ["latin"], variable: "--f-mukta", display: "swap" });
const plex = IBM_Plex_Mono({ weight: "500", subsets: ["latin"], variable: "--f-plex", display: "swap", preload: false });

const TITLE = "KhayaPiya: split a restaurant bill and pay by UPI";
const DESCRIPTION = "Photograph the bill, tap who had what, and everyone pays their exact share by UPI. Tax and service charge are split fairly.";

export const metadata: Metadata = {
  metadataBase: new URL("https://khaya-piya.vercel.app"),
  title: TITLE,
  description: DESCRIPTION,
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg", apple: "/apple-touch-icon.png" },
  openGraph: { type: "website", siteName: "KhayaPiya", title: TITLE, description: DESCRIPTION, url: "/", images: [{ url: "/og.png", width: 1200, height: 630, alt: "KhayaPiya" }] },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: ["/og.png"] },
};
export const viewport: Viewport = { themeColor: "#15211B", width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [c, h] = await Promise.all([cookies(), headers()]);
  const lang = langFrom(c.get("kp_lang")?.value, h.get("accept-language"));
  const theme = c.get("kp_theme")?.value;
  return (
    <html lang={htmlLang(lang)} data-lang={lang} data-theme={theme === "dark" || theme === "light" ? theme : undefined} className={`${rozha.variable} ${mukta.variable} ${plex.variable}`}>
      <body>
        <Prefs lang={lang} dict={dictFor(lang)}>{children}</Prefs>
      </body>
    </html>
  );
}
