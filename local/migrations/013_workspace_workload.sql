CREATE TABLE workspace_workloads (
  project_id TEXT PRIMARY KEY REFERENCES workspace_projects(id),
  items TEXT NOT NULL CHECK(json_valid(items)),
  baseline TEXT CHECK(baseline IS NULL OR json_valid(baseline)),
  revision INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE workspace_workload_files (
  project_id TEXT NOT NULL REFERENCES workspace_projects(id),
  file_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  content BLOB NOT NULL,
  PRIMARY KEY(project_id,file_id)
) STRICT;
CREATE TABLE workspace_workload_history (
  id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id),
  entry TEXT NOT NULL CHECK(json_valid(entry))
) STRICT;
CREATE INDEX workspace_workload_history_project ON workspace_workload_history(project_id,id);
CREATE TABLE workspace_estimates (
  project_id TEXT PRIMARY KEY REFERENCES workspace_projects(id),
  days REAL NOT NULL CHECK(days>=0)
) STRICT;
