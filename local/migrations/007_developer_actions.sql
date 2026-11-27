CREATE TABLE workspace_developer_actions (
    id INTEGER PRIMARY KEY,
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    developer_subject TEXT NOT NULL,
    developer_name TEXT NOT NULL,
    acting_subject TEXT NOT NULL,
    acting_name TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('project','activity','milestone','ops')),
    entity_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('create','update')),
    source_version TEXT NOT NULL,
    revision INTEGER
) STRICT;
