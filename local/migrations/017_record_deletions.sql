CREATE TABLE workspace_record_deletions (
    kind TEXT NOT NULL,
    record_id TEXT NOT NULL,
    project_id TEXT,
    source_scope TEXT NOT NULL,
    import_version TEXT NOT NULL,
    revision INTEGER NOT NULL,
    operator_subject TEXT NOT NULL,
    acting_subject TEXT NOT NULL,
    snapshot TEXT NOT NULL CHECK(json_type(snapshot)='object'),
    removed_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY(kind,record_id,source_scope)
) STRICT;
CREATE VIEW workspace_deleted_records AS
SELECT d.* FROM workspace_record_deletions d
WHERE d.source_scope='' OR d.source_scope=(SELECT version FROM current_import WHERE singleton=1);

CREATE VIEW workspace_active_payments AS SELECT r.* FROM workspace_payment_rows r
WHERE NOT EXISTS(SELECT 1 FROM workspace_deleted_records d WHERE d.kind='payments' AND d.record_id=r.id);
CREATE VIEW workspace_active_services AS SELECT r.* FROM workspace_service_rows r
WHERE NOT EXISTS(SELECT 1 FROM workspace_deleted_records d WHERE d.kind='ops' AND d.record_id=r.id);
CREATE VIEW workspace_active_workhours AS SELECT r.* FROM workspace_workhours r
WHERE NOT EXISTS(SELECT 1 FROM workspace_deleted_records d WHERE d.kind='workhours' AND d.record_id=r.id);
CREATE VIEW workspace_active_imported_hours AS SELECT r.* FROM timesheets r
WHERE NOT EXISTS(SELECT 1 FROM workspace_deleted_records d WHERE d.kind='workhours' AND d.record_id='source:'||r.record_id AND d.source_scope=r.version);
