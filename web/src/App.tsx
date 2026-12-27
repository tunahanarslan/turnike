import { useCallback, useEffect, useState } from "react";
import * as api from "./api.ts";
import { Log } from "./Log.tsx";
import { type Language, LanguageProvider, texts } from "./texts.ts";
import { Waiting } from "./Waiting.tsx";

const LANGUAGE = "turnike-language";

function firstLanguage(): Language {
  const saved = localStorage.getItem(LANGUAGE);
  if (saved === "en" || saved === "tr") return saved;
  return navigator.language.startsWith("tr") ? "tr" : "en";
}

function Mark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 16 6 10M16 16l10-6M16 16v11" />
      <circle cx="16" cy="16" r="3.4" />
    </svg>
  );
}

function SignIn({ language }: { language: Language }) {
  const t = texts[language];
  const error = new URLSearchParams(location.search).get("error");
  return (
    <main className="sign-in">
      <p>{t.signInWhy}</p>
      {error && (
        <p role="alert" className="bad">
          {error === "role" ? t.errorRole : t.errorSignIn}
        </p>
      )}
      <a className="button" href="/auth/sign-in">
        {t.signIn}
      </a>
    </main>
  );
}

export function App() {
  const [language, setLanguage] = useState(firstLanguage);
  const [name, setName] = useState<string | null | undefined>(undefined);
  const [holds, setHolds] = useState<api.Hold[] | null>(null);
  const [digest, setDigest] = useState<api.Hold[]>([]);
  const [now, setNow] = useState(Date.now);
  const [connected, setConnected] = useState(true);
  const [page, setPage] = useState(location.hash === "#log" ? "log" : "waiting");
  const t = texts[language];

  const load = useCallback(async () => {
    try {
      const [waiting, collected] = await Promise.all([api.waitingHolds(), api.digestHolds()]);
      setHolds(waiting);
      setDigest(collected);
      setNow(Date.now());
      setConnected(true);
    } catch (error) {
      if (error instanceof api.ApiError && error.status === 401) setName(null);
      else setConnected(false);
    }
  }, []);

  useEffect(() => {
    api.me().then(
      (person) => setName(person.name),
      (error) => (error instanceof api.ApiError && error.status === 401 ? setName(null) : setConnected(false)),
    );
  }, []);

  useEffect(() => {
    if (!name) return;
    void load();
    const timer = setInterval(load, 2_000);
    return () => clearInterval(timer);
  }, [name, load]);

  useEffect(() => {
    const follow = () => setPage(location.hash === "#log" ? "log" : "waiting");
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);

  // However many calls are in it, the summary is one thing to do.
  const summaryIsDue = digest.some((hold) => Date.parse(hold.digestAt ?? "") <= now);
  const count = (holds?.length ?? 0) + (summaryIsDue ? 1 : 0);
  useEffect(() => {
    document.documentElement.lang = language;
    document.title = name && count > 0 ? `(${count}) Turnike` : "Turnike";
  }, [language, name, count]);

  function switchLanguage() {
    const next = language === "en" ? "tr" : "en";
    localStorage.setItem(LANGUAGE, next);
    setLanguage(next);
  }

  async function signOut() {
    try {
      await api.signOut();
      setName(null);
      setHolds(null);
    } catch {
      setConnected(false);
    }
  }

  return (
    <LanguageProvider value={language}>
      <header>
        <span className="brand">
          <Mark />
          Turnike
        </span>
        {name && (
          <nav>
            <a href="#waiting" aria-current={page === "waiting" ? "page" : undefined}>
              {t.waiting}
              {count > 0 && <span className="count">{count}</span>}
            </a>
            <a href="#log" aria-current={page === "log" ? "page" : undefined}>
              {t.log}
            </a>
          </nav>
        )}
        <span className="right">
          <button type="button" className="plain" onClick={switchLanguage} lang={language === "en" ? "tr" : "en"}>
            {t.language}
          </button>
          {name && (
            <>
              <span className="name">{name}</span>
              <button type="button" className="plain" onClick={signOut}>
                {t.signOut}
              </button>
            </>
          )}
        </span>
      </header>
      {!connected && (
        <p role="alert" className="banner">
          {t.noConnection}
        </p>
      )}
      {name === null && <SignIn language={language} />}
      {name && (
        <main className={page}>
          {page === "log" ? <Log /> : holds && <Waiting holds={holds} digest={digest} now={now} reload={load} />}
        </main>
      )}
    </LanguageProvider>
  );
}
