CREATE TABLE workspace_project_creators (
    project_id TEXT PRIMARY KEY REFERENCES workspace_projects(id),
    subject TEXT NOT NULL
) STRICT;

CREATE INDEX workspace_creators_by_subject ON workspace_project_creators(subject,project_id);
