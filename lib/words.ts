// The browser's side of the words. The phone gets only the language on screen (from the page, or /i18n/<lang>
// when the reader switches), never all three dictionaries; lib/i18n.ts keeps those on the server.
import type { Key, Lang, Vars } from "./i18n";

export type Dict = Record<string, string>;
export const LANGS: Lang[] = ["en", "hi", "hinglish"];
export const htmlLang = (l: Lang) => (l === "hi" ? "hi" : "en-IN");

/** The language on screen, for code outside React (the fetch helper). Prefs keeps it current. */
let current: Dict = {};
export const setCurrentWords = (d: Dict) => {
  current = d;
};

export function fill(s: string, v?: Vars): string {
  return v ? s.replace(/\{(\w+)\}/g, (m, n) => (v[n] != null ? String(v[n]) : m)) : s;
}
export const hasWord = (k: string, d: Dict = current) => Object.prototype.hasOwnProperty.call(d, k);
/** The words for a key in the language on screen; the key itself if it has none. */
export const word = (k: Key | string, v?: Vars, d: Dict = current) => fill(d[k] ?? k, v);

/** The words for an API error: its key in this language when it sent one, else its English text. */
export function errText(j: { error?: string; code?: string } | null | undefined, t: (k: Key, v?: Vars) => string): string {
  if (j?.code && hasWord(j.code)) return t(j.code as Key);
  return j?.error || t("err.generic");
}
