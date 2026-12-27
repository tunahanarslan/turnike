import { expect, test } from "vitest";
import { canonical, fingerprint } from "../../src/json.ts";
import { mask, maskText } from "../../src/mask.ts";

test.each([
  ["password", "abc"],
  ["api_key", "abc"],
  ["apiKey", "abc"],
  ["db-password", "abc"],
  ["X-Access-Token", "abc"],
  ["Şifre", "abc"],
  ["ŞİFRE", "abc"],
])("the value of %s is hidden, whatever it is", (name, value) => {
  expect(mask({ [name]: value })).toEqual({ [name]: `[hidden: ${name}, 3 characters]` });
});

test("a secret that is a number or an object is hidden too", () => {
  expect(mask({ pin: 1234, credentials: { user: "a" } })).toEqual({
    pin: "[hidden: pin, 4 characters]",
    credentials: "[hidden: credentials, 12 characters]",
  });
});

test("names that only look similar stay readable", () => {
  const args = { tokens_used: 5, keyboard: "TR", passwordless: true, author: "Ayşe", shipping: "x" };
  expect(mask(args)).toEqual(args);
});

test.each([
  ["AWS key", `key AKIA${"A".repeat(16)} end`],
  ["GitHub token", `ghp_${"a1".repeat(18)}`],
  ["API key", `use sk-proj-${"a1".repeat(12)}`],
  ["web token", "eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl"],
  ["bearer token", "Authorization: Bearer abcdef0123456789"],
  ["private key", "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----"],
  ["password in address", "postgres://user:hunter22@db/shop"],
  ["password in text", "The password: hunter22"],
  ["password in text", "şifre=hunter22"],
  ["password in text", "ŞİFRE: hunter22"],
  ["password in text", "db_password=hunter22"],
])("%s is found in a text", (what, text) => {
  const masked = maskText(text);
  expect(masked).toContain(`[hidden: ${what}`);
  expect(masked).not.toMatch(/hunter22|a1a1|AAAA|abcdef|\nabc\n|c2lnbmF0dXJl/);
});

test("card numbers are hidden, other long numbers are not", () => {
  expect(maskText("card 4242 4242 4242 4242 ok")).toBe("card [hidden: card number, 19 characters] ok");
  expect(maskText("parcel 4242424242424241")).toBe("parcel 4242424242424241");
});

test("nothing an agent sends disappears without a trace", () => {
  const args = JSON.parse('{"__proto__": {"amount": 5000}, "a": [{"token": "x1"}]}');
  expect(canonical(mask(args))).toBe('{"__proto__":{"amount":5000},"a":[{"token":"[hidden: token, 2 characters]"}]}');
});

test("canonical text ignores the order of names and nothing else", () => {
  expect(canonical({ b: 1, a: { d: [2, 1], c: null } })).toBe(canonical({ a: { c: null, d: [2, 1] }, b: 1 }));
  expect(canonical({ a: [1, 2] })).not.toBe(canonical({ a: [2, 1] }));
  expect(canonical({ a: "1" })).not.toBe(canonical({ a: 1 }));
});

test("a fingerprint needs the key and the purpose", () => {
  expect(fingerprint("k1", "args", "x")).not.toBe(fingerprint("k2", "args", "x"));
  expect(fingerprint("k1", "args", "x")).not.toBe(fingerprint("k1", "log", "x"));
});
