CREATE TABLE workspace_milestones (
    id TEXT PRIMARY KEY,
    source_version TEXT NOT NULL,
    status TEXT,
    due_on TEXT,
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TEXT NOT NULL,
    FOREIGN KEY (source_version,id) REFERENCES milestones(version,record_id)
) STRICT;

CREATE TABLE workspace_ops (
    id TEXT PRIMARY KEY,
    source_version TEXT NOT NULL,
    expires_on TEXT,
    note TEXT,
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TEXT NOT NULL,
    FOREIGN KEY (source_version,id) REFERENCES ops(version,record_id)
) STRICT;

CREATE VIEW "工作台阶段" AS
SELECT s."阶段记录ID", s."关联项目记录ID", p."项目名称", p."客户名称", s."阶段名称",
       coalesce(w.status,s."阶段状态") AS "阶段状态",
       nullif(coalesce(w.due_on,s."计划完成日期"),'') AS "计划完成日期",
       s."来源阶段原文", s."原工作表", s."原表行号",
       coalesce(w.revision,0) AS "修订号", w.updated_at AS "维护时间"
FROM "当前阶段" s LEFT JOIN workspace_milestones w ON w.id=s."阶段记录ID"
LEFT JOIN "工作台项目" p ON p."项目ID"=s."关联项目记录ID";

CREATE VIEW "工作台运维" AS
SELECT s."运维记录ID", s."关联项目记录ID", p."项目名称" AS "关联项目名称", s."原表项目名称",
       s."运维标题", s."客户名称", s."运维负责人",
       nullif(coalesce(w.expires_on,s."运维到期日"),'') AS "运维到期日",
       coalesce(w.note,s."备注") AS "备注", s."运维费（元）", s."服务器费（元）",
       s."原工作表", s."原表行号", coalesce(w.revision,0) AS "修订号", w.updated_at AS "维护时间"
FROM "当前运维" s LEFT JOIN workspace_ops w ON w.id=s."运维记录ID"
LEFT JOIN "工作台项目" p ON p."项目ID"=s."关联项目记录ID";
