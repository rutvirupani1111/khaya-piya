import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: "https://khaya-piya.vercel.app/", changeFrequency: "monthly", priority: 1 },
    { url: "https://khaya-piya.vercel.app/demo", changeFrequency: "monthly", priority: 0.8 },
  ];
}
