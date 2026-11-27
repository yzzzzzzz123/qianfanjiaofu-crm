-- Older transfers updated the manager field and kept the original creator's access.
-- Reconcile only projects with an actual creation receipt and a changed manager.
DELETE FROM workspace_project_creators
WHERE project_id IN (
    SELECT p.id FROM workspace_projects p
    JOIN workspace_requests r ON json_extract(r.result_json, '$.project.id') = p.id
    WHERE json_type(r.result_json, '$.project.owner') = 'text'
      AND p.owner <> json_extract(r.result_json, '$.project.owner')
);
