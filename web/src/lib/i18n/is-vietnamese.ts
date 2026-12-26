/**
 * Is this string already Vietnamese? (G42-E)
 *
 * The page translator treats every text node as English. On the hand-written
 * /vi pages it sent Vietnamese copy to an "English → Vietnamese" prompt, and
 * the model answered in English: the hero of /vi read "Understand the business
 * before investing." The translator (client and server) now leaves a string
 * alone when at least a fifth of its words carry Vietnamese letters — enough
 * for real copy with English product names in it, and more than an English
 * sentence with one Vietnamese name.
 */
const VI_LETTER = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/i;
const MIN_SHARE = 0.2;

export function isVietnamese(text: string): boolean {
  const words = text.normalize("NFC").match(/\p{L}+/gu) ?? [];
  if (words.length === 0) return false;
  return words.filter((w) => VI_LETTER.test(w)).length / words.length >= MIN_SHARE;
}
