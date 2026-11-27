"""Transactional storage for local delivery workbook imports."""

from contextlib import closing
from datetime import date, datetime, time
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import re
import sqlite3
from time import monotonic, sleep

from import_snapshot import TABLES


MIGRATIONS = Path(__file__).with_name("migrations")
APPLICATION_ID = int.from_bytes(b"QJFC", "big")
HEX_DIGEST = re.compile(r"[0-9a-f]{64}")
MONEY_COLUMNS = {
    "projects": {
        "product_cents": "产品金额", "service_cents": "开发服务包金额",
        "contract_cents": "合同总额", "collected_cents": "已回款金额",
        "system_receivable_cents": "新系统应收金额", "system_collected_cents": "新系统已收金额",
        "system_outstanding_cents": "新系统未收金额",
    },
    "payments": {"receivable_cents": "应收金额", "received_cents": "实际回款金额"},
    "ops": {"fee_cents": "运维费", "server_fee_cents": "服务器费"},
}


def json_value(value):
    if isinstance(value, (date, datetime, time)):
        return value.isoformat()
    raise TypeError(f"工作簿含无法存储的数据类型 {type(value).__name__}")


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                      default=json_value, allow_nan=False)


def cents(value):
    if value is None:
        return None
    amount = Decimal(str(value)) * 100
    if not amount.is_finite() or amount != amount.to_integral_value():
        raise ValueError("源金额无法精确换算为整数分，请核对原表")
    return int(amount)


def check_database_owner(db):
    app_id, has_objects = db.execute("""SELECT application_id,
        EXISTS(SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%') FROM pragma_application_id""").fetchone()
    if app_id != APPLICATION_ID and (app_id or has_objects):
        raise ValueError("指定数据库已属于其他应用")
    return app_id


def enable_wal(db):
    # Concurrent first-time writers can receive BUSY here without SQLite
    # invoking its busy handler for the journal-mode transition.
    deadline = monotonic() + 15
    while True:
        try:
            check_database_owner(db)
            mode, = db.execute("PRAGMA journal_mode = WAL").fetchone()
            if mode != "wal":
                raise ValueError("无法为交付数据库启用 WAL")
            return
        except sqlite3.OperationalError as exc:
            if (exc.sqlite_errorcode & 255) not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED) or monotonic() >= deadline:
                raise
            sleep(0.05)


def ensure_schema(db):
    if not check_database_owner(db):
        db.execute(f"PRAGMA application_id = {APPLICATION_ID}")

    db.execute("""CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) STRICT""")
    applied = {n: (name, checksum) for n, name, checksum in
               db.execute("SELECT version, name, sha256 FROM schema_migrations")}
    files = sorted(MIGRATIONS.glob("[0-9][0-9][0-9]_*.sql"))
    versions = [int(path.name[:3]) for path in files]
    if not versions or versions != list(range(1, len(files) + 1)):
        raise ValueError("数据库迁移必须从 001 开始且编号连续")
    if sorted(applied) != versions[:len(applied)]:
        raise ValueError("现有数据库迁移记录与本版源码不兼容")
    for version, path in zip(versions, files):
        script = path.read_text(encoding="utf-8")
        checksum = hashlib.sha256(script.encode()).hexdigest()
        if version in applied:
            if applied[version] != (path.name, checksum):
                raise ValueError(f"已应用的数据库迁移发生变更 {path.name}")
            continue
        # executescript() commits a pending transaction. Execute each complete
        # SQL statement separately so a failed import also rolls back schema work.
        pending = ""
        for line in script.splitlines(keepends=True):
            pending += line
            if sqlite3.complete_statement(pending):
                db.execute(pending)
                pending = ""
        if pending.strip():
            raise ValueError(f"数据库迁移包含未结束的语句 {path.name}")
        db.execute("INSERT INTO schema_migrations(version,name,sha256) VALUES(?,?,?)",
                   (version, path.name, checksum))


def source_tables(workbook):
    sheets, rows = [], []
    for position, sheet in enumerate(workbook.worksheets):
        content = iter(sheet.iter_rows())
        header = next(content, ())
        sheets.append((sheet.title, position, encode([cell.value for cell in header])))
        for row_number, cells in enumerate(content, 2):
            links = {cell.coordinate: {"target": cell.hyperlink.target, "location": cell.hyperlink.location}
                     for cell in cells if cell.hyperlink}
            rows.append((sheet.title, row_number, encode([cell.value for cell in cells]), encode(links)))
    return sheets, rows


def insert_entities(db, version, snapshot):
    responses = snapshot["responses"]
    records_by_table = {}
    for entity, table_id in TABLES.items():
        response = responses[f"/api/tables/{table_id}/records"]
        records = response["records"]
        if response.get("hasMore") or len(records) != snapshot["counts"][entity]:
            raise ValueError(f"{entity} 记录不完整")
        records_by_table[entity] = records
        money = MONEY_COLUMNS.get(entity, {})
        columns = ["version", "record_id", "position", "record_json", *money]
        sql = f"INSERT INTO {entity} ({','.join(columns)}) VALUES ({','.join('?' for _ in columns)})"
        db.executemany(sql, (
            (version, rec["recordId"], index, encode(rec), *(cents(rec["fields"].get(key)) for key in money.values()))
            for index, rec in enumerate(records)
        ))
    members = {r["fields"]["姓名"]: r["recordId"] for r in records_by_table["members"]}
    for entity, relation, id_column, pm_key in (
        ("projects", "project_members", "project_id", "负责PM"),
        ("ops", "ops_members", "ops_id", "运维负责人"),
    ):
        sql = f"INSERT INTO {relation}(version,{id_column},member_id,role,position) VALUES(?,?,?,?,?)"
        for record in records_by_table[entity]:
            for field, role in ((pm_key, "项目经理"), ("销售", "销售"), ("开发人员", "开发")):
                people = record["fields"].get(field, [])
                db.executemany(sql, ((version, record["recordId"], members[ref["name"]], role, index)
                                     for index, ref in enumerate(people)))
    table_routes = {f"/api/tables/{key}/records" for key in TABLES.values()}
    db.executemany("INSERT INTO api_responses(version,route,response_json) VALUES(?,?,?)",
                   ((version, route, encode(body)) for route, body in responses.items() if route not in table_routes))


def publish_database(db_path: Path, version: str, as_of: str, workbook, snapshot: dict, checksums: dict):
    """Publish a complete, immutable import and atomically make it the current one."""
    if not HEX_DIGEST.fullmatch(version) or any(not HEX_DIGEST.fullmatch(h) for h in checksums.values()):
        raise ValueError("版本标识或原文件摘要无效")
    if as_of != date.fromisoformat(as_of).isoformat() or as_of != snapshot["date"]:
        raise ValueError("台账与导出统计日期不一致")
    sheets, rows = source_tables(workbook)
    fingerprint = hashlib.sha256(encode([as_of, checksums, snapshot["responses"], sheets, rows]).encode()).hexdigest()
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(db_path, timeout=15, isolation_level=None)) as db:
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("PRAGMA busy_timeout = 15000")
        enable_wal(db)
        db.execute("PRAGMA synchronous = FULL")
        db.execute("BEGIN IMMEDIATE")
        try:
            ensure_schema(db)
            existing = db.execute("SELECT content_sha256 FROM import_versions WHERE version=?", (version,)).fetchone()
            if existing and existing[0] != fingerprint:
                raise ValueError("相同版本标识对应的导入内容不同")
            if not existing:
                db.execute("INSERT INTO import_versions(version,as_of,content_sha256) VALUES(?,?,?)",
                           (version, as_of, fingerprint))
                db.executemany("INSERT INTO source_files(version,path,sha256) VALUES(?,?,?)",
                               ((version, name, h) for name, h in checksums.items()))
                db.executemany("INSERT INTO source_sheets(version,sheet_name,position,headers_json) VALUES(?,?,?,?)",
                               ((version, *sheet) for sheet in sheets))
                db.executemany("""INSERT INTO source_rows(version,sheet_name,row_number,values_json,hyperlinks_json)
                    VALUES(?,?,?,?,?)""", ((version, *row) for row in rows))
                insert_entities(db, version, snapshot)
            db.execute("""INSERT INTO current_import(singleton,version) VALUES(1,?)
                ON CONFLICT(singleton) DO UPDATE SET version=excluded.version
                WHERE current_import.version <> excluded.version""", (version,))
            db.commit()
        except BaseException:
            db.rollback()
            raise
