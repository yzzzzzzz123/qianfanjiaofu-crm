CREATE TABLE workspace_member_status (
    kind TEXT NOT NULL CHECK (kind IN ('account','person')),
    entity_id TEXT NOT NULL,
    active INTEGER NOT NULL CHECK(active IN (0,1)),
    revision INTEGER NOT NULL CHECK (revision > 0),
    edited_by TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (kind, entity_id)
) STRICT;
CREATE TABLE workspace_member_status_log (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    active INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    actor TEXT NOT NULL,
    operator TEXT NOT NULL,
    occurred_at TEXT NOT NULL
) STRICT;
