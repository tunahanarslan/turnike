import { Fragment, type ReactNode } from "react";
import type { Json } from "../../src/json.ts";
import { useTexts } from "./texts.ts";

/**
 * Characters that nobody sees but that change what a text means: a zero width space inside an address, or a mark that
 * turns the direction of the writing around, so that "exe.gpj" is shown as "jpg.exe". Line breaks and tabs are fine.
 */
const INVISIBLE = /([\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u00a0\u115f\u1160\u3164\uffa0])/u;

export function Revealed({ text }: { text: string }) {
  const t = useTexts();
  return text.split(INVISIBLE).map((part, i) => {
    if (part === "\n" || part === "\t" || !INVISIBLE.test(part)) return <Fragment key={i}>{part}</Fragment>;
    const code = `U+${part.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}`;
    return (
      <mark key={i} title={t.invisible}>
        {code}
      </mark>
    );
  });
}

/** Turns nested arguments into lines like `to.country`, because an approver should not have to read JSON. */
function lines(value: Json, path: string): [string, Json][] {
  if (value !== null && typeof value === "object") {
    const inner = Array.isArray(value)
      ? value.map((item, i) => [`${path}[${i + 1}]`, item] as const)
      : Object.entries(value).map(([name, item]) => [path ? `${path}.${name}` : name, item] as const);
    if (inner.length > 0) return inner.flatMap(([name, item]) => lines(item, name));
  }
  return [[path, value]];
}

export function Args({ args }: { args: { [name: string]: Json } }) {
  const t = useTexts();
  const all = Object.keys(args).length === 0 ? [] : lines(args, "");
  if (all.length === 0) return <p className="quiet">{t.noArgs}</p>;

  function show(value: Json): ReactNode {
    if (value === "") return <em>{t.emptyText}</em>;
    if (typeof value !== "string") return <b>{JSON.stringify(value)}</b>;
    // "250" and 250 are different arguments, so they must not look the same.
    const looksLikeOther = /^(true|false|null|-?\d[\d.e+-]*|\[\]|\{\})$/i.test(value);
    return (
      <>
        <Revealed text={value} />
        {looksLikeOther && <em> ({t.asText})</em>}
      </>
    );
  }
  return (
    <dl className="args">
      {all.map(([name, value], i) => (
        <div key={i}>
          <dt>
            <Revealed text={name} />
          </dt>
          <dd>{show(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
