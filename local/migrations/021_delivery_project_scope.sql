-- Scope the editable CRM to delivery projects. Source versions and original files remain available for reconciliation.
CREATE TABLE workspace_excluded_client_prefixes (
    prefix TEXT PRIMARY KEY CHECK(length(trim(prefix))>0)
) STRICT;
INSERT INTO workspace_excluded_client_prefixes VALUES ('销帮帮_'), ('销帮帮-');

CREATE VIEW workspace_excluded_project_ids AS
SELECT p.record_id AS id FROM projects p JOIN current_import c USING(version)
WHERE EXISTS (SELECT 1 FROM workspace_excluded_client_prefixes x WHERE instr(trim(p.client),x.prefix)=1)
UNION
SELECT w.id FROM workspace_projects w
WHERE EXISTS (SELECT 1 FROM workspace_excluded_client_prefixes x WHERE instr(trim(w.client),x.prefix)=1);

CREATE VIEW workspace_excluded_service_ids AS
SELECT o.record_id AS id FROM ops o JOIN current_import c USING(version)
WHERE EXISTS (SELECT 1 FROM workspace_excluded_client_prefixes x WHERE instr(trim(o.client),x.prefix)=1)
   OR o.project_id IN (SELECT id FROM workspace_excluded_project_ids)
UNION
SELECT w.id FROM workspace_services w WHERE w.project_id IN (SELECT id FROM workspace_excluded_project_ids)
   OR EXISTS (SELECT 1 FROM workspace_excluded_client_prefixes x WHERE instr(trim(json_extract(w.patch,'$.client')),x.prefix)=1);

DROP VIEW "工作台项目";
CREATE VIEW "工作台项目" AS
SELECT * FROM (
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
FROM workspace_projects WHERE source_version IS NULL
) AS r WHERE NOT EXISTS (SELECT 1 FROM workspace_excluded_project_ids x WHERE x.id=r.项目ID);

DROP VIEW "工作台运维";
CREATE VIEW "工作台运维" AS
SELECT * FROM (
SELECT s."运维记录ID", s."关联项目记录ID", p."项目名称" AS "关联项目名称", s."原表项目名称",
       s."运维标题", s."客户名称", s."运维负责人",
       nullif(coalesce(w.expires_on,s."运维到期日"),'') AS "运维到期日",
       coalesce(w.note,s."备注") AS "备注", s."运维费（元）", s."服务器费（元）",
       s."原工作表", s."原表行号", coalesce(w.revision,0) AS "修订号", w.updated_at AS "维护时间"
FROM "当前运维" s LEFT JOIN workspace_ops w ON w.id=s."运维记录ID"
LEFT JOIN "工作台项目" p ON p."项目ID"=s."关联项目记录ID"
) AS r WHERE NOT EXISTS (SELECT 1 FROM workspace_excluded_service_ids x WHERE x.id=r.运维记录ID);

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
AND NOT EXISTS(SELECT 1 FROM workspace_excluded_project_ids x WHERE x.id=s.关联项目记录ID)
UNION ALL
SELECT n.id,n.project_id,p.项目名称,p.客户名称,n.name,n.status,n.due_on,NULL,NULL,NULL,n.revision,n.updated_at,
  n.plan_start,n.owner_id,n.actual_date,n.deliverable
FROM workspace_plan_stages n JOIN 工作台项目 p ON p.项目ID=n.project_id WHERE n.local_stage=1
AND NOT EXISTS(SELECT 1 FROM workspace_plan_removals r WHERE r.stage_id=n.id AND r.project_id=n.project_id);

DROP VIEW 工作台跟进;
CREATE VIEW "工作台跟进" AS
SELECT a.id AS "记录ID", a.project_id AS "项目ID", coalesce(p."项目名称",w.name,h.name) AS "项目名称",
       a.kind AS "类型", a.body AS "内容", a.created_at AS "记录时间"
FROM workspace_activities a JOIN workspace_projects w ON w.id = a.project_id
LEFT JOIN "工作台项目" p ON p."项目ID" = a.project_id
LEFT JOIN projects h ON h.version = w.source_version AND h.record_id = w.id
WHERE NOT EXISTS(SELECT 1 FROM workspace_excluded_project_ids x WHERE x.id=a.project_id);

DROP VIEW workspace_active_services;
CREATE VIEW workspace_active_services AS SELECT r.* FROM workspace_service_rows r
WHERE NOT EXISTS(SELECT 1 FROM workspace_deleted_records d WHERE d.kind='ops' AND d.record_id=r.id)
AND NOT EXISTS(SELECT 1 FROM workspace_excluded_service_ids x WHERE x.id=r.id);

DROP VIEW workspace_active_payments;
CREATE VIEW workspace_active_payments AS SELECT r.* FROM workspace_payment_rows r
WHERE NOT EXISTS(SELECT 1 FROM workspace_deleted_records d WHERE d.kind='payments' AND d.record_id=r.id)
AND NOT EXISTS(SELECT 1 FROM workspace_excluded_project_ids x WHERE x.id=r.projectId);
