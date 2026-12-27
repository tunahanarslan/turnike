import { useEffect, useState } from "react";
import { Args, Revealed } from "./Args.tsx";
import * as api from "./api.ts";
import { clock, useLanguage, useTexts } from "./texts.ts";

function CheckResult({ check }: { check: api.Check }) {
  const t = useTexts();
  if (!check.ok) {
    return (
      <p role="alert" className="bad">
        {t.checkBad(check.problem)}
      </p>
    );
  }
  return (
    <div role="status" className="good">
      <p>{t.checkOk(check.entries)}</p>
      {check.head && (
        <p className="quiet">
          {t.checkHead} <code>{`${check.head.seq}:${check.head.hash}`}</code>
        </p>
      )}
    </div>
  );
}

export function Log() {
  const t = useTexts();
  const language = useLanguage();
  const [search, setSearch] = useState("");
  const [entries, setEntries] = useState<api.Entry[] | null>(null);
  const [end, setEnd] = useState(false);
  const [check, setCheck] = useState<api.Check | "checking" | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    // Waits until the typing stops.
    const timer = setTimeout(async () => {
      try {
        const found = await api.logEntries(search);
        if (!current) return;
        setEntries(found);
        setEnd(found.length < 50);
        setFailed(false);
      } catch {
        if (current) setFailed(true);
      }
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [search]);

  async function older() {
    try {
      const found = await api.logEntries(search, entries?.at(-1)?.seq);
      setEntries((old) => [...(old ?? []), ...found]);
      setEnd(found.length < 50);
    } catch {
      setFailed(true);
    }
  }

  async function runCheck() {
    setCheck("checking");
    try {
      setCheck(await api.checkLog());
    } catch {
      setCheck(null);
      setFailed(true);
    }
  }

  return (
    <section>
      <div className="tools">
        <input
          type="search"
          aria-label={t.search}
          placeholder={t.search}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button type="button" onClick={runCheck} disabled={check === "checking"}>
          {check === "checking" ? t.checking : t.check}
        </button>
        <a href={`/api/report.csv?lang=${language}`} download>
          {t.report}
        </a>
      </div>
      {check && check !== "checking" && <CheckResult check={check} />}
      {failed && (
        <p role="alert" className="bad">
          {t.noConnection}
        </p>
      )}
      {entries?.length === 0 && <p className="empty">{t.nothingFound}</p>}
      {entries && entries.length > 0 && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>{t.time}</th>
                <th>{t.agent}</th>
                <th>{t.tool}</th>
                <th>{t.what}</th>
                <th>{t.who}</th>
                <th>{t.args}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.seq}>
                  <td>{entry.seq}</td>
                  <td className="when">{clock(language, entry.at)}</td>
                  <td>{entry.agent}</td>
                  <td>{entry.tool.replace("__", " / ")}</td>
                  <td>
                    <span className={`tag ${entry.event}`}>{t.events[entry.event]}</span>
                  </td>
                  <td>
                    {[entry.by ?? entry.rules?.join(", "), entry.detail].filter(Boolean).map((text, i) => (
                      <div key={i}>
                        <Revealed text={text ?? ""} />
                      </div>
                    ))}
                  </td>
                  <td>
                    {entry.args !== undefined && <Args args={entry.args as api.Hold["args"]} />}
                    {entry.found && (
                      <details>
                        <summary>{t.foundInAnswer}</summary>
                        {entry.found.map((text, i) => (
                          <p key={i}>
                            <Revealed text={text} />
                          </p>
                        ))}
                      </details>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {entries && entries.length > 0 && !end && (
        <button type="button" onClick={older}>
          {t.more}
        </button>
      )}
    </section>
  );
}
