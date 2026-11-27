#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""听记同步：默认只预览，--apply 才写入；未知写入结果只核对，不自动重放。"""
from __future__ import annotations
import stat
import argparse
import contextlib
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import unicodedata
import uuid
from dataclasses import dataclass, field
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Asia/Shanghai")
F = dict(summary="EXAMPLE_REF_173", member="EXAMPLE_REF_177", todo="EXAMPLE_REF_176", link="EXAMPLE_REF_178", proj="EXAMPLE_REF_179",
         mid="EXAMPLE_REF_180", date="EXAMPLE_REF_182", title="EXAMPLE_REF_183", kw="EXAMPLE_REF_184", source="EXAMPLE_REF_188")
SUCCESS = {"success", "ok", "complete", "completed", "ready", "known_empty"}

class SyncError(Exception):
    """错误仅含安全说明，不携带原始命令、凭据或远端正文。"""

class DwsError(SyncError):
    pass

@dataclass
class Config:
    base_id: str
    runtime_dir: Path
    comm_table: str = "EXAMPLE_REF_002"
    project_table: str = "EXAMPLE_REF_024"
    member_table: str = "EXAMPLE_REF_103"
    corp_id: str = ""
    fields: dict = field(default_factory=lambda: dict(F))
    project_fields: dict = field(default_factory=lambda: {"name": "EXAMPLE_REF_062", "client": "EXAMPLE_REF_025"})
    member_fields: dict = field(default_factory=lambda: {"name": "EXAMPLE_REF_106", "uid": "EXAMPLE_REF_104"})
    self_orgs: tuple = ()
    aliases: dict = field(default_factory=dict)
    dws_bin: str = "dws"
    profile: str = ""
    overlap_days: int = 3
    initial_days: int = 30
    rescan_days: int = 180
    rescan_every_days: int = 7
    page_limit: int = 300
    verify_attempts: int = 4
    verify_delay: float = 3.0
    text_limit: int = 1000
    state_file: Path | None = None
    report_dir: Path | None = None
    lock_file: Path | None = None

    def __post_init__(self):
        self.runtime_dir = Path(self.runtime_dir).resolve()
        self.state_file = Path(self.state_file or self.runtime_dir / "state.json").resolve()
        self.report_dir = Path(self.report_dir or self.runtime_dir / "reports").resolve()
        self.lock_file = Path(self.lock_file or self.runtime_dir / "sync.lock").resolve()
        if not self.base_id:
            raise SyncError("必须明确配置 PMSYNC_BASE_ID 或配置文件中的 base_id")
        if not self.profile:
            raise SyncError("必须明确配置 PMSYNC_PROFILE，避免调度期间默认账号变化")
        if any(x <= 0 for x in (self.overlap_days, self.initial_days, self.rescan_days,
                               self.rescan_every_days, self.page_limit, self.verify_attempts)):
            raise SyncError("窗口、分页及验证次数必须大于 0")
        if self.verify_delay < 0 or self.text_limit < 80:
            raise SyncError("验证间隔或文本长度配置无效")
        if set(self.fields) != set(F) or not all(self.fields.values()):
            raise SyncError("沟通字段映射不完整")
        if any(not isinstance(v, list) for v in self.aliases.values()):
            raise SyncError("客户简称配置必须为完整客户名称到简称数组的映射")

    @classmethod
    def from_env(cls):
        env = os.environ
        raw = read_json(Path(env["PMSYNC_CONFIG"])) if env.get("PMSYNC_CONFIG") else {}
        # 不加载应用 .env 或用户凭据目录；认证完全交给明确指定的 DWS profile。
        raw["base_id"] = env.get("PMSYNC_BASE_ID", raw.get("base_id", ""))
        raw["runtime_dir"] = env.get("PMSYNC_RUNTIME_DIR", raw.get("runtime_dir", ".pmsync-runtime"))
        for key in ("comm_table", "project_table", "member_table", "corp_id", "dws_bin", "profile",
                    "state_file", "report_dir", "lock_file"):
            if env.get("PMSYNC_" + key.upper()):
                raw[key] = env["PMSYNC_" + key.upper()]
        for key in ("overlap_days", "initial_days", "rescan_days", "rescan_every_days", "page_limit",
                    "verify_attempts", "text_limit"):
            if "PMSYNC_" + key.upper() in env:
                raw[key] = int(env["PMSYNC_" + key.upper()])
        if env.get("PMSYNC_VERIFY_DELAY"):
            raw["verify_delay"] = float(env["PMSYNC_VERIFY_DELAY"])
        return cls(**raw)


def envelope_nodes(value):
    """只遍历已知信封层，不将纪要正文当作状态字段。"""
    if isinstance(value, dict):
        yield value
        for key in ("data", "value", "result"):
            if isinstance(value.get(key), dict):
                yield from envelope_nodes(value[key])


def check_envelope(value, returncode=0):
    if not isinstance(value, dict):
        raise DwsError("DWS 响应不是对象")
    for node in envelope_nodes(value):
        if node.get("ok") is False or node.get("success") is False or node.get("error") or node.get("_err"):
            raise DwsError("DWS 返回失败信封")
        for key in ("outcome", "status"):
            status = node.get(key)
            if status is not None and (not isinstance(status, str) or status.lower() not in SUCCESS):
                raise DwsError("DWS 返回非成功状态")
        if node.get("failures") or node.get("errors"):
            raise DwsError("DWS 返回部分失败，不能当作完整成功")
    if returncode != 0:
        raise DwsError("DWS 退出码非零：" + str(returncode))
    return value


def find_payload(value, key):
    for node in envelope_nodes(value):
        if key in node:
            return node
    raise DwsError("DWS 响应缺少必要字段：" + key)


def complete_list(value, key, minutes=False):
    check_envelope(value)
    body = find_payload(value, key)
    items = body[key]
    if not isinstance(items, list) or any(not isinstance(x, dict) for x in items):
        raise DwsError("列表响应结构无效：" + key)
    nodes = list(envelope_nodes(value))
    for node in nodes:
        paging = (node.get("meta") or {}).get("pagination") or {}
        if node.get("complete") is False or node.get("hasMore") is True or paging.get("has_more") is True:
            raise DwsError("分页未完成，停止本轮同步")
        if node.get("nextCursor") or paging.get("next_token"):
            raise DwsError("仍有分页游标，停止本轮同步")
    complete = any(n.get("complete") is True for n in nodes)
    if minutes and not complete:
        raise DwsError("听记搜索没有 complete=true 证据")
    terminal = any(n.get("hasMore") is False or ("nextCursor" in n and n["nextCursor"] in (None, "")) or
                   (n.get("meta") or {}).get("pagination", {}).get("endpoint_exhausted") is True for n in nodes)
    if not minutes and not (complete or terminal):
        raise DwsError("表格查询没有分页结束证据")
    return items


class DwsClient:
    def __init__(self, config, runner=subprocess.run):
        self.config, self.runner = config, runner

    def call(self, args, timeout=180):
        if self.runner is subprocess.run:
            require_server_runtime()
        cmd = [self.config.dws_bin] + list(args) + ["--format", "json"]
        if self.config.profile:
            cmd += ["--profile", self.config.profile]
        try:
            result = self.runner(cmd, capture_output=True, text=True, timeout=timeout, check=False)
        except subprocess.TimeoutExpired as exc:
            raise DwsError("DWS 调用超时，写入结果可能未知") from exc
        except OSError as exc:
            raise DwsError("无法启动 DWS，检查 PMSYNC_DWS_BIN") from exc
        try:
            payload = json.loads(result.stdout)
        except (ValueError, TypeError) as exc:
            raise DwsError("DWS 没有返回有效 JSON，写入结果可能未知") from exc
        return check_envelope(payload, result.returncode)

    def records(self, table, fields):
        args = ["aitable", "record", "query", "--base-id", self.config.base_id, "--table-id", table,
                "--field-ids", ",".join(fields), "--limit", "100", "--all", "--page-limit", str(self.config.page_limit)]
        return complete_list(self.call(args), "records")

    def search(self, start, end):
        args = ["minutes", "+search", "--scope", "all", "--start", start.isoformat(), "--end", end.isoformat(),
                "--page-all", "--page-limit", str(self.config.page_limit)]
        rows = complete_list(self.call(args), "minutes", minutes=True)
        unique = {}
        for item in rows:
            mid = item.get("taskUuid")
            if not isinstance(mid, str) or not mid:
                raise DwsError("听记列表缺少 taskUuid")
            if mid in unique and unique[mid] != item:
                raise DwsError("同一听记 ID 出现冲突元数据，需复核")
            unique[mid] = item
        return list(unique.values())

    def detail(self, mid):
        return extract_artifacts(self.call(["minutes", "+detail", "--id", mid,
                                           "--artifacts", "summary,keywords,todos"]), mid)

    def write(self, operation):
        args = ["aitable", "record", "create"] if operation["kind"] == "create" else ["aitable", "+record-update"]
        args += ["--base-id", self.config.base_id, "--table-id", self.config.comm_table,
                 "--records", json.dumps([operation["payload"]], ensure_ascii=False)]
        if operation["kind"] == "update":
            args += ["--yes"]
        return self.call(args, timeout=300)


def extract_artifacts(value, mid):
    """兼容旧单条平铺及带 taskUuid 的 items；未识别结构明确失败。"""
    check_envelope(value)
    if any(node.get("complete") is False for node in envelope_nodes(value)):
        raise DwsError("听记详情声明不完整，未把部分产物当完整成功")
    body = None
    for node in envelope_nodes(value):
        if all(key in node for key in ("summary", "keywords", "todos")):
            body = node
            break
        if isinstance(node.get("items"), list):
            candidates = [x for x in node["items"] if isinstance(x, dict) and x.get("taskUuid") == mid]
            if len(candidates) == 1:
                check_envelope(candidates[0])
                body = candidates[0].get("artifacts", candidates[0])
                break
    if not isinstance(body, dict):
        raise DwsError("听记详情结构无法识别，未把缺失产物当空内容")
    if body.get("taskUuid", mid) != mid:
        raise DwsError("听记详情 ID 与请求不一致")
    check_envelope(body)
    if body.get("complete") is False:
        raise DwsError("该听记的产物不完整")
    output = {}
    for source, target in (("summary", "summary"), ("keywords", "kw"), ("todos", "todo")):
        item = body.get(source)
        if not isinstance(item, dict):
            raise DwsError("听记产物缺失：" + source)
        check_envelope(item)
        if any(node.get("complete") is False for node in envelope_nodes(item)):
            raise DwsError("听记产物不完整：" + source)
        raw = item.get("result", item.get("data", item))
        if not isinstance(raw, dict):
            raise DwsError("听记产物结构无效：" + source)
        state = raw.get("state", item.get("state"))
        if state in ("failed", "unsupported_shape", "pending", "processing"):
            raise DwsError("听记产物未就绪：" + source)
        if state == "known_empty":
            output[target] = ""
            continue
        if source == "summary":
            text = raw.get("fullSummary", raw.get("summary"))
            if not isinstance(text, str) or not text.strip():
                raise DwsError("摘要缺少有效内容或明确空状态")
        elif source == "keywords":
            values = raw.get("keywords")
            if not isinstance(values, list) or not all(isinstance(x, str) for x in values):
                raise DwsError("关键词结构无法识别")
            text = "、".join(values)
        else:
            if state != "ready":
                raise DwsError("行动项缺少 ready/known_empty 状态")
            values = raw.get("items")
            if not isinstance(values, list):
                raise DwsError("行动项 items 结构无效")
            texts = []
            for value in values:
                text = (value.get("content") or value.get("text")) if isinstance(value, dict) else value
                if not isinstance(text, str):
                    raise DwsError("行动项正文结构无效")
                texts.append(text)
            text = "；".join(texts)
        output[target] = text
    return output


def norm(text):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(text or ""))).casefold()


def company(text):
    value = re.sub(r"^深圳市?", "", norm(text))
    return re.sub(r"(?:股份有限公司|有限责任公司|有限公司)$", "", value)


def match_project(title, org, projects, aliases=None, self_orgs=()):
    """完整项目名、完整规范客户名或显式简称；歧义留空，不猜前两字。"""
    title, org = norm(title), company(org)
    aliases = aliases or {}
    title_hits = {p["id"] for p in projects if len(norm(p["name"])) >= 4 and norm(p["name"]) in title}
    client_hits = set()
    for project in projects:
        canonical = company(project["client"])
        approved = [norm(x) for x in aliases.get(project["client"], []) if len(norm(x)) >= 2]
        if ((canonical and canonical == org) or (len(canonical) >= 4 and canonical in title)
                or any(alias in title for alias in approved)):
            client_hits.add(project["id"])
    if any(x in title for x in ("内部", "周例会", "例会", "无实质内容")) or org in {company(x) for x in self_orgs}:
        return None, "内部或本组织会议，待人工判断是否归档"
    candidates = title_hits & client_hits if title_hits and client_hits else (title_hits or client_hits)
    if title_hits and client_hits and not candidates:
        return None, "标题项目与客户证据冲突"
    if len(candidates) != 1:
        return None, "多个候选项目" if candidates else "缺少可确定的项目依据"
    return next(p for p in projects if p["id"] in candidates), "完整项目或客户匹配"


def truncated(text, limit):
    marker = "\n…(全文见听记链接)"
    return text if len(text) <= limit else text[:limit - len(marker)] + marker


def build_new(minute, project, artifacts, members, config):
    f = config.fields
    cells = {f["title"]: ("[待复核] " if not project else "") + str(minute.get("title") or "未命名听记"),
             f["mid"]: minute["taskUuid"], f["source"]: "闪记"}
    if minute.get("startTime") is not None:
        try:
            cells[f["date"]] = dt.datetime.fromtimestamp(float(minute["startTime"]) / 1000, TZ).date().isoformat()
        except (ValueError, TypeError, OverflowError, OSError) as exc:
            raise SyncError("听记 startTime 不是有效毫秒时间戳") from exc
    if minute.get("url"):
        cells[f["link"]] = minute["url"]
    if project:
        cells[f["proj"]] = {"linkedRecordIds": [project["id"]]}
    # 只接受唯一且完全一致的成员名，不用名字包含关系匹配客户录音人。
    name = norm((minute.get("flashUserInfo") or {}).get("name"))
    matching = [m for m in members if name and norm(m["name"]) == name]
    if len(matching) == 1 and config.corp_id:
        cells[f["member"]] = [{"userId": matching[0]["uid"], "corpId": config.corp_id}]
    for key, text in artifacts.items():
        if text:
            cells[f[key]] = truncated(text, config.text_limit)
    return {"cells": cells}


def missing_patch(record, artifacts, config):
    """只补三个空产物字段；人工项目、标题、人员和已有内容均不修改。"""
    return {config.fields[key]: truncated(text, config.text_limit) for key, text in artifacts.items()
            if text and not record["cells"].get(config.fields[key])}


def index_records(records, mid_field):
    output = {}
    for record in records:
        if not isinstance(record.get("cells"), dict) or not (record.get("recordId") or record.get("id")):
            raise DwsError("表格记录缺少 cells 或 recordId")
        mid = record["cells"].get(mid_field)
        if mid:
            if not isinstance(mid, str):
                raise DwsError("听记 ID 字段类型不是字符串")
            if mid in output:
                raise SyncError("沟通表已存在重复听记 ID，先人工处理重复项")
            output[mid] = record
    return output


def equivalent(field_id, actual, expected, config):
    if field_id == config.fields["date"]:
        if isinstance(actual, (int, float)):
            actual = dt.datetime.fromtimestamp(actual / 1000, TZ).date().isoformat()
        if isinstance(actual, str):
            actual = actual[:10]
    if isinstance(expected, str) and isinstance(actual, dict) and "name" in actual:
        actual = actual["name"]
    if isinstance(expected, dict) and "linkedRecordIds" in expected:
        return isinstance(actual, dict) and sorted(actual.get("linkedRecordIds", [])) == sorted(expected["linkedRecordIds"])
    if field_id == config.fields["member"] and isinstance(expected, list):
        if not isinstance(actual, list):
            return False
        # 仅返回昵称/unionId 时不能证明 userId 写入一致，明确阻塞而不放宽。
        return sorted((x.get("userId"), x.get("corpId")) for x in actual) == sorted(
            (x.get("userId"), x.get("corpId")) for x in expected)
    return actual == expected


def verify_operation(operation, records, config):
    record = index_records(records, config.fields["mid"]).get(operation["mid"])
    if record is None:
        return False
    payload = operation["payload"]
    if operation["kind"] == "update" and (record.get("recordId") or record.get("id")) != payload["recordId"]:
        return False
    return all(equivalent(key, record["cells"].get(key), value, config) for key, value in payload["cells"].items())


def parse_time(value):
    parsed = dt.datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise SyncError("状态时间缺少时区")
    return parsed.astimezone(TZ)


def scan_window(state, now, config, force_rescan=False):
    now = now.astimezone(TZ)
    last = parse_time(state["last_success_at"]) if state.get("last_success_at") else None
    last_rescan = parse_time(state["last_rescan_at"]) if state.get("last_rescan_at") else None
    if last and last > now:
        raise SyncError("成功水位晚于当前时间，请检查机器时钟")
    start = last - dt.timedelta(days=config.overlap_days) if last else now - dt.timedelta(days=config.initial_days)
    rescan = force_rescan or not last_rescan or now - last_rescan >= dt.timedelta(days=config.rescan_every_days)
    if rescan:
        start = min(start, now - dt.timedelta(days=config.rescan_days))
    # 停机水位不会被固定回看天数截断；恢复后仍覆盖停机期间。
    return start.replace(hour=0, minute=0, second=0, microsecond=0), now, rescan


def read_json(path):
    try:
        result = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise SyncError("配置或状态文件读取失败：" + path.name) from exc
    if not isinstance(result, dict):
        raise SyncError("配置或状态文件必须是 JSON 对象")
    return result


def save_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temp_name = tempfile.mkstemp(prefix=".sync-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_name, path)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)


@contextlib.contextmanager
def sync_lock(path):
    """同机互斥；系统随进程退出释放锁。不要删除或替换正在使用的锁文件。"""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(path, "a+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt
                lock.seek(0)
                if not lock.read(1):
                    lock.write(b"0")
                    lock.flush()
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise SyncError("另一同步进程正在运行，本轮未执行") from exc
        try:
            yield
        finally:
            if os.name == "nt":
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(lock, fcntl.LOCK_UN)


def run_sync(config, client, *, apply=False, now=None, force_rescan=False, backfill_only=False, sleep=time.sleep):
    now = (now or dt.datetime.now(TZ)).astimezone(TZ)
    report = {"run_id": uuid.uuid4().hex, "started_at": now.isoformat(), "timezone": "Asia/Shanghai",
              "mode": "apply" if apply else "dry_run", "status": "running", "planned": [],
              "verified": [], "failures": [], "unresolved": []}
    report_path = config.report_dir / (now.strftime("%Y%m%dT%H%M%S") + "-" + report["run_id"][:8] + ".json")
    try:
        with sync_lock(config.lock_file):
            state = read_json(config.state_file) if config.state_file.exists() else {"version": 1, "pending": {}}
            identity = {"base_id": config.base_id, "comm_table": config.comm_table, "profile": config.profile}
            if state.get("identity", identity) != identity:
                raise SyncError("状态目录属于另一 Base、表或 profile，请使用独立目录")
            if not isinstance(state.get("pending"), dict):
                raise SyncError("状态文件缺少有效 pending 日志")
            state["identity"] = identity
            f = config.fields
            def comm_records():
                return client.records(config.comm_table, list(f.values()))
            initial = comm_records()  # 完整基线失败即停，绝不降成空表。
            existing = index_records(initial, f["mid"])
            report["existing"] = len(existing)
            recovered = False
            for mid, operation in list(state["pending"].items()):
                if verify_operation(operation, initial, config):
                    report["verified"].append({"mid": mid, "kind": operation["kind"], "recovered": True})
                    del state["pending"][mid]
                    recovered = True
                else:
                    report["unresolved"].append(mid)
            if apply and recovered:
                save_json(config.state_file, state)
            if report["unresolved"]:
                report["status"] = "blocked"
                report["failures"].append({"error": "存在未知写入结果；只核对未重放，需要人工检查 pending 日志"})
            else:
                start, end, rescan = scan_window(state, now, config, force_rescan)
                report["window"] = {"start": start.isoformat(), "end": end.isoformat(), "rescan": rescan}
                minutes = [] if backfill_only else client.search(start, end)
                by_mid = {x["taskUuid"]: x for x in minutes}
                report["fetched"] = len(by_mid)
                projects, members = [], []
                if any(mid not in existing for mid in by_mid):
                    for row in client.records(config.project_table, list(config.project_fields.values())):
                        cells, rid = row.get("cells") or {}, row.get("recordId") or row.get("id")
                        if not rid or not isinstance(cells.get(config.project_fields["name"]), str):
                            raise DwsError("项目表结构无效")
                        projects.append({"id": rid, "name": cells[config.project_fields["name"]],
                                         "client": cells.get(config.project_fields["client"]) or ""})
                    for row in client.records(config.member_table, list(config.member_fields.values())):
                        cells = row.get("cells") or {}
                        if cells.get(config.member_fields["name"]) and cells.get(config.member_fields["uid"]):
                            members.append({"name": cells[config.member_fields["name"]], "uid": cells[config.member_fields["uid"]]})
                # 历史缺字段记录单独补全，与听记创建日期窗口无关。
                candidates = set(by_mid) | {mid for mid, row in existing.items()
                    if any(not row["cells"].get(f[k]) for k in ("summary", "kw", "todo"))}
                for mid in sorted(candidates):
                    old = existing.get(mid)
                    if old and all(old["cells"].get(f[k]) for k in ("summary", "kw", "todo")):
                        continue
                    try:
                        artifacts = client.detail(mid)
                        # 取详情期间可能有人编辑；写之前再取空字段，保护人工填写。
                        fresh = index_records(comm_records(), f["mid"]) if apply else existing
                        current = fresh.get(mid)
                        if old and current is None:
                            raise SyncError("记录在同步期间被删除，保留人工操作，不重建")
                        if current:
                            patch = missing_patch(current, artifacts, config)
                            if not patch:
                                continue
                            operation = {"mid": mid, "kind": "update", "payload": {
                                "recordId": current.get("recordId") or current.get("id"), "cells": patch}}
                            reason = "只补空缺摘要、关键词或待办"
                        else:
                            minute = by_mid[mid]
                            project, reason = match_project(minute.get("title"), minute.get("orgName"), projects,
                                                            config.aliases, config.self_orgs)
                            operation = {"mid": mid, "kind": "create", "payload": build_new(
                                minute, project, artifacts, members, config)}
                        report["planned"].append({"mid": mid, "kind": operation["kind"], "reason": reason,
                                                  "fields": list(operation["payload"]["cells"])})
                        if not apply:
                            continue
                        operation["started_at"] = dt.datetime.now(TZ).isoformat()
                        state["pending"][mid] = operation  # 发送前落日志，崩溃恢复也不重放。
                        save_json(config.state_file, state)
                        receipt_error = None
                        try:
                            client.write(operation)
                        except DwsError as exc:
                            receipt_error = str(exc)
                        verified = False
                        for attempt in range(config.verify_attempts):
                            if attempt:
                                sleep(config.verify_delay)
                            verified = verify_operation(operation, comm_records(), config)
                            if verified:
                                break
                        if not verified:
                            report["unresolved"].append(mid)
                            raise SyncError("写后独立回读不符；保留未知状态，未重放")
                        del state["pending"][mid]
                        save_json(config.state_file, state)
                        report["verified"].append({"mid": mid, "kind": operation["kind"], "receipt_error": receipt_error})
                    except (SyncError, ValueError, TypeError, KeyError) as exc:
                        report["failures"].append({"mid": mid, "error": str(exc) if isinstance(exc, SyncError)
                                                   else "输入数据结构无效，未猜测字段含义"})
                        if state["pending"]:
                            break
                report["unresolved"] = sorted(set(report["unresolved"]) | set(state["pending"]))
                report["status"] = "partial" if report["failures"] or report["unresolved"] else ("complete" if apply else "dry_run")
                if apply and report["status"] == "complete":
                    if not backfill_only:
                        state["last_success_at"] = end.isoformat()
                        if rescan:
                            state["last_rescan_at"] = end.isoformat()
                    save_json(config.state_file, state)
    except (SyncError, OSError, ValueError, TypeError, KeyError) as exc:
        report["status"] = "failed"
        report["failures"].append({"error": str(exc) if isinstance(exc, SyncError) else "本地配置、状态或文件操作失败"})
    report["finished_at"] = dt.datetime.now(TZ).isoformat()
    save_json(report_path, report)
    report["report_file"] = str(report_path)
    return report


def require_server_runtime():
    marker = Path("/etc/qianfanjiaofu-crm/server-runtime")
    try:
        if sys.platform.startswith("linux"):
            metadata = marker.lstat()
            if (stat.S_ISREG(metadata.st_mode) and metadata.st_uid == 0
                    and metadata.st_mode & 0o022 == 0
                    and marker.read_text(encoding="utf-8").strip() == "delivery-background-v1"):
                return
    except OSError:
        pass
    raise SyncError("听记同步仅由已登记的交付服务器运行")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="读取现状及计划，不写线上或成功水位（默认）")
    mode.add_argument("--apply", action="store_true", help="执行写入，每条独立回读，未知结果不重放")
    parser.add_argument("--rescan", action="store_true", help="提前执行配置范围内的历史补扫")
    parser.add_argument("--backfill-only", action="store_true", help="只补已有记录空缺产物，不创建记录")
    args = parser.parse_args(argv)
    try:
        require_server_runtime()
        config = Config.from_env()
        report = run_sync(config, DwsClient(config), apply=args.apply, force_rescan=args.rescan,
                          backfill_only=args.backfill_only)
    except (SyncError, ValueError, TypeError) as exc:
        print(json.dumps({"status": "failed", "error": str(exc) if isinstance(exc, SyncError) else "配置无效"}, ensure_ascii=False))
        return 2
    print(json.dumps(report, ensure_ascii=False))
    return 0 if report["status"] in ("complete", "dry_run") else 2

if __name__ == "__main__":
    sys.exit(main())
