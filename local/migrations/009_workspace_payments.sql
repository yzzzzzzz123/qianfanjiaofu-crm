CREATE TABLE workspace_payments (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id),
    source_version TEXT,
    stage TEXT NOT NULL,
    due_cents INTEGER CHECK (due_cents >= 0),
    received_cents INTEGER CHECK (received_cents >= 0),
    due_date TEXT,
    received_date TEXT,
    revision INTEGER NOT NULL CHECK (revision > 0),
    FOREIGN KEY (source_version,id) REFERENCES payments(version,record_id)
) STRICT;
CREATE INDEX workspace_payments_by_project ON workspace_payments(project_id);

CREATE VIEW workspace_payment_rows AS
SELECT p.record_id AS id,p.project_id AS projectId,
       CASE WHEN w.id IS NULL THEN p.installment ELSE w.stage END AS stage,
       CASE WHEN w.id IS NULL THEN p.receivable_cents ELSE w.due_cents END/100.0 AS due,
       CASE WHEN w.id IS NULL THEN p.received_cents ELSE w.received_cents END/100.0 AS received,
       CASE WHEN w.id IS NULL THEN p.due_on ELSE w.due_date END AS dueDate,
       CASE WHEN w.id IS NULL THEN p.received_on ELSE w.received_date END AS receivedDate,
       p.source_row AS sourceRow,coalesce(w.revision,0) AS revision,
       p.received_cents/100.0 AS originalReceived, 1 AS imported,
       CASE WHEN w.source_version IS NOT NULL AND w.source_version<>p.version AND
         (o.installment IS NOT p.installment OR o.receivable_cents IS NOT p.receivable_cents OR
          o.received_cents IS NOT p.received_cents OR o.due_on IS NOT p.due_on OR o.received_on IS NOT p.received_on)
         THEN 1 ELSE 0 END AS sourceChanged,p.position AS position
FROM current_import c JOIN payments p ON p.version=c.version
LEFT JOIN workspace_payments w ON w.id=p.record_id AND w.project_id=p.project_id
LEFT JOIN payments o ON o.version=w.source_version AND o.record_id=w.id
UNION ALL
SELECT w.id,w.project_id,w.stage,w.due_cents/100.0,w.received_cents/100.0,w.due_date,w.received_date,
       NULL,w.revision,NULL,0,w.source_version IS NOT NULL,-1
FROM workspace_payments w JOIN "工作台项目" pr ON pr."项目ID"=w.project_id
WHERE NOT EXISTS (SELECT 1 FROM current_import c JOIN payments p ON p.version=c.version WHERE p.record_id=w.id);

ALTER TABLE workspace_developer_actions RENAME TO workspace_developer_actions_v7;
CREATE TABLE workspace_developer_actions (
    id INTEGER PRIMARY KEY,
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    developer_subject TEXT NOT NULL,
    developer_name TEXT NOT NULL,
    acting_subject TEXT NOT NULL,
    acting_name TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK (length(entity_type)>0),
    entity_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('create','update')),
    source_version TEXT NOT NULL,
    revision INTEGER
) STRICT;
INSERT INTO workspace_developer_actions SELECT * FROM workspace_developer_actions_v7;
DROP TABLE workspace_developer_actions_v7;
