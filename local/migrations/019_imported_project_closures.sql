CREATE VIEW workspace_import_archives AS
SELECT p.record_id AS project_id,p.version AS source_version,
       json_extract(p.record_json,'$.fields.关闭类型') AS type,
       coalesce(json_extract(p.record_json,'$.fields.关闭说明'),'') AS reason,
       coalesce(json_extract(p.record_json,'$.fields.关闭日期'),'') AS closed_on
FROM projects p JOIN current_import i ON p.version=i.version
WHERE nullif(json_extract(p.record_json,'$.fields.关闭类型'),'') IS NOT NULL
AND NOT EXISTS (SELECT 1 FROM workspace_management_log l WHERE l.project_id=p.record_id AND l.action IN ('close','reopen'));

INSERT OR IGNORE INTO workspace_projects(id,source_version)
SELECT project_id,source_version FROM workspace_import_archives;
INSERT OR IGNORE INTO workspace_project_closures(project_id,type,reason,closed_on)
SELECT project_id,type,reason,closed_on FROM workspace_import_archives;

CREATE TRIGGER workspace_first_import_closures AFTER INSERT ON current_import
BEGIN
  INSERT OR IGNORE INTO workspace_projects(id,source_version) SELECT project_id,source_version FROM workspace_import_archives;
  INSERT OR IGNORE INTO workspace_project_closures(project_id,type,reason,closed_on) SELECT project_id,type,reason,closed_on FROM workspace_import_archives;
END;

CREATE TRIGGER workspace_update_import_closures AFTER UPDATE OF version ON current_import
WHEN NEW.version<>OLD.version
BEGIN
  DELETE FROM workspace_project_closures
    WHERE project_id IN (SELECT id FROM workspace_projects WHERE source_version IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM workspace_management_log l WHERE l.project_id=workspace_project_closures.project_id AND l.action IN ('close','reopen'));
  INSERT OR IGNORE INTO workspace_projects(id,source_version) SELECT project_id,source_version FROM workspace_import_archives;
  INSERT OR IGNORE INTO workspace_project_closures(project_id,type,reason,closed_on) SELECT project_id,type,reason,closed_on FROM workspace_import_archives;
END;
