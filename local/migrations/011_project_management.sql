CREATE TABLE workspace_project_closures (
    project_id TEXT PRIMARY KEY REFERENCES workspace_projects(id),
    type TEXT NOT NULL,
    reason TEXT NOT NULL,
    closed_on TEXT NOT NULL
) STRICT;

CREATE TABLE workspace_management_log (
    id INTEGER PRIMARY KEY,
    project_id TEXT,
    action TEXT NOT NULL,
    operator TEXT NOT NULL,
    effective_member TEXT NOT NULL,
    details TEXT NOT NULL CHECK(json_valid(details)),
    recorded_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

ALTER TABLE workspace_projects ADD COLUMN details TEXT NOT NULL DEFAULT '{}' CHECK(json_type(details)='object');

CREATE TABLE workspace_settings (
    id INTEGER PRIMARY KEY CHECK(id=1),
    weights TEXT NOT NULL CHECK(json_type(weights)='object'),
    revision INTEGER NOT NULL
) STRICT;
INSERT INTO workspace_settings VALUES(1,'{"progress":30,"cost":20,"risk":20,"customer":15,"business":15}',0);
