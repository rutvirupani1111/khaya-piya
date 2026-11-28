// UPI apps take the payee name (pn) as plain ASCII. People type their names in their own script, so the name
// shown on the page stays exactly as typed, and only the copy inside the upi:// link is spelled out in Latin letters.

const VOWEL: Record<string, string> = { "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo", "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऑ": "o", "ॲ": "e" };
const SIGN: Record<string, string> = { "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॅ": "e", "ॉ": "o" };
const CONS: Record<string, string> = {
  "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n", "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
  "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n", "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
  "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m", "य": "y", "र": "r", "ल": "l", "ळ": "l", "व": "v",
  "श": "sh", "ष": "sh", "स": "s", "ह": "h", "क़": "q", "ख़": "kh", "ग़": "gh", "ज़": "z", "ड़": "r", "ढ़": "rh", "फ़": "f", "य़": "y",
};
const VIRAMA = "्";
const NUKTA = "़";
const TAIL: Record<string, string> = { "ं": "n", "ँ": "n", "ः": "h" };

/** Devanagari to Latin letters, the way names are usually written: राहुल is Rahul, प्रिया is Priya. */
function deva(text: string) {
  const s = text.normalize("NFC");
  let out = "";
  for (let i = 0; i < s.length; i++) {
    let ch = s[i];
    if (s[i + 1] === NUKTA) ch += s[++i];
    if (CONS[ch]) {
      out += CONS[ch];
      const next = s[i + 1];
      if (next === VIRAMA) i++;
      else if (next && SIGN[next]) out += SIGN[s[++i]];
      // the inherent "a" is said between letters, not at the end of a word
      else if (next && (CONS[next] || TAIL[next])) out += "a";
      continue;
    }
    if (VOWEL[ch]) out += VOWEL[ch];
    else if (TAIL[ch]) out += TAIL[ch];
    else if (SIGN[ch]) out += SIGN[ch];
    else out += ch;
  }
  return out;
}

export function upiName(name: string, fallback = "KhayaPiya") {
  const latin = deva(name)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z .]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .slice(0, 40)
    .trim();
  return latin || fallback;
}
