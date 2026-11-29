import { cookies, headers } from "next/headers";
import { langFrom, tr, type Key, type Lang, type Vars } from "../i18n";

/** The reader's language on the server: their choice in the cookie, else their phone's language. */
export async function serverLang(): Promise<{ lang: Lang; t: (k: Key, v?: Vars) => string }> {
  const [c, h] = await Promise.all([cookies(), headers()]);
  const lang = langFrom(c.get("kp_lang")?.value, h.get("accept-language"));
  return { lang, t: (k, v) => tr(lang, k, v) };
}
