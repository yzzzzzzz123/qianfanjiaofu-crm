CREATE TABLE workspace_plan_removals (
  stage_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id),
  original_json TEXT NOT NULL CHECK(json_valid(original_json)),
  actor TEXT NOT NULL,
  owner_subject TEXT,
  operator_subject TEXT,
  operator_name TEXT,
  removed_at TEXT NOT NULL
) STRICT;
DROP VIEW 工作台阶段;
CREATE VIEW 工作台阶段 AS
SELECT s.阶段记录ID,s.关联项目记录ID,p.项目名称,p.客户名称,coalesce(n.name,s.阶段名称) AS 阶段名称,
  coalesce(n.status,w.status,s.阶段状态) AS 阶段状态,
  nullif(coalesce(n.due_on,w.due_on,s.计划完成日期),'') AS 计划完成日期,s.来源阶段原文,s.原工作表,s.原表行号,
  coalesce(n.revision,w.revision,0) AS 修订号,coalesce(n.updated_at,w.updated_at) AS 维护时间,
  n.plan_start AS 计划开始日期,n.owner_id AS 负责人ID,n.actual_date AS 实际完成日期,n.deliverable AS 交付物
FROM 当前阶段 s LEFT JOIN workspace_milestones w ON w.id=s.阶段记录ID
LEFT JOIN workspace_plan_stages n ON n.id=s.阶段记录ID AND n.project_id=s.关联项目记录ID
LEFT JOIN 工作台项目 p ON p.项目ID=s.关联项目记录ID
WHERE NOT EXISTS(SELECT 1 FROM workspace_plan_removals r WHERE r.stage_id=s.阶段记录ID AND r.project_id=s.关联项目记录ID)
UNION ALL
SELECT n.id,n.project_id,p.项目名称,p.客户名称,n.name,n.status,n.due_on,NULL,NULL,NULL,n.revision,n.updated_at,
  n.plan_start,n.owner_id,n.actual_date,n.deliverable
FROM workspace_plan_stages n JOIN 工作台项目 p ON p.项目ID=n.project_id WHERE n.local_stage=1
AND NOT EXISTS(SELECT 1 FROM workspace_plan_removals r WHERE r.stage_id=n.id AND r.project_id=n.project_id);
