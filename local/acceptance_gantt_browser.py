"""Exercise both Gantt charts in Chromium using an isolated imported-data fixture."""
import json
import os
import re
import sqlite3
import subprocess
import tempfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def populate(db_path):
    with closing(sqlite3.connect(db_path)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        version, = db.execute("SELECT version FROM current_import").fetchone()
        # Projects a and b are imported by the loopback fixture with no overall dates.
        rows = [
            ("a", "launch", "启动会", "启动会：2026年11月1日"),
            ("a", "dev", "并行开发", "并行开发：11月2日-11月20日"),
            ("a", "verify", "并行联调", "并行联调：11月10日-11月18日"),
            ("a", "training", "用户培训", "用户培训：11月18日"),
            ("a", "manual", "登记验收", "登记验收：11月20日-11月23日"),
            ("a", "pending", "待定复盘", "待定复盘：双方商定后安排"),
            ("b", "pending-year", "年份待核", "年份待核：11月1日"),
        ]
        for i, (project, stage, name, source) in enumerate(rows):
            record = {"fields": {"所属项目": {"linkedRecordIds": [project]},
                                  "里程碑名称": name, "来源阶段原文": source, "状态": "待核实"}}
            db.execute("INSERT INTO milestones(version,record_id,position,record_json) VALUES(?,?,?,?)",
                       (version, stage, i, json.dumps(record, ensure_ascii=False)))
        db.execute("INSERT INTO workspace_projects(id,source_version) VALUES('a',?) ON CONFLICT DO NOTHING",
                   (version,))
        db.execute("""INSERT INTO workspace_plan_stages
                      (id,project_id,local_stage,name,plan_start,due_on,status,actual_date,revision,updated_at)
                      VALUES('manual','a',0,'登记验收','2026-11-15','2026-11-24','已完成','2026-11-25',1,'2026-11-25')""")
        for i in range(20):
            db.execute("""INSERT INTO workspace_projects (id,name,client,owner,stage,start_date,plan_end)
                       VALUES(?,?,'测试客户','经理a','进行中','2026-11-01','2026-12-01')""",
                       (f"dated-{i:02d}", f"已登记项目 {i:02d}"))


def check_overview(page, base):
    page.goto(base + "/#/overview?section=delivery")
    chart = page.locator("section").filter(has=page.get_by_role("heading", name="项目甘特图", exact=True)).last
    expect(chart).to_be_visible()
    expect(chart.locator(".gantt-track")).to_have_count(20)
    chart.get_by_role("link", name="展开全部项目").click()
    expect(chart.locator(".gantt-track")).to_have_count(21)
    expect(page).to_have_url(re.compile("gantt=all"))
    expect(chart.locator(".today-line")).to_have_count(21)
    bounds = chart.locator(".gantt-track").first.evaluate("""el => {
        const track = el.getBoundingClientRect(), line = el.querySelector('.today-line').getBoundingClientRect();
        return [line.x - track.x, track.right - line.x];
    }""")
    assert min(bounds) > 0, bounds
    row = chart.locator(".gantt-row").filter(has=page.get_by_role("link", name="a", exact=True))
    expect(row.locator(".gantt-span")).to_be_visible()
    expect(row).to_contain_text("已知阶段覆盖")
    expect(row.locator(".gantt-span")).to_have_attribute("title", re.compile("2026-11-01 至 2026-11-25"))
    expect(chart.locator(".gantt-summary")).to_contain_text("21")
    pending = chart.locator("[data-gantt-undated]")
    expect(pending).to_contain_text("b")
    chart.locator(".gantt-undated summary").click()
    expect(pending).to_be_visible()
    expect(pending).to_contain_text("年份")
    expect(chart.locator(".gantt-row").filter(has=page.get_by_role("link", name="b", exact=True))).to_have_count(0)
    same_day = row.locator('.gantt-mark[data-date="2026-11-18"]')
    expect(same_day).to_have_count(1)
    shape = same_day.evaluate("""el => {
        const dot = el.getBoundingClientRect(), bar = el.parentElement.querySelector('.gantt-span').getBoundingClientRect();
        return [Math.abs(dot.y + dot.height / 2 - bar.y - bar.height / 2), getComputedStyle(el, '::after').borderRadius];
    }""")
    assert shape[0] < 2 and shape[1] == '50%', shape
    same_day.scroll_into_view_if_needed()
    page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    same_day.hover()
    tip = page.get_by_role("tooltip")
    expect(tip).to_contain_text("用户培训")
    expect(tip).to_contain_text("并行联调")
    expect(tip).to_contain_text("计划完成：2026-11-18")
    registered = row.locator('.gantt-mark[data-date="2026-11-24"]')
    registered.focus()
    expect(tip).to_contain_text("计划开始：2026-11-15")
    expect(tip).to_contain_text("实际完成：2026-11-25")
    registered.press("Escape")
    expect(tip).to_be_hidden()
    registered.click()
    expect(tip).to_be_visible()
    expect(page).to_have_url(re.compile(r"/overview\?"))
    chart.get_by_role("link", name="收起至 20 个项目").click()
    expect(chart.locator(".gantt-track")).to_have_count(20)
    row.get_by_role("link", name="a", exact=True).click()
    expect(page).to_have_url(re.compile(r"/projects/a\?"))


def check_detail(page, base):
    page.goto(base + "/#/projects/a?tab=delivery")
    chart = page.locator(".plan-chart")
    expect(chart.get_by_role("heading", name="阶段甘特图")).to_be_visible()
    expect(chart).to_contain_text("已知阶段日期范围")
    expect(chart).to_contain_text("项目总体完成日期未登记")
    expect(chart).to_contain_text("待定复盘")
    stages = chart.locator(".plan-chart-stage")
    assert [text.split("\n")[0] for text in stages.locator("h4").all_inner_texts()] == [
        "启动会", "并行开发", "并行联调", "登记验收", "用户培训", "待定复盘"
    ]
    tracks = chart.locator(".plan-track").evaluate_all(
        "nodes => nodes.map(node => {const r=node.getBoundingClientRect();return [r.x,r.width]})"
    )
    assert all(abs(x - tracks[0][0]) < 1 and abs(width - tracks[0][1]) < 1 for x, width in tracks), tracks
    development = stages.filter(has=page.get_by_role("heading", name=re.compile("并行开发"))).locator(".plan-segment")
    testing = stages.filter(has=page.get_by_role("heading", name=re.compile("并行联调"))).locator(".plan-segment")
    expect(development).to_contain_text("2026-11-02")
    expect(development).to_contain_text("2026-11-20")
    expect(testing).to_contain_text("2026-11-10")
    expect(testing).to_contain_text("2026-11-18")
    dev_bar = development.locator(".plan-track .plan-bar").bounding_box()
    test_bar = testing.locator(".plan-track .plan-bar").bounding_box()
    assert (dev_bar and test_bar and dev_bar["x"] < test_bar["x"]
            and test_bar["x"] + test_bar["width"] < dev_bar["x"] + dev_bar["width"]), (dev_bar, test_bar)
    accepted = stages.filter(has=page.get_by_role("heading", name=re.compile("登记验收")))
    manual = accepted.locator('.plan-segment[data-kind="range"]')
    expect(manual).to_contain_text("2026-11-15")
    expect(manual).to_contain_text("2026-11-24")
    expect(manual).not_to_contain_text("2026-11-23")
    actual = accepted.locator('.plan-segment[data-kind="actual"]')
    expect(actual).to_contain_text("2026-11-25")
    pending = stages.filter(has=page.get_by_role("heading", name=re.compile("待定复盘")))
    expect(pending.locator(".plan-segment")).to_have_count(0)
    expect(pending.locator(".plan-unknown")).to_contain_text("日期")
    pending.locator("summary").click()
    expect(pending.get_by_text(re.compile("双方商定后安排"))).to_be_visible()


def main():
    local = Path(__file__).resolve().parent
    runtime = Path("D:/CodexRuntime/qianfanjiaofu-crm/gantt-acceptance") if os.name == "nt" else None
    if runtime:
        runtime.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="delivery-gantt-", dir=runtime) as temp:
        env = {**os.environ, "TEMP": temp, "TMP": temp, "TMPDIR": temp}
        server = subprocess.Popen(["node", str(local / "browser-test-server.cjs")],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
        try:
            fixture = json.loads(server.stdout.readline())
            db_path, = Path(temp).glob("delivery-workspace-test-*/test.sqlite3")
            populate(db_path)
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(headless=True)
                ctx = browser.new_context(timezone_id="Asia/Shanghai",
                                          extra_http_headers={"X-Fixture-Key": fixture["key"]})
                page = ctx.new_page()
                # Keep the date marker inside our fixture even when the suite runs years later.
                page.clock.set_fixed_time(datetime(2026, 11, 13, 4, tzinfo=timezone.utc))
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                check_overview(page, fixture["url"])
                check_detail(page, fixture["url"])
                assert not errors, errors
                browser.close()
            with closing(sqlite3.connect(db_path)) as db:
                assert db.execute("SELECT count(*) FROM workspace_plan_stages").fetchone() == (1,)
                assert db.execute("SELECT plan_end FROM workspace_projects WHERE id='a'").fetchone() == (None,)
            print("PASS: Gantt paging, today line, source milestones, coverage and pending dates, parallel and registered stages")
        finally:
            server.stdin.close()
            server.wait(timeout=15)


if __name__ == "__main__":
    main()
