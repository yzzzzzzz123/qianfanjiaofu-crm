DROP VIEW workspace_active_workhours;
ALTER TABLE workspace_workhours RENAME TO workspace_workhours_before_batches;

CREATE TABLE workspace_workhours (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id),
    member_id TEXT NOT NULL,
    member_name TEXT NOT NULL,
    contribution_role TEXT NOT NULL CHECK (contribution_role IN ('项目经理','开发','销售','其他')),
    work_date TEXT NOT NULL,
    hours REAL NOT NULL CHECK (hours > 0 AND hours <= 24),
    work_type TEXT NOT NULL CHECK (work_type IN ('需求','开发','交付实施','客户沟通','项目管理','其他')),
    content TEXT NOT NULL,
    recorder_subject TEXT NOT NULL,
    recorder_name TEXT NOT NULL,
    operator_subject TEXT NOT NULL,
    operator_name TEXT NOT NULL,
    request_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE(recorder_subject,request_id,member_id)
) STRICT;

INSERT INTO workspace_workhours SELECT * FROM workspace_workhours_before_batches;
DROP TABLE workspace_workhours_before_batches;
CREATE INDEX workhours_member_date ON workspace_workhours(member_id,work_date);
CREATE INDEX workhours_project_date ON workspace_workhours(project_id,work_date);
CREATE VIEW workspace_active_workhours AS SELECT r.* FROM workspace_workhours r
WHERE NOT EXISTS(SELECT 1 FROM workspace_deleted_records d WHERE d.kind='workhours' AND d.record_id=r.id);
