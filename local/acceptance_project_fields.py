"""Check project field editing on a source-shaped isolated project."""
import json
import os
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def verify(page, url):
    def load():
        page.goto(url + "/#/projects/c?tab=delivery")
        expect(page.locator(".project-reader h2").first).to_have_text("资料待补项目")

    def edit(name):
        page.get_by_role("button", name=name, exact=True).click()
        dialog = page.get_by_role("dialog")
        expect(dialog).to_be_visible()
        return dialog

    def save(dialog):
        dialog.get_by_role("button", name="保存", exact=True).click()
        expect(dialog).to_have_count(0)

    load()
    expect(page.get_by_role("button", name="编辑开始", exact=True)).to_contain_text("未填写")
    expect(page.get_by_role("button", name="填报实际投入", exact=True)).to_contain_text("待填报")
    expect(page.get_by_role("button", name="编辑预计投入", exact=True)).to_contain_text("待评估")
    expect(page.get_by_role("button", name="编辑关联开发")).to_contain_text("测试开发甲")
    expect(page.get_by_role("button", name="编辑关联销售")).to_contain_text("测试销售乙")
    kpi = page.locator(".rec-metric").filter(has=page.get_by_text("人天投入", exact=True))
    kpi.get_by_text("待评估", exact=True).click()
    dialog = page.get_by_role("dialog")
    expect(dialog.get_by_role("heading", name="设置预计投入")).to_be_visible()
    dialog.locator("[name=estimatedDays]").fill("4.25")
    dialog.locator("[name=reason]").fill("初次客户范围核定")
    save(dialog)
    expect(kpi.get_by_text("4.25 人天", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="编辑预计投入")).to_contain_text("4.25 人天")
    state = page.locator(".project-estimate-badge")
    expect(state).to_contain_text("待填报")
    state.focus()
    state.press("Enter")
    dialog = page.get_by_role("dialog")
    expect(dialog.locator("[name=estimatedDays]")).to_have_value("4.25")
    dialog.get_by_text("评估调整记录（1）").click()
    expect(dialog).to_contain_text("初次客户范围核定")
    dialog.locator("[name=estimatedDays]").fill("5")
    dialog.locator("[name=reason]").fill("补充验收范围")
    save(dialog)
    page.get_by_role("button", name="编辑预计投入").click()
    dialog = page.get_by_role("dialog")
    expect(dialog.locator("[name=estimatedDays]")).to_have_value("5")
    expect(dialog.get_by_text("评估调整记录（2）")).to_be_visible()
    dialog.get_by_role("button", name="取消").click()
    dialog = edit("编辑开始")
    dialog.locator("[name=startDate]").fill("2025-02-01")
    dialog.locator("[name=planEnd]").fill("2025-03-20")
    save(dialog)
    dialog = edit("编辑优先级")
    dialog.locator("[name=priority]").select_option("高")
    save(dialog)
    dialog = edit("编辑实际完成")
    dialog.locator("[name=actualEnd]").fill("2025-03-19")
    save(dialog)
    dialog = edit("编辑关联开发")
    dialog.locator("[data-name=developerIds] summary").click()
    dialog.locator("[name=developerIds][value=ma]").check()
    save(dialog)
    dialog = edit("编辑关联销售")
    dialog.locator("[data-name=salesIds] summary").click()
    dialog.locator("[name=salesIds][value=sale-c]").uncheck()
    dialog.locator("[name=salesIds][value=mb]").check()
    save(dialog)
    page.reload()
    for name, value in [("编辑开始", "2025-02-01"), ("编辑计划完成", "2025-03-20"),
                        ("编辑实际完成", "2025-03-19"), ("编辑优先级", "高"),
                        ("编辑关联开发", "测试开发甲"), ("编辑关联销售", "经理b")]:
        expect(page.get_by_role("button", name=name, exact=True)).to_contain_text(value)
    expect(page.get_by_role("button", name="编辑关联开发")).to_contain_text("经理a")
    expect(page.get_by_role("button", name="编辑预计投入")).to_contain_text("5 人天")
    project_edit = edit("编辑项目")
    project_edit.locator(".rec-form-section > summary").filter(has_text="项目成员").click()
    project_edit.locator("[data-name=developerIds] summary").click()
    project_edit.locator("[name=developerIds][value=mb]").check()
    project_edit.locator("[name=note]").fill("同步更新的项目说明")
    project_edit.get_by_role("button", name="保存修改").click()
    expect(project_edit).to_have_count(0)
    expect(page.locator(".project-record-note")).to_have_text("同步更新的项目说明")
    expect(page.get_by_role("button", name="编辑关联开发")).to_contain_text("经理b")
    stage = edit("添加阶段 / 里程碑")
    stage.locator("[name=name]").fill("多人验收")
    stage.locator("[name=planStart]").fill("2025-03-01")
    stage.locator("[name=planDate]").fill("2025-03-05")
    stage.locator("[data-name=ownerIds] summary").click()
    stage.locator("[name=ownerIds][value=ma]").check()
    stage.locator("[name=ownerIds][value=mb]").check()
    save(stage)
    row = page.locator("[data-planning] tbody tr").filter(has_text="多人验收")
    expect(row).to_contain_text("经理a、经理b")
    stage = edit("编辑阶段 多人验收")
    expect(stage.locator("[name=ownerIds]:checked")).to_have_count(2)
    stage.get_by_role("button", name="取消", exact=True).click()
    hours = edit("填报工时")
    hours.locator("[data-hour-people] summary").click()
    hours.locator("[name=person][value=ma]").check()
    hours.locator("[name=person][value=mb]").check()
    hours.locator("[name=date]").fill("2025-03-01")
    hours.locator("[name=hours]").fill("1.25")
    hours.locator("[name=content]").fill("同批登记两人的项目工时")
    expect(hours.get_by_role("status")).to_contain_text("已选 2 人")
    with page.expect_response(lambda r: "requestId=" in r.url and r.status == 200) as receipt:
        hours.get_by_role("button", name="保存并核对", exact=True).click()
    assert {row["memberId"]: row["hours"] for row in receipt.value.json()["rows"]} == {"ma": 1.25, "mb": 1.25}
    expect(hours).to_have_count(0)
    scope = page.get_by_role("combobox", name="切换业务身份")
    scope.select_option(label="经理a · 项目经理")
    expect(page.get_by_role("button", name="关闭留档")).to_have_count(0)
    dialog = edit("编辑优先级")
    dialog.locator("[name=priority]").select_option("中")
    save(dialog)
    page.reload()
    expect(page.get_by_role("button", name="编辑优先级", exact=True)).to_contain_text("中")
    page.goto(url + "/#/projects/b?tab=delivery")
    expect(page.locator(".project-reader")).to_contain_text("不在可见范围")
    expect(page.locator("[data-project-field]")).to_have_count(0)


def main():
    local = Path(__file__).resolve().parent
    server = subprocess.Popen(["node", str(local / "browser-test-server.cjs")], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True, env={**os.environ, "WORKSPACE_FIELD_FIXTURE": "1"})
    try:
        cfg = json.loads(server.stdout.readline())
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            page = browser.new_page(extra_http_headers={"X-Fixture-Key": cfg["key"]})
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            verify(page, cfg["url"])
            assert not errors, errors
            browser.close()
        print("PASS: imported project schedule, priority, staff assignments, persistence and role isolation")
    finally:
        server.stdin.close()
        server.wait(timeout=15)


if __name__ == "__main__":
    main()
