CREATE TABLE workspace_services (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES workspace_projects(id),
    imported INTEGER NOT NULL CHECK(imported IN (0,1)),
    manager_id TEXT,
    patch TEXT NOT NULL CHECK(json_type(patch)='object'),
    revision INTEGER NOT NULL CHECK(revision>0)
) STRICT;
CREATE INDEX workspace_services_by_project ON workspace_services(project_id);

CREATE VIEW workspace_service_rows AS
WITH base AS (
    SELECT s.运维记录ID AS id,s.关联项目记录ID AS projectId,s.运维标题 AS name,s.客户名称 AS client,s.原表项目名称 AS projectName,
      s.运维负责人 AS owner,s.运维到期日 AS expiresOn,s."运维费（元）" AS fee,s."服务器费（元）" AS serverFee,
      s.原表行号 AS sourceRow,s.备注 AS note,s.修订号 AS revision,
      json_extract(o.record_json,'$.fields.服务范围') AS scope
    FROM 工作台运维 s JOIN current_import c JOIN ops o ON o.version=c.version AND o.record_id=s.运维记录ID
    UNION ALL
    SELECT w.id,w.project_id,NULL,p.客户名称,p.项目名称,NULL,NULL,NULL,NULL,NULL,NULL,0,NULL
    FROM workspace_services w LEFT JOIN 工作台项目 p ON p.项目ID=w.project_id
    WHERE w.imported=0 AND (w.project_id IS NULL OR p.项目ID IS NOT NULL)
)
SELECT b.id,b.projectId,b.projectName,b.sourceRow,coalesce(w.revision,b.revision) AS revision,w.manager_id AS managerId,
  coalesce(json_extract(w.patch,'$.name'),b.name) AS name,coalesce(json_extract(w.patch,'$.client'),b.client) AS client,
  coalesce(json_extract(w.patch,'$.owner'),b.owner) AS owner,
  nullif(coalesce(json_extract(w.patch,'$.expiresOn'),b.expiresOn),'') AS expiresOn,
  coalesce(json_extract(w.patch,'$.scope'),b.scope) AS scope,coalesce(json_extract(w.patch,'$.note'),b.note) AS note,
  CASE WHEN json_type(w.patch,'$.fee') IS NOT NULL THEN json_extract(w.patch,'$.fee')/100.0 ELSE b.fee END AS fee,
  CASE WHEN json_type(w.patch,'$.serverFee') IS NOT NULL THEN json_extract(w.patch,'$.serverFee')/100.0 ELSE b.serverFee END AS serverFee
FROM base b LEFT JOIN workspace_services w ON w.id=b.id;
