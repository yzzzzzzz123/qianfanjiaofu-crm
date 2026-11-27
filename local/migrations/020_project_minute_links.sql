CREATE TABLE workspace_project_minute_links (
    source_id TEXT NOT NULL,
    external_id TEXT NOT NULL,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id),
    communication_id TEXT NOT NULL UNIQUE REFERENCES workspace_customer_records(id),
    confirmed_by TEXT NOT NULL,
    operated_by TEXT NOT NULL,
    confirmed_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    snapshot TEXT NOT NULL CHECK(json_type(snapshot)='object'),
    PRIMARY KEY (source_id,external_id),
    FOREIGN KEY(source_id,external_id) REFERENCES minutes_records(source_id,external_id)
) STRICT;
CREATE INDEX workspace_project_minute_links_project ON workspace_project_minute_links(project_id);
