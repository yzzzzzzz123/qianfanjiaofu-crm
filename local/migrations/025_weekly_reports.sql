CREATE TABLE workspace_weekly_reports (
    manager_id TEXT NOT NULL, week TEXT NOT NULL, manager_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('draft','submitted')), entries TEXT NOT NULL CHECK(json_type(entries)='array'),
    revision INTEGER NOT NULL CHECK(revision>0), updated_at TEXT NOT NULL, PRIMARY KEY(manager_id,week)
) STRICT;
CREATE INDEX weekly_reports_week_status ON workspace_weekly_reports(week,status);
CREATE TABLE workspace_weekly_progress (
    id TEXT PRIMARY KEY, manager_id TEXT NOT NULL, project_id TEXT NOT NULL, kind TEXT NOT NULL,
    body TEXT NOT NULL, source_id TEXT, created_at TEXT NOT NULL
) STRICT;
CREATE INDEX weekly_progress_manager_time ON workspace_weekly_progress(manager_id,created_at);
