import type { Json } from "./json.ts";

/** Argument names whose value is a secret whatever it looks like. */
const SECRET_NAME =
  /^(.*[_-])?(password|passwd|pwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credentials?|cookie|session[_-]?id|cvv|cvc|pin|parola|[sş][iİ]fre)$/iu;

/** Texts that are secrets whatever the argument is called. */
const SECRET_TEXT: [string, RegExp][] = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ["AWS key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/g],
  ["Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ["API key", /\b(?:sk|rk|pk)[-_](?:live|test|ant|proj)?[-_A-Za-z0-9]{20,}/g],
  ["web token", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g],
  ["bearer token", /(?<=\bbearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi],
  ["password in address", /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+(?=@)/gi],
  [
    "password in text",
    /(?<=(?:password|passwd|pwd|parola|[sş][iİ]fre|api[_-]?key|secret|token)\s*[:=]\s*["']?)[^\s"',;]{4,}/giu,
  ],
];

const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;

/** The check digit every payment card number has. Keeps order numbers and phone numbers readable. */
function isCardNumber(text: string): boolean {
  const digits = text.replace(/\D/g, "");
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

const hidden = (what: string, length: number) => `[hidden: ${what}, ${length} characters]`;

export function maskText(text: string): string {
  let masked = text;
  for (const [what, pattern] of SECRET_TEXT) {
    masked = masked.replace(pattern, (found) => hidden(what, found.length));
  }
  return masked.replace(CARD, (found) => (isCardNumber(found) ? hidden("card number", found.length) : found));
}

/** A copy that is safe to store and to show: same shape, secrets replaced by a note of what was there. */
export function mask(value: Json, name = ""): Json {
  if (value !== null && value !== "" && SECRET_NAME.test(name)) {
    return hidden(name, typeof value === "string" ? value.length : JSON.stringify(value).length);
  }
  if (typeof value === "string") return maskText(value);
  if (Array.isArray(value)) return value.map((item) => mask(item));
  if (value !== null && typeof value === "object") {
    // fromEntries keeps a key called __proto__. A plain assignment would silently drop it.
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [maskText(key), mask(item, key)]));
  }
  return value;
}
