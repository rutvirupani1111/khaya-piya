"use client";
// Small fetch helper for the signed-in screens: JSON in, JSON out, the server's error in the reader's language.
import { langFrom, tr, hasKey } from "./i18n";

const lang = () => langFrom(typeof document !== "undefined" ? document.documentElement.dataset.lang : undefined);
export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, method: "GET" | "POST" | "PATCH" | "DELETE" = "GET", body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new ApiError(tr(lang(), "err.network"), 0);
  }
  const j = (await r.json().catch(() => ({}))) as T & { error?: string; code?: string; names?: string[] };
  if (!r.ok) {
    const msg = j.code && hasKey(j.code) ? `${j.names?.length ? `${j.names.join(", ")}: ` : ""}${tr(lang(), j.code)}` : j.error || tr(lang(), "err.generic");
    throw new ApiError(msg, r.status);
  }
  return j;
}

export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
/** "29 Nov, 9:41 pm" in India time: when someone changed something others rely on. */
export const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
