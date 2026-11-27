CREATE TABLE import_versions (
    version TEXT PRIMARY KEY CHECK (length(version) = 64),
    as_of TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

CREATE TABLE current_import (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    version TEXT NOT NULL REFERENCES import_versions(version)
) STRICT;

CREATE TABLE source_files (
    version TEXT NOT NULL REFERENCES import_versions(version),
    path TEXT NOT NULL,
    sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
    PRIMARY KEY (version, path)
) STRICT;

CREATE TABLE source_sheets (
    version TEXT NOT NULL REFERENCES import_versions(version),
    sheet_name TEXT NOT NULL,
    position INTEGER NOT NULL,
    headers_json TEXT NOT NULL CHECK (json_type(headers_json) = 'array'),
    PRIMARY KEY (version, sheet_name),
    UNIQUE (version, position)
) STRICT;

CREATE TABLE source_rows (
    version TEXT NOT NULL,
    sheet_name TEXT NOT NULL,
    row_number INTEGER NOT NULL CHECK (row_number >= 2),
    values_json TEXT NOT NULL CHECK (json_type(values_json) = 'array'),
    hyperlinks_json TEXT NOT NULL CHECK (json_type(hyperlinks_json) = 'object'),
    PRIMARY KEY (version, sheet_name, row_number),
    FOREIGN KEY (version, sheet_name) REFERENCES source_sheets(version, sheet_name)
) STRICT;

-- Amounts are integer fen. SQL NULL and a reported zero have distinct meanings.
-- record_json retains the exact public fields, identifiers and source coordinates.

CREATE TABLE members (
    version TEXT NOT NULL REFERENCES import_versions(version),
    record_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    record_json TEXT NOT NULL CHECK (json_type(record_json) = 'object'),
    name TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.姓名')) VIRTUAL,
    roles TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.角色')) VIRTUAL,
    UNIQUE (version, name),
    PRIMARY KEY (version, record_id),
    UNIQUE (version, position)
) STRICT;

CREATE TABLE projects (
    version TEXT NOT NULL REFERENCES import_versions(version),
    record_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    record_json TEXT NOT NULL CHECK (json_type(record_json) = 'object'),
    source_sheet TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.sourceSheet')) VIRTUAL,
    source_row INTEGER GENERATED ALWAYS AS (json_extract(record_json, '$.sourceRow')) VIRTUAL,
    name TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.项目名称')) VIRTUAL,
    client TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.客户名称')) VIRTUAL,
    stage TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.项目阶段')) VIRTUAL,
    contract_status TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.合同状态')) VIRTUAL,
    product_cents INTEGER,
    service_cents INTEGER,
    contract_cents INTEGER,
    collected_cents INTEGER,
    system_receivable_cents INTEGER,
    system_collected_cents INTEGER,
    system_outstanding_cents INTEGER,
    actual_days REAL GENERATED ALWAYS AS (json_extract(record_json, '$.fields.新系统实际人天')) VIRTUAL,
    estimated_days REAL GENERATED ALWAYS AS (json_extract(record_json, '$.fields.评估人天')) VIRTUAL,
    PRIMARY KEY (version, record_id),
    UNIQUE (version, position),
    FOREIGN KEY (version, source_sheet, source_row) REFERENCES source_rows(version, sheet_name, row_number)
) STRICT;

CREATE TABLE payments (
    version TEXT NOT NULL REFERENCES import_versions(version),
    record_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    record_json TEXT NOT NULL CHECK (json_type(record_json) = 'object'),
    source_sheet TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.sourceSheet')) VIRTUAL,
    source_row INTEGER GENERATED ALWAYS AS (json_extract(record_json, '$.sourceRow')) VIRTUAL,
    project_id TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.项目.linkedRecordIds[0]')) VIRTUAL,
    installment TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.期次')) VIRTUAL,
    due_on TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.应收日期')) VIRTUAL,
    received_on TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.实际回款日期')) VIRTUAL,
    receivable_cents INTEGER,
    received_cents INTEGER,
    FOREIGN KEY (version, project_id) REFERENCES projects(version, record_id),
    PRIMARY KEY (version, record_id),
    UNIQUE (version, position),
    FOREIGN KEY (version, source_sheet, source_row) REFERENCES source_rows(version, sheet_name, row_number)
) STRICT;

CREATE TABLE ops (
    version TEXT NOT NULL REFERENCES import_versions(version),
    record_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    record_json TEXT NOT NULL CHECK (json_type(record_json) = 'object'),
    source_sheet TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.sourceSheet')) VIRTUAL,
    source_row INTEGER GENERATED ALWAYS AS (json_extract(record_json, '$.sourceRow')) VIRTUAL,
    project_id TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.项目.linkedRecordIds[0]')) VIRTUAL,
    client TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.客户名称')) VIRTUAL,
    project_name TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.项目名称')) VIRTUAL,
    expires_on TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.运维到期日')) VIRTUAL,
    fee_cents INTEGER,
    server_fee_cents INTEGER,
    FOREIGN KEY (version, project_id) REFERENCES projects(version, record_id),
    PRIMARY KEY (version, record_id),
    UNIQUE (version, position),
    FOREIGN KEY (version, source_sheet, source_row) REFERENCES source_rows(version, sheet_name, row_number)
) STRICT;

CREATE TABLE milestones (
    version TEXT NOT NULL REFERENCES import_versions(version),
    record_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    record_json TEXT NOT NULL CHECK (json_type(record_json) = 'object'),
    source_sheet TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.sourceSheet')) VIRTUAL,
    source_row INTEGER GENERATED ALWAYS AS (json_extract(record_json, '$.sourceRow')) VIRTUAL,
    project_id TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.所属项目.linkedRecordIds[0]')) VIRTUAL,
    name TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.里程碑名称')) VIRTUAL,
    due_on TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.计划完成')) VIRTUAL,
    status TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.状态')) VIRTUAL,
    original_text TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.来源阶段原文')) VIRTUAL,
    FOREIGN KEY (version, project_id) REFERENCES projects(version, record_id),
    PRIMARY KEY (version, record_id),
    UNIQUE (version, position),
    FOREIGN KEY (version, source_sheet, source_row) REFERENCES source_rows(version, sheet_name, row_number)
) STRICT;

CREATE TABLE timesheets (
    version TEXT NOT NULL REFERENCES import_versions(version),
    record_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    record_json TEXT NOT NULL CHECK (json_type(record_json) = 'object'),
    source_sheet TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.sourceSheet')) VIRTUAL,
    source_row INTEGER GENERATED ALWAYS AS (json_extract(record_json, '$.sourceRow')) VIRTUAL,
    project_id TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.项目.linkedRecordIds[0]')) VIRTUAL,
    work_date TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.日期')) VIRTUAL,
    hours REAL GENERATED ALWAYS AS (json_extract(record_json, '$.fields.工时数')) VIRTUAL,
    FOREIGN KEY (version, project_id) REFERENCES projects(version, record_id),
    PRIMARY KEY (version, record_id),
    UNIQUE (version, position),
    FOREIGN KEY (version, source_sheet, source_row) REFERENCES source_rows(version, sheet_name, row_number)
) STRICT;

CREATE TABLE risks (
    version TEXT NOT NULL REFERENCES import_versions(version),
    record_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    record_json TEXT NOT NULL CHECK (json_type(record_json) = 'object'),
    source_sheet TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.sourceSheet')) VIRTUAL,
    source_row INTEGER GENERATED ALWAYS AS (json_extract(record_json, '$.sourceRow')) VIRTUAL,
    project_id TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.项目.linkedRecordIds[0]')) VIRTUAL,
    description TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.风险描述')) VIRTUAL,
    status TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.状态')) VIRTUAL,
    FOREIGN KEY (version, project_id) REFERENCES projects(version, record_id),
    PRIMARY KEY (version, record_id),
    UNIQUE (version, position),
    FOREIGN KEY (version, source_sheet, source_row) REFERENCES source_rows(version, sheet_name, row_number)
) STRICT;

CREATE TABLE comms (
    version TEXT NOT NULL REFERENCES import_versions(version),
    record_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    record_json TEXT NOT NULL CHECK (json_type(record_json) = 'object'),
    source_sheet TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.sourceSheet')) VIRTUAL,
    source_row INTEGER GENERATED ALWAYS AS (json_extract(record_json, '$.sourceRow')) VIRTUAL,
    project_id TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.项目.linkedRecordIds[0]')) VIRTUAL,
    subject TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.主题')) VIRTUAL,
    contact_date TEXT GENERATED ALWAYS AS (json_extract(record_json, '$.fields.沟通日期')) VIRTUAL,
    FOREIGN KEY (version, project_id) REFERENCES projects(version, record_id),
    PRIMARY KEY (version, record_id),
    UNIQUE (version, position),
    FOREIGN KEY (version, source_sheet, source_row) REFERENCES source_rows(version, sheet_name, row_number)
) STRICT;

CREATE TABLE project_members (
    version TEXT NOT NULL,
    project_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    role TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (version, project_id, role, member_id),
    UNIQUE (version, project_id, role, position),
    FOREIGN KEY (version, project_id) REFERENCES projects(version, record_id),
    FOREIGN KEY (version, member_id) REFERENCES members(version, record_id)
) STRICT;

CREATE TABLE ops_members (
    version TEXT NOT NULL,
    ops_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    role TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (version, ops_id, role, member_id),
    UNIQUE (version, ops_id, role, position),
    FOREIGN KEY (version, ops_id) REFERENCES ops(version, record_id),
    FOREIGN KEY (version, member_id) REFERENCES members(version, record_id)
) STRICT;

CREATE INDEX payments_by_project ON payments(version, project_id);
CREATE INDEX milestones_by_project ON milestones(version, project_id);
CREATE INDEX ops_by_project ON ops(version, project_id);

CREATE TABLE api_responses (
    version TEXT NOT NULL REFERENCES import_versions(version),
    route TEXT NOT NULL CHECK (route NOT LIKE '/api/tables/%'),
    response_json TEXT NOT NULL CHECK (json_valid(response_json)),
    PRIMARY KEY (version, route)
) STRICT;
