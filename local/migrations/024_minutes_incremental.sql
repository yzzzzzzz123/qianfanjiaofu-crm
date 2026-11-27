CREATE TABLE minutes_sync_progress (
    source_id TEXT PRIMARY KEY REFERENCES minutes_sources(id),
    flow_id TEXT NOT NULL,
    synced_until TEXT,
    window_start TEXT,
    window_end TEXT,
    cursor TEXT NOT NULL DEFAULT '',
    visited_cursors TEXT NOT NULL DEFAULT '[]',
    scanned_count INTEGER NOT NULL DEFAULT 0,
    failure_count INTEGER NOT NULL DEFAULT 0,
    next_run_at TEXT NOT NULL DEFAULT ''
) STRICT;

ALTER TABLE minutes_records ADD COLUMN artifact_checked_at TEXT NOT NULL DEFAULT '';
