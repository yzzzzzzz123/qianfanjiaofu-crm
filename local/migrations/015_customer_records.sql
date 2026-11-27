CREATE TABLE workspace_customer_records (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('comms','risks','customerIssues')),
    project_id TEXT NOT NULL REFERENCES workspace_projects(id),
    source_comm_id TEXT,
    details TEXT NOT NULL CHECK (json_type(details)='object'),
    revision INTEGER NOT NULL CHECK (revision>0),
    CHECK (kind='risks' OR source_comm_id IS NULL)
) STRICT;
CREATE INDEX workspace_customer_by_project ON workspace_customer_records(project_id,kind);
CREATE UNIQUE INDEX workspace_risk_from_comm ON workspace_customer_records(source_comm_id) WHERE source_comm_id IS NOT NULL;
CREATE UNIQUE INDEX workspace_issue_per_project ON workspace_customer_records(project_id) WHERE kind='customerIssues';

CREATE TABLE workspace_customer_evidence (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id),
    file_name TEXT NOT NULL,
    content BLOB NOT NULL,
    checksum TEXT NOT NULL,
    UNIQUE(project_id,file_name,checksum)
) STRICT;
