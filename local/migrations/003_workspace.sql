-- Imported financial records remain immutable. Only locally maintained fields are stored here.
CREATE TABLE workspace_projects (
    id TEXT PRIMARY KEY,
    source_version TEXT,
    name TEXT,
    client TEXT,
    stage TEXT,
    owner TEXT,
    start_date TEXT,
    plan_end TEXT,
    note TEXT,
    revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT,
    FOREIGN KEY (source_version, id) REFERENCES projects(version, record_id),
    CHECK (source_version IS NOT NULL OR (name IS NOT NULL AND client IS NOT NULL AND owner IS NOT NULL))
) STRICT;

CREATE TABLE workspace_activities (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id),
    kind TEXT NOT NULL CHECK (kind IN ('跟进','沟通','风险')),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE INDEX workspace_activities_by_project ON workspace_activities(project_id, created_at DESC);

CREATE TABLE workspace_requests (
    id TEXT PRIMARY KEY,
    payload_hash TEXT NOT NULL,
    result_json TEXT NOT NULL CHECK (json_valid(result_json))
) STRICT;

CREATE VIEW "工作台项目" AS
SELECT p."项目记录ID" AS "项目ID",
       coalesce(w.name, p."项目名称") AS "项目名称",
       coalesce(w.client, p."客户名称") AS "客户名称",
       coalesce(w.stage, p."项目阶段") AS "项目阶段",
       coalesce(w.owner, p."负责PM") AS "负责人",
       w.start_date AS "开始日期", w.plan_end AS "计划完成日期",
       coalesce(w.note, p."备注") AS "备注",
       p."合同总额（元）", p."已回款金额（元）", p."原表行号",
       coalesce(w.revision, 0) AS "修订号", w.updated_at AS "维护时间"
FROM "当前项目" p LEFT JOIN workspace_projects w ON w.id = p."项目记录ID"
UNION ALL
SELECT id, name, client, stage, owner, start_date, plan_end, note, NULL, NULL,
       NULL, revision, updated_at
FROM workspace_projects WHERE source_version IS NULL;

CREATE VIEW "工作台跟进" AS
SELECT a.id AS "记录ID", a.project_id AS "项目ID", coalesce(p."项目名称",w.name,h.name) AS "项目名称",
       a.kind AS "类型", a.body AS "内容", a.created_at AS "记录时间"
FROM workspace_activities a JOIN workspace_projects w ON w.id = a.project_id
LEFT JOIN "工作台项目" p ON p."项目ID" = a.project_id
LEFT JOIN projects h ON h.version = w.source_version AND h.record_id = w.id;
