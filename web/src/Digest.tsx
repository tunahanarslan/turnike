import { useState } from "react";
import { Args } from "./Args.tsx";
import * as api from "./api.ts";
import { clock, useLanguage, useTexts } from "./texts.ts";
import { parts, reasonsOf } from "./Waiting.tsx";

/** All calls of low risk on one card. Nothing is marked at first, so nobody approves a call that came in while reading. */
function Summary({ holds, reload }: { holds: api.Hold[]; reload: () => void }) {
  const t = useTexts();
  const language = useLanguage();
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ how: "approve" | "reject"; done: number; missed: number } | "failed" | null>(
    null,
  );

  const kinds = new Map<string, api.Hold[]>();
  for (const hold of holds) {
    const kind = JSON.stringify([hold.agent, hold.tool, hold.rules]);
    kinds.set(kind, [...(kinds.get(kind) ?? []), hold]);
  }
  const chosen = holds.filter((hold) => marked.has(hold.id));

  function mark(some: api.Hold[], on: boolean) {
    const next = new Set(marked);
    for (const { id } of some) on ? next.add(id) : next.delete(id);
    setMarked(next);
  }

  async function send(how: "approve" | "reject") {
    setBusy(true);
    setResult(null);
    try {
      setResult({ how, ...(await api.answerMany(chosen, how, note)) });
      setMarked(new Set());
      setNote("");
      reload();
    } catch {
      setResult("failed");
    }
    setBusy(false);
  }

  return (
    <article className="card" aria-labelledby="summary">
      <h2 id="summary">{t.summary(holds.length)}</h2>
      {[...kinds].map(([kind, same]) => {
        const [first] = same as [api.Hold];
        const { server, name } = parts(first.tool);
        const all = same.every((hold) => marked.has(hold.id));
        return (
          <section key={kind} className="kind">
            <h3>
              <label className="mark">
                <input type="checkbox" checked={all} disabled={busy} onChange={() => mark(same, !all)} />
                <span>
                  {same.length} × <strong>{first.agent}</strong>, <strong>{name}</strong> / {server}
                </span>
              </label>
            </h3>
            <p className="reason">{reasonsOf(first, language).join(" ")}</p>
            <ul>
              {same.map((hold, i) => (
                <li key={hold.id}>
                  <input
                    type="checkbox"
                    aria-label={t.markOne(i + 1, name)}
                    checked={marked.has(hold.id)}
                    disabled={busy}
                    onChange={() => mark([hold], !marked.has(hold.id))}
                  />
                  <Args args={hold.args} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <form onSubmit={(event) => event.preventDefault()}>
        <label>
          {t.note}
          <input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} autoComplete="off" />
        </label>
        <div className="buttons">
          <button
            type="button"
            className="approve"
            disabled={busy || chosen.length === 0}
            onClick={() => send("approve")}
          >
            {busy ? t.sending : t.approveMany(chosen.length)}
          </button>
          <button
            type="button"
            className="reject"
            disabled={busy || chosen.length === 0}
            onClick={() => send("reject")}
          >
            {t.rejectMany(chosen.length)}
          </button>
        </div>
      </form>
      {result === "failed" && (
        <p role="alert" className="bad">
          {t.failedMany}
        </p>
      )}
      {result && result !== "failed" && (
        <p role="status" className="quiet">
          {t.answeredMany(result.how, result.done, result.missed)}
        </p>
      )}
    </article>
  );
}

export function Digest({ holds, now, reload }: { holds: api.Hold[]; now: number; reload: () => void }) {
  const t = useTexts();
  const language = useLanguage();
  const [early, setEarly] = useState(false);
  const due = holds.filter((hold) => Date.parse(hold.digestAt ?? "") <= now);
  const later = holds.filter((hold) => !due.includes(hold));
  const shown = early ? holds : due;
  return (
    <>
      {later.length > 0 && (
        <p className="quiet">
          {t.collected(later.length, clock(language, later[0]?.digestAt ?? ""))}{" "}
          <button type="button" className="plain" onClick={() => setEarly(!early)}>
            {early ? t.showLater : t.showNow}
          </button>
        </p>
      )}
      {shown.length > 0 && <Summary holds={shown} reload={reload} />}
    </>
  );
}
