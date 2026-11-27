CREATE TABLE minutes_sources (
    id TEXT PRIMARY KEY,
    owner_subject TEXT NOT NULL,
    corp_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    union_id TEXT,
    account_name TEXT NOT NULL,
    organization TEXT NOT NULL,
    credential_ref TEXT UNIQUE,
    flow_id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL DEFAULT 1,
    last_sync_at TEXT,
    UNIQUE (corp_id, user_id)
) STRICT;
CREATE INDEX minutes_sources_owner ON minutes_sources(owner_subject);

CREATE TABLE minutes_records (
    source_id TEXT NOT NULL REFERENCES minutes_sources(id),
    external_id TEXT NOT NULL,
    title TEXT NOT NULL,
    date TEXT NOT NULL,
    summary TEXT NOT NULL,
    keywords TEXT NOT NULL,
    todos TEXT NOT NULL,
    url TEXT NOT NULL,
    PRIMARY KEY (source_id, external_id)
) STRICT;
CREATE INDEX minutes_records_date ON minutes_records(date DESC);

CREATE TABLE minutes_authorizations (
    owner_subject TEXT PRIMARY KEY,
    flow_id TEXT NOT NULL UNIQUE,
    url TEXT,
    user_code TEXT,
    expires_at TEXT NOT NULL
) STRICT;

-- Retain private directory references across a failed cleanup, never the credentials themselves.
CREATE TABLE minutes_retired_credentials (
    credential_ref TEXT PRIMARY KEY,
    owner_subject TEXT NOT NULL
) STRICT;

CREATE TABLE minutes_actions (
    id INTEGER PRIMARY KEY,
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    operator_subject TEXT NOT NULL,
    operator_name TEXT NOT NULL,
    owner_subject TEXT NOT NULL,
    owner_name TEXT NOT NULL,
    operation TEXT NOT NULL CHECK(operation IN ('authorize','connect','cancel','sync','disconnect')),
    target_id TEXT NOT NULL,
    imported_count INTEGER
) STRICT;
