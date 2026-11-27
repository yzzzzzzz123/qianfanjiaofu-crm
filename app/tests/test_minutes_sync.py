"""纯本地回归：DWS 进程入口全部替换为假 CLI，不读取凭据、不访问网络。"""
import copy
import datetime as dt
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("minutes_sync_under_test", ROOT / "pmsync" / "sync_minutes.py")
sync = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = sync
spec.loader.exec_module(sync)
NOW = dt.datetime(2026, 10, 16, 18, 0, tzinfo=sync.TZ)


def bundle(summary="摘要", keywords=None, todos=None):
    return {"ok": True, "outcome": "success", "summary": {"result": {"fullSummary": summary}},
            "keywords": {"result": {"keywords": ["验收"] if keywords is None else keywords}},
            "todos": {"result": {"state": "ready", "items": [{"content": "确认验收"}] if todos is None else todos}}}


class FakeCLI:
    def __init__(self, cfg):
        self.cfg = cfg
        self.rows = []
        self.minutes = [{"taskUuid": "m1", "title": "产研电子签集成评审", "orgName": "深圳小阔日化股份有限公司",
                         "startTime": int(NOW.timestamp() * 1000), "url": "https://example.invalid/minutes/m1"}]
        self.details = {"m1": bundle()}
        self.calls, self.writes = [], []
        self.query_failure = False
        self.search_incomplete = False
        self.write_mode = "success"
        self.detail_hook = None
        self.projects = [{"recordId": "p1", "cells": {cfg.project_fields["name"]: "产研电子签集成",
                                                     cfg.project_fields["client"]: "深圳小阔日化股份有限公司"}}]

    def __call__(self, cmd, **kwargs):
        self.calls.append(copy.deepcopy(cmd))
        self.assert_safe(cmd)
        def result(value, code=0):
            return SimpleNamespace(stdout=json.dumps(value, ensure_ascii=False), stderr="", returncode=code)
        def arg(name):
            return cmd[cmd.index(name) + 1]
        if cmd[1:4] == ["aitable", "record", "query"]:
            if self.query_failure:
                return result({"ok": False, "error": {"message": "sensitive-token-must-not-leak"}}, 1)
            table = arg("--table-id")
            rows = self.rows if table == self.cfg.comm_table else self.projects if table == self.cfg.project_table else []
            return result({"ok": True, "outcome": "success", "data": {"records": copy.deepcopy(rows), "hasMore": False}})
        if cmd[1:3] == ["minutes", "+search"]:
            return result({"success": True, "data": {"minutes": copy.deepcopy(self.minutes),
                                                     "complete": not self.search_incomplete}})
        if cmd[1:3] == ["minutes", "+detail"]:
            mid = arg("--id")
            if self.detail_hook:
                self.detail_hook(mid)
            return result(copy.deepcopy(self.details[mid]))
        if cmd[1:4] == ["aitable", "record", "create"] or cmd[1:3] == ["aitable", "+record-update"]:
            payload = json.loads(arg("--records"))[0]
            self.writes.append(copy.deepcopy(payload))
            # 写前持久日志必须已经存在。
            pending = sync.read_json(self.cfg.state_file)["pending"]
            assert pending
            if self.write_mode != "timeout_absent":
                if "recordId" in payload:
                    next(r for r in self.rows if r["recordId"] == payload["recordId"])["cells"].update(payload["cells"])
                else:
                    self.rows.append({"recordId": "created-" + str(len(self.rows)), "cells": copy.deepcopy(payload["cells"])})
                if self.write_mode == "wrong_payload":
                    self.rows[-1]["cells"][self.cfg.fields["summary"]] = "错误内容"
            if self.write_mode.startswith("timeout"):
                raise subprocess.TimeoutExpired(cmd, 300)
            return result({"ok": True, "outcome": "success", "data": {"accepted": True}})
        raise AssertionError("未预期的模拟命令：" + " ".join(cmd[:4]))

    def assert_safe(self, cmd):
        assert cmd[0] == "mock-dws"
        assert "--format" in cmd
        assert "--profile" in cmd and cmd[cmd.index("--profile") + 1] == "test-profile"


class SyncTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.cfg = sync.Config("test-base", Path(self.temp.name), dws_bin="mock-dws", profile="test-profile",
                               verify_attempts=2, verify_delay=0)
        self.fake = FakeCLI(self.cfg)
        self.client = sync.DwsClient(self.cfg, runner=self.fake)

    def run_sync(self, apply=True, **kwargs):
        return sync.run_sync(self.cfg, self.client, apply=apply, now=NOW, sleep=lambda _: None, **kwargs)

    def row(self, mid="m1", **values):
        cells = {self.cfg.fields["mid"]: mid}
        cells.update({self.cfg.fields[k]: v for k, v in values.items()})
        return {"recordId": "r-" + mid, "cells": cells}

    def test_dry_run_never_writes_or_advances_watermark(self):
        report = self.run_sync(apply=False)
        self.assertEqual(report["status"], "dry_run")
        self.assertEqual(len(report["planned"]), 1)
        self.assertFalse(self.fake.writes)
        self.assertFalse(self.cfg.state_file.exists())
        self.assertTrue(Path(report["report_file"]).exists())

    def test_complete_write_verified_by_id_and_payload(self):
        report = self.run_sync()
        self.assertEqual(report["status"], "complete")
        state = sync.read_json(self.cfg.state_file)
        self.assertEqual(state["last_success_at"], NOW.isoformat())
        self.assertEqual(state["pending"], {})
        self.assertEqual(report["verified"][0]["mid"], "m1")
        query = next(c for c in self.fake.calls if c[1:4] == ["aitable", "record", "query"])
        self.assertIn("--all", query)
        self.assertEqual(query[query.index("--limit") + 1], "100")

    def test_baseline_failure_aborts_before_search_or_write(self):
        self.fake.query_failure = True
        report = self.run_sync()
        self.assertEqual(report["status"], "failed")
        self.assertEqual(len(self.fake.calls), 1)
        self.assertFalse(self.fake.writes)
        self.assertNotIn("sensitive-token", json.dumps(report))
        self.assertFalse(self.cfg.state_file.exists())

    def test_incomplete_search_never_writes(self):
        self.fake.search_incomplete = True
        report = self.run_sync()
        self.assertEqual(report["status"], "failed")
        self.assertFalse(self.fake.writes)

    def test_incomplete_or_ambiguous_record_envelopes_rejected(self):
        cases = [{"success": True, "data": {"records": []}},
                 {"ok": True, "data": {"records": [], "hasMore": True}},
                 {"ok": True, "data": {"records": [], "hasMore": False, "nextCursor": "next"}},
                 {"ok": True, "outcome": "partial_failure", "data": {"records": [], "hasMore": False}},
                 {"status": "error", "data": {"records": [], "hasMore": False}}]
        for value in cases:
            with self.subTest(value=value), self.assertRaises(sync.DwsError):
                sync.complete_list(value, "records")

    def test_nonzero_process_status_is_not_success(self):
        runner = lambda *a, **kw: SimpleNamespace(returncode=7, stdout='{"success":true}', stderr="secret")
        with self.assertRaises(sync.DwsError):
            sync.DwsClient(self.cfg, runner).call(["minutes", "+detail"])

    def test_invalid_json_is_not_empty_result(self):
        runner = lambda *a, **kw: SimpleNamespace(returncode=0, stdout="not json secret", stderr="")
        with self.assertRaises(sync.DwsError) as err:
            sync.DwsClient(self.cfg, runner).call(["minutes", "+detail"])
        self.assertNotIn("secret", str(err.exception))

    def test_same_search_id_deduped_once(self):
        self.fake.minutes.append(copy.deepcopy(self.fake.minutes[0]))
        report = self.run_sync()
        self.assertEqual(report["fetched"], 1)
        self.assertEqual(len(self.fake.writes), 1)

    def test_duplicate_existing_ids_block_write(self):
        self.fake.rows = [self.row(), self.row()]
        report = self.run_sync()
        self.assertEqual(report["status"], "failed")
        self.assertFalse(self.fake.writes)

    def test_unknown_write_does_not_replay_across_restarts(self):
        self.fake.write_mode = "timeout_absent"
        report = self.run_sync()
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["unresolved"], ["m1"])
        self.assertNotIn("last_success_at", sync.read_json(self.cfg.state_file))
        report2 = self.run_sync()
        self.assertEqual(report2["status"], "blocked")
        self.assertEqual(len(self.fake.writes), 1)

    def test_timeout_with_actual_success_is_reconciled(self):
        self.fake.write_mode = "timeout_present"
        report = self.run_sync()
        self.assertEqual(report["status"], "complete")
        self.assertEqual(len(self.fake.writes), 1)
        self.assertIsNotNone(report["verified"][0]["receipt_error"])
        self.assertEqual(sync.read_json(self.cfg.state_file)["pending"], {})

    def test_count_alone_cannot_pass_wrong_payload(self):
        self.fake.write_mode = "wrong_payload"
        report = self.run_sync()
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["unresolved"], ["m1"])
        self.assertEqual(report["verified"], [])

    def test_interrupted_write_journal_recovered_without_replay(self):
        operation = {"mid": "m1", "kind": "create", "payload": {"cells": {self.cfg.fields["mid"]: "m1"}}}
        sync.save_json(self.cfg.state_file, {"version": 1, "pending": {"m1": operation}})
        self.fake.rows = [self.row(summary="人工摘要", kw="已有词", todo="已确认")]
        report = self.run_sync()
        self.assertEqual(report["status"], "complete")
        self.assertFalse(self.fake.writes)
        self.assertTrue(report["verified"][0]["recovered"])

    def test_missing_keywords_todos_backfill_preserves_manual_association(self):
        self.fake.rows = [self.row(summary="人工摘要", title="人工主题", proj={"linkedRecordIds": ["claimed-project"]},
                                   member=[{"userId": "claimed-person", "corpId": "corp"}])]
        report = self.run_sync()
        self.assertEqual(report["status"], "complete")
        cells = self.fake.writes[0]["cells"]
        self.assertEqual(set(cells), {self.cfg.fields["kw"], self.cfg.fields["todo"]})
        self.assertEqual(self.fake.rows[0]["cells"][self.cfg.fields["summary"]], "人工摘要")
        self.assertEqual(self.fake.rows[0]["cells"][self.cfg.fields["proj"]]["linkedRecordIds"], ["claimed-project"])

    def test_old_missing_record_is_backfilled_outside_search_window(self):
        self.fake.minutes = []
        self.fake.rows = [self.row(summary="原摘要")]
        report = self.run_sync()
        self.assertEqual(report["status"], "complete")
        self.assertEqual(len(self.fake.writes), 1)
        self.assertIn("recordId", self.fake.writes[0])

    def test_manual_edit_during_detail_fetch_is_not_overwritten(self):
        self.fake.rows = [self.row(summary="人工摘要")]
        def edit(_):
            self.fake.rows[0]["cells"][self.cfg.fields["kw"]] = "刚补的关键词"
        self.fake.detail_hook = edit
        report = self.run_sync()
        self.assertEqual(report["status"], "complete")
        self.assertNotIn(self.cfg.fields["kw"], self.fake.writes[0]["cells"])
        self.assertEqual(self.fake.rows[0]["cells"][self.cfg.fields["kw"]], "刚补的关键词")

    def test_detail_failure_retains_watermark_for_retry(self):
        self.fake.details["m1"] = {"ok": False, "outcome": "partial_failure", "summary": {"result": {"fullSummary": "部分"}}}
        report = self.run_sync()
        self.assertEqual(report["status"], "partial")
        self.assertFalse(self.fake.writes)
        self.assertFalse(self.cfg.state_file.exists())
        self.fake.details["m1"] = bundle()
        self.assertEqual(self.run_sync()["status"], "complete")

    def test_backfill_only_does_not_search_create_or_advance_search_watermark(self):
        self.fake.rows = [self.row(summary="原摘要")]
        report = self.run_sync(backfill_only=True)
        self.assertEqual(report["status"], "complete")
        self.assertFalse(any(c[1:3] == ["minutes", "+search"] for c in self.fake.calls))
        self.assertNotIn("last_success_at", sync.read_json(self.cfg.state_file))

    def test_stopped_machine_catches_up_from_last_success(self):
        state = {"last_success_at": "2026-01-01T18:00:00+08:00", "last_rescan_at": NOW.isoformat()}
        start, end, rescan = sync.scan_window(state, NOW, self.cfg)
        self.assertEqual(start.date().isoformat(), "2025-12-29")
        self.assertFalse(rescan)
        self.assertEqual(end, NOW)

    def test_periodic_rescan_covers_later_shared_old_minutes(self):
        state = {"last_success_at": "2026-10-15T18:00:00+08:00", "last_rescan_at": "2026-10-08T18:00:00+08:00"}
        start, _, rescan = sync.scan_window(state, NOW, self.cfg)
        self.assertTrue(rescan)
        self.assertEqual(start.date(), (NOW - dt.timedelta(days=180)).date())
        self.assertEqual(start.utcoffset(), dt.timedelta(hours=8))

    def test_internal_meeting_is_reviewed_even_with_matching_project(self):
        self.fake.minutes[0]["title"] = "（内部）产研电子签集成对齐"
        report = self.run_sync()
        self.assertEqual(report["status"], "complete")
        cells = self.fake.writes[0]["cells"]
        self.assertTrue(cells[self.cfg.fields["title"]].startswith("[待复核]"))
        self.assertNotIn(self.cfg.fields["proj"], cells)

    def test_company_normalization_no_two_character_guess(self):
        self.assertEqual(sync.company("深圳市华宝新能源股份有限公司"), "华宝新能源")
        projects = [{"id": "p", "name": "文控系统迁移", "client": "深圳市华宝新能源股份有限公司"}]
        self.assertIsNone(sync.match_project("华宝沟通", "", projects)[0])
        self.assertEqual(sync.match_project("项目沟通", "深圳华宝新能源有限公司", projects)[0]["id"], "p")

    def test_multiple_projects_for_client_remain_unclaimed(self):
        projects = [{"id": "a", "name": "一期项目", "client": "华宝新能源"},
                    {"id": "b", "name": "二期项目", "client": "华宝新能源"}]
        self.assertIsNone(sync.match_project("沟通", "华宝新能源", projects)[0])

    def test_todos_only_explicit_empty_is_empty(self):
        detail = bundle()
        detail["todos"]["result"] = {"items": []}
        with self.assertRaises(sync.DwsError):
            sync.extract_artifacts(detail, "m1")
        detail["todos"]["result"] = {"state": "known_empty"}
        self.assertEqual(sync.extract_artifacts(detail, "m1")["todo"], "")

    def test_detail_complete_false_is_not_success(self):
        detail = bundle()
        detail["complete"] = False
        with self.assertRaises(sync.DwsError):
            sync.extract_artifacts(detail, "m1")

    def test_explicit_profile_required(self):
        with self.assertRaises(sync.SyncError):
            sync.Config("base", Path(self.temp.name))

    def test_supported_items_envelope_selects_requested_id(self):
        artifacts = bundle()
        artifacts.pop("ok")
        artifacts.pop("outcome")
        data = {"ok": True, "data": {"complete": True, "items": [{"taskUuid": "m1", "artifacts": artifacts}]}}
        self.assertEqual(sync.extract_artifacts(data, "m1")["summary"], "摘要")
        with self.assertRaises(sync.DwsError):
            sync.extract_artifacts(data, "wrong-id")

    def test_lock_blocks_second_process_path(self):
        with sync.sync_lock(self.cfg.lock_file):
            report = self.run_sync()
        self.assertEqual(report["status"], "failed")
        self.assertFalse(self.fake.calls)

    def test_different_base_rejects_state_reuse(self):
        sync.save_json(self.cfg.state_file, {"version": 1, "pending": {}, "identity": {
            "base_id": "another", "comm_table": self.cfg.comm_table, "profile": self.cfg.profile}})
        report = self.run_sync()
        self.assertEqual(report["status"], "failed")
        self.assertFalse(self.fake.calls)

    def test_truncation_includes_marker_within_limit(self):
        text = sync.truncated("长" * 2000, 1000)
        self.assertEqual(len(text), 1000)
        self.assertTrue(text.endswith("…(全文见听记链接)"))


if __name__ == "__main__":
    unittest.main()
