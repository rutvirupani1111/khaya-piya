// "Gemini se padhwao": the second reader for a hard bill, used only after the person taps "Haan, bhejo" for one
// photo. The photo is held in memory for this one request and handed to Gemini; neither the photo nor Gemini's
// answer is ever written to the database or the logs. The only row this route writes is its rate-limit counter.
import { GoogleGenAI } from "@google/genai";
import type { NextRequest } from "next/server";
import { MAX_BYTES, type BillRead } from "@/lib/billread";
import { BILL_SCHEMA, PROMPT, cleanRead, parseReply } from "@/lib/server/billread";
import { badOrigin, fail, ipHash, json, limited, tooMany, waitWords } from "@/lib/server/security";

export const runtime = "nodejs";
export const maxDuration = 30;

/** Flash first, Flash-Lite once if Flash fails. Both are on the free tier; either can be swapped by env without a code change. */
const MODELS = [process.env.GEMINI_MODEL || "gemini-3.6-flash", process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite"];
/** Per phone (salted daily IP hash) and for the whole app, so one day can never use up the project's free quota. */
const PER_IP_DAY = 10;
const ALL_DAY = Math.max(1, Number(process.env.GEMINI_DAILY_CAP) || 200);
/** Both tries together stay inside maxDuration, with room for the rate-limit queries. */
const TIMEOUT_MS = [16_000, 10_000];

const NOT_READ = "Gemini abhi nahi padh paaya, khud theek karo.";

let client: GoogleGenAI | null = null;
const gemini = (apiKey: string) => (client ??= new GoogleGenAI({ apiKey }));

/** The request body, but never more than MAX_BYTES of it: a bigger upload is cut off, not buffered. */
async function readPhoto(req: NextRequest): Promise<Buffer | "too_big" | null> {
  if (!req.body) return null;
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return "too_big";
    }
    parts.push(value);
  }
  return size ? Buffer.concat(parts) : null;
}

/** One try on one model. Throws on any model or network error, or when the reply is not the asked-for JSON. */
async function ask(ai: GoogleGenAI, model: string, data: string, timeout: number): Promise<BillRead> {
  const res = await ai.models.generateContent({
    model,
    contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data } }, { text: PROMPT }] }],
    config: {
      responseMimeType: "application/json",
      responseJsonSchema: BILL_SCHEMA,
      temperature: 0,
      httpOptions: { timeout },
    },
  });
  const read = cleanRead(parseReply(res.text));
  if (!read) throw new Error("bad_reply");
  return read;
}

export async function POST(req: NextRequest) {
  if (badOrigin(req)) return fail("bad_origin", 403);
  const key = process.env.GEMINI_API_KEY;
  if (!key) return fail("Gemini wala reader abhi chalu nahi hai. Lines khud theek karo.", 503);
  if (!/^image\/jpeg(;|$)/i.test(req.headers.get("content-type") ?? "")) return fail("Sirf JPEG photo chalegi.", 415);
  if (Number(req.headers.get("content-length") || 0) > MAX_BYTES) return fail("Photo 1.2 MB se badi hai.", 413);

  const ip = ipHash(req).toString("hex");
  const wait = (await limited(`bill-read:${ip}`, PER_IP_DAY, 86400)) || (await limited("bill-read:all", ALL_DAY, 86400));
  if (wait) return tooMany(wait, `Aaj ke Gemini reads khatam. Lines khud theek karo, ya ${waitWords(wait)} baad phir try karna.`);

  const photo = await readPhoto(req);
  if (photo === "too_big") return fail("Photo 1.2 MB se badi hai.", 413);
  // a JPEG starts FF D8 FF; anything else is not the photo the Counter sends
  if (!photo || photo.length < 3 || photo[0] !== 0xff || photo[1] !== 0xd8 || photo[2] !== 0xff) return fail("Ye JPEG photo nahi hai.", 415);
  const data = photo.toString("base64");

  const ai = gemini(key);
  for (let k = 0; k < MODELS.length; k++) {
    try {
      const read = await ask(ai, MODELS[k], data, TIMEOUT_MS[k]);
      if (!read.lines.length) return fail("Is photo mein bill ki lines nahi mili. Khud theek karo.", 422);
      return json(read);
    } catch (e) {
      // the status only: the photo and any text of the reply stay out of the logs
      const status = typeof e === "object" && e && "status" in e ? (e as { status: unknown }).status : e instanceof Error ? (e.message === "bad_reply" ? "bad_reply" : e.name) : "error";
      console.warn(`bill-read: ${MODELS[k]} failed (${String(status)})`);
    }
  }
  return fail(NOT_READ, 502);
}
