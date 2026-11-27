"""Build a read-only delivery workbench snapshot from the two exported worksheets."""

import hashlib
import json
import re
from collections import Counter, defaultdict
from datetime import date, datetime
from decimal import Decimal


PROJECT_SHEET = "项目数据表"
OPS_SHEET = "运维数据表"
TABLES = {
    "projects": "2ASLK5x", "members": "7J0YpoB", "milestones": "3gyg3gU",
    "timesheets": "GRDp5qg", "risks": "5DkMB2f", "comms": "Pz0j9IK",
    "payments": "5Zs3cL0", "ops": "l5vs7A8",
}
STAGES = ("首付款", "上线款", "尾款")
PHASE_COLUMNS = tuple("项目阶段" + i for i in "一二三四")
PROJECT_ROLES = {"PM/交付人员": "项目经理", "开发人员": "开发", "销售人员": "销售"}
OPS_ROLES = {"PM": "项目经理", "开发": "开发", "销售人员": "销售"}
SUMMARY_AMOUNTS = ("已回款金额", "新系统应收金额", "新系统已收金额", "新系统未收金额", "新系统实际人天")


def _text(value):
    return "" if value is None else str(value).strip()


def _number(value):
    # Accept exported yuan amounts, including genuine zero. Reject ambiguous units and free text.
    text = _text(value)
    match = re.fullmatch(r"[¥￥]?\s*([+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?)(?:\s*元)?", text)
    if not match:
        return None
    return Decimal(match[1].replace(",", ""))


def _json_number(value):
    if value is None:
        return None
    return int(value) if value == value.to_integral_value() else float(value)


def _date(value):
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    match = re.fullmatch(r"(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?", _text(value))
    if match:
        try:
            return date(*(int(n) for n in match.groups())).isoformat()
        except ValueError:
            pass
    return None


def _names(value):
    return list(dict.fromkeys(n.strip() for n in re.split(r"[,，、;；\r\n]+", _text(value)) if n.strip()))


def _people(value):
    # An exported display name does not supply a DingTalk userId or unionId.
    return [{"name": name} for name in _names(value)]


def _digest(value):
    encoded = json.dumps(value, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _local_id(kind, *parts):
    return f"import-{kind}-{_digest(parts)[:24]}"


def _rows(sheet, required):
    iterator = iter(sheet.values)
    headers = [_text(v) for v in next(iterator, ())]
    if not required.issubset(headers):
        raise ValueError(f"{sheet.title} 缺少字段：" + "、".join(sorted(required.difference(headers))))
    if any(n > 1 for h, n in Counter(headers).items() if h and h != "相关合同"):
        raise ValueError(f"{sheet.title} 存在重复字段")
    for index, values in enumerate(iterator, 2):
        if not any(_text(value) for value in values):
            continue
        row = {header: value for header, value in zip(headers, values) if header}
        row["相关合同"] = [_text(v) for h, v in zip(headers, values) if h == "相关合同" and _text(v)]
        yield index, row


def _row_ids(rows, kind, id_column):
    # Fallback IDs depend on names, not row order. Disambiguate repeated names by their source cells.
    def identity(row):
        explicit = _text(row.get(id_column))
        if explicit:
            return "id", explicit
        return "name", _text(row.get("客户名称")), _text(row.get("项目名称"))

    keys = Counter(identity(row) for _, row in rows)
    occurrences = Counter()
    for row_number, row in rows:
        key = identity(row)
        if keys[key] > 1:
            key = (*key, _digest(row))
            occurrences[key] += 1
            if occurrences[key] > 1:
                key = (*key, occurrences[key])
        yield row_number, row, _local_id(kind, *key)


def _record(record_id, fields, sheet=None, row=None):
    rec = {"id": record_id, "recordId": record_id, "fields": fields, "_version": _digest(fields)}
    if sheet:
        rec.update(sourceSheet=sheet, sourceRow=row)
    return rec


def _link(project_id):
    return {"linkedRecordIds": [project_id] if project_id else []}


def _new_payment_detail(line):
    # Format written by app/lib/legacy-sync.js; ordinary notes are not financial records.
    match = re.fullmatch(r"(.+?) 应收(\S+) 已收(\S+) 应收日(\S+)", line)
    if not match:
        return None
    stage, due, received, due_date = match.groups()
    if any(x != "待核实" and _number(x) is None for x in (due, received)):
        return None
    if due_date != "未定" and not _date(due_date):
        return None
    return {"期次": stage, "应收金额": _json_number(_number(due)),
            "实际回款金额": _json_number(_number(received)), "应收日期": _date(due_date)}


def _payments(row):
    detail = _text(row.get("新系统回款明细"))
    if detail:
        # The new system can contain multiple installments of the same type. Never add old subtotals again.
        return [p for line in detail.splitlines() if (p := _new_payment_detail(line.strip()))]
    amounts = {stage: _number(row.get(stage)) for stage in STAGES}
    tags = set(_names(row.get("已回款情况")))
    paid = tags.intersection(STAGES)
    old_received = _number(row.get("已回款金额"))
    known_zero = tags == {"全部未回"} and old_received == 0
    new_received = _number(row.get("新系统已收金额"))
    consistent = not (tags.difference((*STAGES, "全部未回")) or (paid and "全部未回" in tags))
    aggregate = new_received if new_received is not None else old_received
    if aggregate is not None and aggregate < sum(amounts[k] or 0 for k in paid):
        consistent = False
    if new_received is not None:
        known_zero = new_received == 0
    result = []
    for stage, amount in amounts.items():
        if amount is None and stage not in paid:
            continue
        received = None
        if consistent and stage in paid:
            received = amount
        elif consistent and known_zero:
            received = Decimal(0)
        result.append({"期次": stage, "应收金额": _json_number(amount),
                       "实际回款金额": _json_number(received), "应收日期": None})
    return result


_MILESTONE_STATES = {"未开始", "进行中", "已完成", "延期", "已延期", "暂停"}


def _milestones(row):
    detail = _text(row.get("新系统里程碑明细"))
    sources = ((None, v.strip()) for v in detail.splitlines()) if detail else (
        (key, _text(row.get(key))) for key in PHASE_COLUMNS
    )
    for column, text in sources:
        if not text or text.startswith("（明细较多，完整记录以新系统为准）"):
            continue
        parts = text.split("｜", 3)
        if len(parts) >= 2 and (_date(parts[1]) or parts[1] == "未定日期"):
            # Projection may omit empty status. A third segment is a state only if recognizable.
            status = parts[2] if len(parts) > 2 and parts[2] in _MILESTONE_STATES else None
            note = "｜".join(parts[3:] if status else parts[2:])
            yield {"里程碑名称": parts[0], "计划完成": _date(parts[1]), "状态": status or "待核实",
                   "交付物": note, "来源阶段原文": text}
        elif column:
            # Legacy prose often has no year or distinction between planned and actual dates.
            label, separator, _ = text.replace(":", "：").partition("：")
            name = label.strip() if separator and 0 < len(label.strip()) <= 30 else column
            yield {"里程碑名称": name, "计划完成": None, "状态": "待核实", "交付物": "", "来源阶段原文": text}


def _project_fields(row):
    product = _number(row.get("产品金额"))
    service = _number(row.get("开发&服务包金额"))
    old_state = _text(row.get("项目是否已完结"))
    state = _text(row.get("新系统阶段")) or {"已完结": "已结项"}.get(old_state, old_state)
    archive = _text(row.get("新系统归档状态"))
    closure = _text(row.get("新系统关闭说明"))
    fields = {
        "项目名称": _text(row.get("项目名称")), "客户名称": _text(row.get("客户名称")),
        "负责PM": _people(row.get("PM/交付人员")), "开发人员": _people(row.get("开发人员")),
        "销售": _people(row.get("销售人员")), "项目阶段": state or None, "项目是否已完结": old_state,
        "新系统阶段": _text(row.get("新系统阶段")), "合同状态": _text(row.get("新系统合同状态")) or None,
        "产品金额": _json_number(product), "开发服务包金额": _json_number(service),
        "合同总额": _json_number(product + service if product is not None and service is not None else None),
        "评估人天": _json_number(_number(row.get("新系统评估人天"))),
        "已回款情况": _text(row.get("已回款情况")), "备注": _text(row.get("备注")),
        "关闭类型": "已关闭" if archive == "已关闭" else None, "关闭说明": closure,
        "新系统归档状态": archive, "新系统项目ID": _text(row.get("新系统项目ID")),
        "新系统回款明细": _text(row.get("新系统回款明细")), "新系统里程碑明细": _text(row.get("新系统里程碑明细")),
        "运维费": _json_number(_number(row.get("运维费"))),
    }
    fields.update({key: _json_number(_number(row.get(key))) for key in (*SUMMARY_AMOUNTS, *STAGES)})
    return fields


def build_snapshot(workbook, template, as_of):
    """Return the offline adapter's fixture; the input workbook must have cached cell values."""
    snapshot_date = date.fromisoformat(as_of).isoformat()
    data = {kind: [] for kind in TABLES}
    roles = defaultdict(set)
    source_ids = defaultdict(list)
    project_names = defaultdict(list)
    lookup_clients = {}
    responses = {}
    project_rows = list(_rows(workbook[PROJECT_SHEET], {"项目名称", "客户名称", "项目是否已完结"}))
    ops_rows = list(_rows(workbook[OPS_SHEET], {"项目名称", "客户名称", "运维费"}))

    def add_roles(row, columns):
        for column, role in columns.items():
            for name in _names(row.get(column)):
                roles[name].add(role)

    for number, row, pid in _row_ids(project_rows, "project", "新系统项目ID"):
        fields = _project_fields(row)
        data["projects"].append(_record(pid, fields, PROJECT_SHEET, number))
        if fields["新系统项目ID"]:
            source_ids[fields["新系统项目ID"]].append(pid)
        if fields["项目名称"]:
            project_names[fields["项目名称"]].append(pid)
        lookup_clients[pid] = fields["客户名称"]
        add_roles(row, PROJECT_ROLES)
        for i, payment in enumerate(_payments(row)):
            payment.update({"回款项": payment["期次"], "项目": _link(pid), "实际回款日期": None})
            data["payments"].append(_record(_local_id("payment", pid, i), payment, PROJECT_SHEET, number))
        for i, milestone in enumerate(_milestones(row)):
            milestone.update({"所属项目": _link(pid), "计划开始": None, "实际完成": None, "负责人": []})
            data["milestones"].append(_record(_local_id("milestone", pid, i), milestone, PROJECT_SHEET, number))

        responses[f"/api/projects/{pid}/workload"] = {
            "items": [], "baseline": None, "history": [], "attachments": [], "hasItems": False,
            "knownTotal": 0, "total": None, "updatedAt": None, "actor": None, "version": "",
        }
        responses[f"/api/project-history/{pid}"] = {
            "originalEstDays": None, "capturedAt": None, "captureSource": "", "entries": [],
        }
        responses[f"/api/audit?projectId={pid}"] = {"entries": []}

    for number, row, oid in _row_ids(ops_rows, "ops", "新系统运维ID"):
        name, client = _text(row.get("项目名称")), _text(row.get("客户名称"))
        explicit = _text(row.get("新系统项目ID"))
        candidates = source_ids.get(explicit, []) if explicit else project_names.get(name, [])
        pid = candidates[0] if len(candidates) == 1 else None
        if pid and not explicit and client and lookup_clients[pid] and client != lookup_clients[pid]:
            pid = None
        fields = {
            "客户名称": client, "运维标题": _text(row.get("标题")) or name or client,
            "项目": _link(pid), "运维到期日": _date(row.get("到期日期")),
            "运维负责人": _people(row.get("PM")), "销售": _people(row.get("销售人员")),
            "开发人员": _people(row.get("开发")), "备注": _text(row.get("备注")),
            "相关合同": row["相关合同"], "项目名称": name, "是否超过运维期": _text(row.get("是否超过运维期")),
            "新系统项目ID": explicit, "新系统运维ID": _text(row.get("新系统运维ID")),
            "运维费": _json_number(_number(row.get("运维费"))), "服务器费": _json_number(_number(row.get("服务器费"))),
        }
        data["ops"].append(_record(oid, fields, OPS_SHEET, number))
        add_roles(row, OPS_ROLES)

    for name, member_roles in sorted(roles.items()):
        fields = {"姓名": name, "角色": "、".join(r for r in PROJECT_ROLES.values() if r in member_roles),
                  "状态": "原表关联人员"}
        data["members"].append(_record(_local_id("person", name), fields))

    for kind, table in TABLES.items():
        path = f"/api/tables/{table}/records"
        if path not in template["responses"]:
            raise ValueError(f"工作台模板缺少 {kind} 数据接口")
        responses[path] = {"records": data[kind], "hasMore": False}
    # The standard presentation weights are configuration, not historical measurements.
    weights = template["responses"]["/api/settings"]["settings"]["weights"]
    responses["/api/settings"] = {"settings": {"weights": dict(weights)}, "version": _digest(weights)}
    responses["/api/legacy-sync/status"] = {"enabled": False, "message": "本地工作簿快照"}
    counts = {kind: len(rows) for kind, rows in data.items()}
    closed = sum(bool(rec["fields"]["关闭类型"]) for rec in data["projects"])
    counts.update(activeProjects=counts["projects"] - closed, closedProjects=closed, workloads=0,
                  workloadItems=0, workloadHistory=0, attachments=0, linkedCommunications=0,
                  unclaimedCommunications=0, audit=0)
    return {"date": snapshot_date, "fixture": "交付项目总览表本地快照", "responses": responses,
            "counts": counts, "attachments": {}}
