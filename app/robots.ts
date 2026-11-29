import type { MetadataRoute } from "next";

/** The home page and the sample bill can be found; rooms, invites and drafts are private links. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: ["/", "/demo"], disallow: ["/r/", "/g/", "/bill/", "/api/", "/khata", "/login"] }],
    sitemap: "https://khaya-piya.vercel.app/sitemap.xml",
  };
}
