import { useEffect, useState } from "react";
import { Args, Revealed } from "./Args.tsx";
import * as api from "./api.ts";
import { Digest } from "./Digest.tsx";
import { clock, type Language, relative, useLanguage, useTexts } from "./texts.ts";

type Outcome = "approvedNow" | "rejectedNow" | "notWaiting";

/** The same name as in src/holds.ts, which the page cannot import because it needs the database. */
const GATEWAY = "(turnike)";

export const parts = (tool: string) => {
  const at = tool.indexOf("__");
  return { server: tool.slice(0, at), name: tool.slice(at + 2) };
};

export const reasonsOf = (hold: api.Hold, language: Language) =>
  hold.reasons.flatMap((reason) => (reason ? [typeof reason === "string" ? reason : reason[language]] : []));

function Card({ hold, now, onAnswered }: { hold: api.Hold; now: number; onAnswered: (outcome: Outcome) => void }) {
  const t = useTexts();
  const language = useLanguage();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { server, name } = parts(hold.tool);

  async function send(how: "approve" | "reject") {
    setBusy(true);
    setFailed(false);
    try {
      await api.answer(hold, how, note);
      onAnswered(how === "approve" ? "approvedNow" : "rejectedNow");
    } catch (error) {
      if (error instanceof api.ApiError && error.status === 409) onAnswered("notWaiting");
      else setFailed(true);
      setBusy(false);
    }
  }

  const reasons = reasonsOf(hold, language);
  // The gateway asks about the tool itself. No agent waits for this answer.
  const aboutTool = hold.agent === GATEWAY;
  const title = aboutTool ? t.toolChanged(name, server) : t.wantsTo(hold.agent, name, server);
  return (
    <article className="card" aria-labelledby={`title-${hold.id}`}>
      <h2 id={`title-${hold.id}`}>
        {title.map((part, i) => (i % 2 === 0 && part !== undefined ? <strong key={i}>{part}</strong> : part))}
      </h2>
      <p className="quiet">
        {t.asked(relative(language, hold.createdAt, now))}, {t.ends(relative(language, hold.expiresAt, now))}
      </p>
      <Args args={hold.args} />
      <p className="reason">{reasons.length > 0 ? reasons.join(" ") : t.noRule}</p>
      <form onSubmit={(event) => event.preventDefault()}>
        <label>
          {t.note}
          <input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} autoComplete="off" />
        </label>
        <div className="buttons">
          <button type="button" className="approve" disabled={busy} onClick={() => send("approve")}>
            {busy ? t.sending : aboutTool ? t.acceptTool : t.approve}
          </button>
          <button type="button" className="reject" disabled={busy} onClick={() => send("reject")}>
            {aboutTool ? t.keepOff : t.reject}
          </button>
        </div>
      </form>
      {failed && (
        <p role="alert" className="bad">
          {t.failed}
        </p>
      )}
    </article>
  );
}

function Answered({ holds }: { holds: api.Hold[] }) {
  const t = useTexts();
  const language = useLanguage();
  if (holds.length === 0) return null;
  return (
    <section className="earlier">
      <h2>{t.earlier}</h2>
      <ul>
        {holds.map((hold) => (
          <li key={hold.id}>
            <details>
              <summary>
                <span className={`dot ${hold.status}`} />
                <span>
                  <strong>{hold.agent}</strong> {parts(hold.tool).name}
                </span>
                <span>{hold.status === "expired" && hold.decidedBy ? t.notUsed : t.status[hold.status]}</span>
                <time>{clock(language, hold.decidedAt ?? hold.expiresAt)}</time>
              </summary>
              <Args args={hold.args} />
              {hold.decidedBy && (
                <p className="quiet">
                  {hold.decidedBy}
                  {hold.note && ": "}
                  {hold.note && <Revealed text={hold.note} />}
                </p>
              )}
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

type WaitingProps = { holds: api.Hold[]; digest: api.Hold[]; now: number; reload: () => void };

export function Waiting({ holds, digest, now, reload }: WaitingProps) {
  const t = useTexts();
  const [outcomes, setOutcomes] = useState<Map<string, { hold: api.Hold; outcome: Outcome }>>(new Map());
  const [answered, setAnswered] = useState<api.Hold[]>([]);

  const ids = [...holds, ...digest].map((hold) => hold.id).join();
  // A changed list of waiting calls means that some were answered.
  useEffect(() => {
    api.answeredHolds().then(setAnswered, () => {});
  }, [ids]);

  // What I answered stays in its place as one line, so the next card does not jump under the mouse.
  const shown = new Map([
    ...[...outcomes].map(([id, { hold }]) => [id, hold] as const),
    ...holds.map((hold) => [hold.id, hold] as const),
  ]);
  const list = [...shown.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return (
    <>
      {holds.length === 0 && digest.length === 0 && outcomes.size === 0 && (
        <div className="empty">
          <p>{t.nothing}</p>
          <p className="quiet">{t.nothingMore}</p>
        </div>
      )}
      {list.map((hold) => {
        const done = outcomes.get(hold.id);
        if (done) {
          return (
            <p key={hold.id} role="status" className={`outcome ${done.outcome}`}>
              <strong>
                {hold.agent}, {parts(hold.tool).name}
              </strong>
              {hold.agent === GATEWAY && done.outcome !== "notWaiting"
                ? t[done.outcome === "approvedNow" ? "toolAccepted" : "toolStaysOff"]
                : t[done.outcome]}
            </p>
          );
        }
        return (
          <Card
            key={hold.id}
            hold={hold}
            now={now}
            onAnswered={(outcome) => {
              setOutcomes((old) => new Map(old).set(hold.id, { hold, outcome }));
              reload();
            }}
          />
        );
      })}
      <Digest holds={digest} now={now} reload={reload} />
      <Answered holds={answered} />
    </>
  );
}
