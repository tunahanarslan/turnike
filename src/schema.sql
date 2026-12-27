-- Runs at every start. Every statement can run again without changing anything.

-- One row per event. The hash covers the text of the entry and the hash of the row before it.
CREATE TABLE IF NOT EXISTS log (
  seq   bigint PRIMARY KEY,
  entry text   NOT NULL,
  hash  text   NOT NULL
);

-- Stops mistakes and simple attacks. The owner of the table can still remove this trigger,
-- which is why the hashes exist.
CREATE OR REPLACE FUNCTION log_is_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the log is append only';
END $$;
CREATE OR REPLACE TRIGGER log_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON log
  FOR EACH STATEMENT EXECUTE FUNCTION log_is_append_only();

-- Calls that wait, or waited, for a person. The arguments are masked. args_hash is the fingerprint of the real ones.
CREATE TABLE IF NOT EXISTS holds (
  id             uuid        PRIMARY KEY,
  status         text        NOT NULL CHECK (status IN ('waiting', 'approved', 'rejected', 'expired', 'used')),
  agent          text        NOT NULL,
  tool           text        NOT NULL,
  args           text        NOT NULL,
  args_hash      text        NOT NULL,
  rules          text        NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  decided_at     timestamptz,
  decided_by     text,
  note           text,
  usable_until   timestamptz,
  told_agent     boolean     NOT NULL DEFAULT false
);
-- digest_at: when a call of low risk is asked about, together with others. Empty means at once.
ALTER TABLE holds ADD COLUMN IF NOT EXISTS digest_at timestamptz;
ALTER TABLE holds ADD COLUMN IF NOT EXISTS notified_at timestamptz;
CREATE INDEX IF NOT EXISTS holds_same_call ON holds (agent, tool, args_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS holds_open ON holds (status) WHERE status IN ('waiting', 'approved');

-- What the tools of the servers looked like. Without accepted_by, the definition waits for a person.
CREATE TABLE IF NOT EXISTS tool_definitions (
  tool        text NOT NULL,
  hash        text NOT NULL,
  definition  text NOT NULL,
  accepted_by text,
  accepted_at timestamptz,
  PRIMARY KEY (tool, hash)
);

-- How often a limited rule was used on a day (UTC).
CREATE TABLE IF NOT EXISTS daily_use (
  day   date NOT NULL,
  agent text NOT NULL,
  rule  text NOT NULL,
  used  int  NOT NULL,
  PRIMARY KEY (day, agent, rule)
);

-- How much a task, or an agent on one day, has used.
CREATE TABLE IF NOT EXISTS spending (
  agent   text        NOT NULL,
  scope   text        NOT NULL,
  calls   int         NOT NULL,
  cost    numeric     NOT NULL,
  last_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent, scope)
);

-- Signed in approvers, and sign ins that have started. The id itself is only in the cookie.
CREATE TABLE IF NOT EXISTS sessions (
  id_hash    text        PRIMARY KEY,
  data       text        NOT NULL,
  expires_at timestamptz NOT NULL
);
