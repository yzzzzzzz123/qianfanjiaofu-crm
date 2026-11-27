"""Exercise project plan dragging without mutating a real workspace."""
import json
import os
import sqlite3
import subprocess
import tempfile
from contextlib import closing
from datetime import date, datetime, timezone
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from acceptance_gantt_browser import populate


def check_reference_lines(page, base):
    writes=[]
    def notice(req):
        if req.method not in ("GET","HEAD") and "/api/workspace/" in req.url:
            writes.append(req.method)
    page.on("request", notice)
    for route in ["overview?section=delivery","projects/a?tab=delivery"]:
        page.goto(base + "/#/" + route)
        panel = page.locator("[data-gantt-axis-start]")
        slider = panel.get_by_role("slider", name="拖动甘特图参考日期")
        control = panel.locator("[data-gantt-cursor-controls]")
        field = control.get_by_label("参考日期")
        lines=panel.locator("[data-gantt-cursor-line]")
        expect(field).to_have_value("2026-11-13")
        original=lines.first.evaluate("el=>el.style.left")
        field.fill("2026-11-15")
        expect(slider).to_have_attribute("aria-valuetext","2026-11-15")
        assert lines.first.evaluate("el=>el.style.left")!=original
        slider.focus()
        slider.press("ArrowRight")
        expect(field).to_have_value("2026-11-16")
        slider.press("Escape")
        expect(field).to_have_value("2026-11-15")
        slider.scroll_into_view_if_needed()
        x,y=slider.evaluate("b=>{const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]}")
        page.mouse.move(x,y)
        page.mouse.down()
        page.mouse.move(x+36,y,steps=6)
        page.mouse.up()
        assert field.input_value()!="2026-11-15"
        control.get_by_role("button",name="隐藏参考线").click()
        expect(lines.first).to_be_hidden()
        expect(slider).to_be_hidden()
        control.get_by_role("button",name="显示参考线").click()
        expect(lines.first).to_be_visible()
        control.get_by_role("button",name="回到今天").click()
        expect(field).to_have_value("2026-11-13")
        assert lines.first.evaluate("el=>el.style.left")==original
        slider.scroll_into_view_if_needed()
        x,y=slider.evaluate("b=>{const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]}")
        touch=page.context.new_cdp_session(page)
        touch.send("Emulation.setTouchEmulationEnabled",{"enabled":True})
        for event,xa in [("touchStart",x),("touchMove",x+35),("touchEnd",None)]:
            touch.send("Input.dispatchTouchEvent",{"type":event,"touchPoints":[] if xa is None else [{"x":xa,"y":y}]})
        assert field.input_value()!="2026-11-13"
        touch.detach()
    assert writes==[], writes
    page.remove_listener("request",notice)


def check(page, base, database):
    page.goto(base + "/#/overview?section=delivery")
    panel = page.locator("[data-gantt-axis-start]")
    rows = panel.locator("[data-gantt-project]")
    expect(rows.first).to_be_visible()
    start = date.fromisoformat(panel.get_attribute("data-gantt-axis-start"))
    end = date.fromisoformat(panel.get_attribute("data-gantt-axis-end"))
    row = panel.locator('[data-gantt-project="a"]')
    bar = row.locator(".gantt-span")
    dialog = page.get_by_role("dialog")

    def drag(which, count):
        control = bar.locator(f'[data-gantt-mode="{which}"]')
        control.scroll_into_view_if_needed()
        x, y = control.evaluate("el=>{let r=el.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]}")
        scale = row.locator(".gantt-track").bounding_box()["width"] / (end-start).days
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x+count*scale, y, steps=9)
        expect(panel.locator("[data-gantt-edit-note]")).to_contain_text("待保存")
        page.mouse.up()
        expect(dialog.get_by_role("heading", name="调整项目总体计划")).to_be_visible()

    drag("move", 2)
    expect(dialog).to_contain_text("阶段日期及其原文依据将保留")
    expect(dialog.locator("[name=startDate]")).to_have_value("2026-11-03")
    expect(dialog.locator("[name=planEnd]")).to_have_value("2026-11-27")
    dialog.get_by_role("button", name="取消").click()
    expect(bar).to_have_attribute("data-start", "2026-11-01")

    drag("start", 1)
    expect(dialog.locator("[name=planEnd]")).to_have_value("2026-11-25")
    dialog.get_by_role("button", name="保存总体计划").click()
    expect(bar).to_have_attribute("data-start", "2026-11-02")
    expect(row.locator('.gantt-mark[data-date="2026-11-18"]')).to_be_visible()
    expect(row.locator('.gantt-mark[data-date="2026-11-01"]')).to_have_count(0)
    original_end = bar.get_attribute("data-end")
    right = bar.locator('[data-gantt-mode="end"]')
    right.focus()
    right.press("ArrowRight")
    expect(panel.locator("[data-gantt-edit-note]")).to_contain_text("2026-11-26")
    right.press("Escape")
    expect(bar).to_have_attribute("data-end", original_end)
    right.press("ArrowRight")
    right.press("Enter")
    expect(dialog.locator("[name=planEnd]")).to_have_value("2026-11-26")
    dialog.get_by_role("button", name="保存总体计划").click()
    expect(bar).to_have_attribute("data-end", "2026-11-26")
    page.reload()
    expect(bar).to_have_attribute("data-end", "2026-11-26")
    drag("end", 1)
    with closing(sqlite3.connect(database)) as other, other:
        other.execute("UPDATE workspace_projects SET revision=revision+1,plan_end='2026-11-28' WHERE id='a'")
    dialog.get_by_role("button", name="保存总体计划").click()
    expect(dialog.get_by_role("alert")).to_contain_text("已被修改")
    expect(dialog.locator("[name=planEnd]")).to_have_value("2026-11-27")
    dialog.get_by_role("button", name="取消").click()
    page.reload()
    expect(bar).to_have_attribute("data-end", "2026-11-28")
    touch = page.context.new_cdp_session(page)
    touch.send("Emulation.setTouchEmulationEnabled", {"enabled": True})
    control = bar.locator('[data-gantt-mode="move"]')
    control.scroll_into_view_if_needed()
    x, y = control.evaluate("el=>{const r=el.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]}")
    for event, xa in [("touchStart", x), ("touchMove", x+18), ("touchEnd", None)]:
        touch.send("Input.dispatchTouchEvent", {"type": event, "touchPoints": [] if xa is None else [{"x": xa, "y": y}]})
    expect(dialog.get_by_role("heading", name="调整项目总体计划")).to_be_visible()
    dialog.get_by_role("button", name="取消").click()
    touch.detach()
    control.click()
    expect(page.get_by_role("heading", name="a", exact=True)).to_be_visible()
    with closing(sqlite3.connect(database)) as db:
        assert db.execute("SELECT actual_date FROM workspace_plan_stages WHERE id='manual'").fetchone()==("2026-11-25",)
        assert db.execute("SELECT start_date,plan_end FROM workspace_projects WHERE id='a'").fetchone()==("2026-11-02","2026-11-28")


def main():
    local = Path(__file__).resolve().parent
    root = Path("D:/CodexRuntime/qianfanjiaofu-crm/gantt-acceptance") if os.name=="nt" else None
    if root:
        root.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root) as temp:
        server=subprocess.Popen(["node",str(local/"browser-test-server.cjs")],stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE,text=True,env={**os.environ,"TEMP":temp,"TMP":temp,"TMPDIR":temp})
        try:
            fixture=json.loads(server.stdout.readline())
            database,=Path(temp).glob("delivery-workspace-test-*/test.sqlite3")
            populate(database)
            with sync_playwright() as pw, pw.chromium.launch() as browser:
                page=browser.new_page(viewport={"width":1440,"height":900},extra_http_headers={"X-Fixture-Key":fixture["key"]})
                page.clock.set_fixed_time(datetime(2026,11,13,4,tzinfo=timezone.utc))
                check_reference_lines(page, fixture["url"])
                check(page,fixture["url"],database)
            print("PASS: pointer and touch dragging, endpoints, keyboard, preview, cancellation, conflict, persistence and source milestones")
        finally:
            server.stdin.close()
            server.wait(timeout=15)


if __name__=="__main__":
    main()
