"""Compare the reference workhour form and action placements, then exercise a real save in an isolated database."""
import json
import subprocess
from pathlib import Path
from urllib.parse import urlencode
from playwright.sync_api import expect, sync_playwright


def measure(dialog, fields, actions):
    controls = [dialog.locator("[data-hour-people] details" if name == "person" else f'[name="{name}"]') for name in fields]
    rects = [node.bounding_box() for node in controls]
    assert all(rects)
    assert max(r["x"] for r in rects) - min(r["x"] for r in rects) <= 2
    assert max(r["width"] for r in rects) - min(r["width"] for r in rects) <= 2
    assert all(a["y"] + a["height"] < b["y"] for a, b in zip(rects, rects[1:]))
    buttons = [dialog.get_by_role("button", name=name, exact=True).bounding_box() for name in actions]
    return dialog.bounding_box()["width"], [abs(b["y"] - buttons[0]["y"]) > 5 for b in buttons]


def check_form(reference, page, base):
    actions = ["取消", "保存并核对"]
    for width in (1440, 375):
        for browser_page in (reference, page):
            browser_page.set_viewport_size({"width": width, "height": 820})
        reference.reload()
        reference.wait_for_selector("[data-action=new-ts]")
        # The reference disables writes. Render its own form against its embedded sample.
        reference.evaluate("openTimesheetEntry()")
        src = measure(reference.locator(".timesheet-entry-modal"), ["projectId", "memberId", "date", "hours", "workType", "note"], actions)
        page.goto(base + "/#/projects/a?tab=delivery")
        page.get_by_role("button", name="填报工时", exact=True).click()
        form = page.locator("dialog.hour-dialog")
        expect(form.locator("footer button")).to_have_text(actions)
        actual = measure(form, ["project", "person", "date", "hours", "type", "content"], actions)
        assert abs(src[0] - actual[0]) <= 2 and actual[1] == [False, False], (width, src, actual)
        assert form.locator(".hour-scroll").evaluate("e=>e.scrollWidth===e.clientWidth")
        form.get_by_role("button", name="取消", exact=True).click()
        expect(form).to_have_count(0)
    page.set_viewport_size({"width": 1280, "height": 850})
    page.get_by_role("button", name="填报工时", exact=True).click()
    form = page.locator("dialog.hour-dialog")
    form.locator("[data-hour-people] summary").click()
    form.locator("[name=person][value=ma]").check()
    form.locator("[name=date]").fill("2025-05-09")
    form.locator("[name=hours]").fill("23")
    expect(form.get_by_role("status")).to_contain_text("超过每日 24 小时上限")
    assert not form.locator("[name=hours]").evaluate("e=>e.checkValidity()")
    form.locator("[name=date]").fill("2025-01-01")
    form.locator("[name=hours]").fill("1.25")
    form.locator("[name=content]").fill("已核对的跨项目工时")
    expect(form.get_by_role("status")).to_contain_text("计入本条后 1.25 小时")
    with page.expect_response(lambda r: "requestId=" in r.url and r.status == 200):
        form.get_by_role("button", name="保存并核对", exact=True).click()
    expect(form).to_have_count(0)
    page.get_by_role("button", name="填报工时", exact=True).click()
    expect(form.locator("[name=project]")).to_have_value("a")
    form.locator("[data-hour-people] summary").click()
    form.locator("[name=person][value=ma]").check()
    form.locator("[name=date]").fill("2025-01-01")
    expect(form.get_by_role("status")).to_contain_text("已录 1.25 小时")
    form.locator("[name=hours]").fill("0.75")
    form.locator("[name=content]").fill("核对中断后重试")
    page.route("**/workhours?*requestId=*", lambda route: route.abort(), times=1)
    form.get_by_role("button", name="保存并核对", exact=True).click()
    expect(form.get_by_role("alert")).to_contain_text("草稿已保留")
    form.get_by_role("button", name="核对已保存记录").click()
    expect(form).to_have_count(0)
    page.goto(base + "/#/workhours?project=a&from=2025-01-01&to=2025-01-01")
    expect(page.locator(".hours-scroll tbody tr")).to_have_count(2)
    expect(page.locator(".hours-stats")).to_contain_text("2 小时")


def check_actions(page, base):
    page.goto(base + "/#/overview?section=finance")
    def action(title, label):
        return page.locator(".dash-section-head").filter(has=page.get_by_role("heading", name=title, exact=True)).get_by_role("link", name=label)
    expect(page.locator(".finance-cost tbody tr")).to_have_count(2)
    expect(action("人天投入", "展开全部")).to_have_count(0)
    action("回款概览", "进回款页").click()
    expect(page.get_by_role("heading", name="回款管理")).to_be_visible()
    expect(page.locator(".rec-head").get_by_role("button", name="添加回款记录")).to_be_visible()
    expect(page.locator(".project-panel-head").get_by_role("button", name="添加回款记录")).to_be_visible()
    page.goto(base + "/#/overview?section=service")
    action("运维到期", "进运维页").click()
    controls = page.locator(".service-calendar-controls")
    expect(controls.get_by_role("link", name="‹ 上月")).to_be_visible()
    controls.get_by_role("link", name="下月 ›").click()
    expect(controls).to_be_visible()
    page.goto(base + "/#/projects?" + urlencode({"owner": "经理a"}))
    projects = page.locator(".project-index-list .project-index-item")
    expect(projects).to_have_count(1)
    expect(projects.first).to_contain_text("经理a")


def main():
    local = Path(__file__).resolve().parent
    server = subprocess.Popen(["node", str(local / "browser-test-server.cjs")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        info = json.loads(server.stdout.readline())
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            reference = browser.new_page()
            reference.goto((local.parent / "preview" / "index.html").as_uri())
            page = browser.new_page(extra_http_headers={"X-Fixture-Key": info["key"]})
            check_form(reference, page, info["url"])
            check_actions(page, info["url"])
            browser.close()
        print("PASS: original form geometry, mobile footer, daily totals, confirmed saves, retry, and ledger controls")
    finally:
        server.stdin.close()
        server.wait(timeout=15)


if __name__ == "__main__":
    main()
