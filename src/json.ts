import { createHmac } from "node:crypto";

/** A parsed JSON value. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = { [key: string]: Json };

/**
 * The same value always gives the same text: object keys are sorted, nothing else changes.
 * Approvals and the log compare texts, so {a, b} and {b, a} must not look different.
 */
export function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const parts = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key] as Json)}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * A keyed fingerprint. With a plain SHA-256, someone who reads the database could guess a short secret
 * and check the guess, or rebuild the log chain after changing it. Both need the key here.
 */
export function fingerprint(key: string, purpose: string, text: string): string {
  return createHmac("sha256", key).update(`${purpose}\n${text}`).digest("hex");
}

export const isObject = (value: Json | undefined): value is { [key: string]: Json } =>
  value !== null && typeof value === "object" && !Array.isArray(value);
