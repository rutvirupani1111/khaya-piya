import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { sql } from "../db";
import { tr, type Key } from "../i18n";

export const sha256 = (s: string) => createHash("sha256").update(s).digest();
export const token = (n = 32) => randomBytes(n).toString("base64url");

const CROCK = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 7-char Crockford base32 code, uniform via crypto.randomInt (rejection sampling inside). */
export function roomCode(len = 7) {
  let s = "";
  for (let i = 0; i < len; i++) s += CROCK[randomInt(32)];
  return s;
}

export function ipHash(req: Pick<NextRequest, "headers"> | { headers: { get(name: string): string | null } }) {
  const ip = (req.headers.get("x-forwarded-for") || "0.0.0.0").split(",")[0].trim();
  const day = new Date().toISOString().slice(0, 10); // rotating salt: daily
  return sha256(`${process.env.IP_SALT || "kp"}:${day}:${ip}`);
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
}
export const fail = (msg: string, status = 400) => json({ error: msg }, status);
/** An error the phone shows in its own language: the key travels with the English words. */
export const failK = (code: Key, status = 400, extra: Record<string, unknown> = {}) => json({ error: tr("en", code), code, ...extra }, status);

/** Same-origin check for every POST (CSRF). */
export function badOrigin(req: NextRequest) {
  const o = req.headers.get("origin");
  if (!o) return true;
  try {
    return new URL(o).host !== req.headers.get("host");
  } catch {
    return true;
  }
}

/**
 * For plain HTML form posts. Browsers may send `Origin: null` from a page with a strict referrer policy, so a
 * missing or null Origin is accepted only when the browser itself says the request came from this site.
 */
export function badFormOrigin(req: NextRequest) {
  if (!badOrigin(req)) return false;
  const o = req.headers.get("origin");
  return !((!o || o === "null") && req.headers.get("sec-fetch-site") === "same-origin");
}

const MAX_JSON = 32 * 1024;
/**
 * A JSON body of at most `max` bytes (32 KB unless a route needs more). A bigger one is refused from its
 * Content-Length, or as soon as it streams past the limit.
 */
export async function readJson(req: NextRequest, max = MAX_JSON): Promise<unknown> {
  if (Number(req.headers.get("content-length") || 0) > max) throw new Error("too_large");
  if (!req.body) return {};
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error("too_large");
    }
    chunks.push(value);
  }
  const t = new TextDecoder().decode(Buffer.concat(chunks));
  return JSON.parse(t || "{}");
}

/**
 * Fixed-window counter in Postgres. Returns 0 while the caller is within the limit, otherwise the seconds left
 * until the window resets (so `if (await limited(...))` still reads as "over the limit").
 */
export async function limited(bucket: string, max: number, windowSec: number): Promise<number> {
  const rows = await sql<{ count: number; left: string }>(
    `insert into rate_limits (bucket, window_start, count)
     values ($1, to_timestamp(floor(extract(epoch from now()) / $2) * $2), 1)
     on conflict (bucket, window_start) do update set count = rate_limits.count + 1
     returning count, ceil(extract(epoch from (window_start + make_interval(secs => $2::float8) - now())))::int as left`,
    [bucket, windowSec],
  );
  const r = rows[0];
  return r && r.count > max ? Math.max(1, Number(r.left) || 1) : 0;
}

/** How long to wait, in plain words. */
export function waitWords(sec: number) {
  if (sec < 90) return `${Math.max(1, Math.round(sec))} seconds`;
  const min = Math.ceil(sec / 60);
  if (min < 90) return `${min} minutes`;
  const hr = Math.ceil(sec / 3600);
  if (hr < 36) return `${hr} hours`;
  return `${Math.ceil(sec / 86400)} days`;
}

/** 429 with the real wait, in the message and in Retry-After. */
export const tooMany = (retrySec = 60, msg?: string) =>
  json({ error: msg ?? `${tr("en", "err.slow")} (${waitWords(retrySec)})`, code: msg ? undefined : "err.slow", retryAfter: retrySec }, 429, { "Retry-After": String(Math.ceil(retrySec)) });

export function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(pw, salt, 32).toString("hex")}`;
}
export function checkPassword(pw: string, stored: string | null) {
  if (!stored) return false;
  const [s, h] = stored.split(":");
  const got = scryptSync(pw, Buffer.from(s, "hex"), 32);
  const want = Buffer.from(h, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

export const DEV_COOKIE = "kp_dev";
export const hostCookie = (code: string) => `kp_host_${code}`;
export const VPA_RX = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
/** A payee name as people write it: any script's letters, spaces, dots, apostrophes and hyphens. */
export const PAYEE_RX = /^[\p{L}\p{M} .'’-]{1,40}$/u;

/**
 * JSON for a jsonb column. Text cut short on a phone can end in half an emoji (a lone surrogate), and a request can
 * carry a NUL character: Postgres refuses both inside JSON, which would fail the whole write. Each becomes U+FFFD.
 */
export function jsonb(v: unknown): string {
  return JSON.stringify(v).replace(/\\\\|\\u(?:d[89a-f][0-9a-f]{2}|0000)/g, (m) => (m === "\\\\" ? m : "\\ufffd"));
}

/** Words typed on a phone, without any half emoji, control characters or spaces at the ends. */
export const cleanText = (s: string) => s.replace(/[\p{Cs}\p{Cc}]/gu, "").trim();
/** The same, cut to n characters without leaving half an emoji at the cut. */
export const clipText = (s: string, n: number) => cleanText(s).slice(0, n).replace(/[\uD800-\uDBFF]$/, "").trim();

/**
 * A request body with every string cleaned of half emoji and control characters (a NUL fails any Postgres write),
 * before it is checked: names, descriptions and UPI IDs never need them.
 */
export function cleanDeep(v: unknown): unknown {
  if (typeof v === "string") return v.replace(/[\p{Cs}\p{Cc}]/gu, "");
  if (Array.isArray(v)) return v.map(cleanDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleanDeep(x)]));
  return v;
}
