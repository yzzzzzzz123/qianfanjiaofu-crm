"""Run the navigation, account scoping and cross-page save acceptance in Chromium."""
import json
import re
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


MODULES = ["总览", "项目", "工时填报", "项目周报", "客户沟通", "风险", "回款", "运维", "已关闭项目", "设置"]


def check_navigation(page, base):
    page.goto(base + "/#/overview")
    desktop = page.locator("#navigation")
    mobile = page.locator("#mobile-nav")
    expect(desktop.locator("a")).to_have_count(len(MODULES))
    assert desktop.locator("a").evaluate_all("(links) => links.map(a => a.getAttribute('aria-label'))") == MODULES
    expect(desktop.locator("a")).to_have_count(len(MODULES))
    expect(desktop.locator("a[aria-current=page]")).to_have_attribute("aria-label", "总览")
    expect(mobile).to_be_hidden()

    page.set_viewport_size({"width": 375, "height": 812})
    expect(mobile.get_by_role("link")).to_have_text(MODULES[:3])
    more = mobile.get_by_role("button", name="更多模块", exact=True)
    more.click()
    expect(desktop.get_by_role("link")).to_have_count(len(MODULES))
    expect(desktop.locator("a")).to_have_count(len(MODULES))
    assert desktop.locator("a").evaluate_all("(links) => links.map(a => a.getAttribute('aria-label'))") == MODULES
    desktop.get_by_role("link", name="客户沟通", exact=True).click()
    expect(mobile.get_by_role("link")).to_have_text(["总览", "项目", "客户沟通"])
    expect(more).to_be_visible()
    page.locator("#main").get_by_role("link", name="钉钉听记", exact=True).click()
    expect(page.get_by_role("heading", name="钉钉听记", exact=True)).to_be_visible()
    expect(mobile.locator("a[aria-current=page]")).to_have_text("客户沟通")
    expect(mobile.get_by_role("link")).to_have_count(3)
    more.click()
    expect(desktop.locator("a[aria-current=page]")).to_have_attribute("aria-label", "客户沟通")
    expect(desktop.locator("a")).to_have_count(len(MODULES))
    assert desktop.locator("a").evaluate_all("(links) => links.map(a => a.getAttribute('aria-label'))") == MODULES

    page.set_viewport_size({"width": 1280, "height": 800})
    page.goto(base + "/#/minutes")
    expect(page.get_by_role("heading", name="钉钉听记", exact=True)).to_be_visible()
    expect(desktop.locator("a[aria-current=page]")).to_have_attribute("aria-label", "客户沟通")
    picker = page.get_by_role("combobox", name="切换业务身份")
    expect(page.locator(".minute-record .minute-title")).to_have_count(2)
    expect(page.locator(".minute-connections")).to_have_count(0)
    admin_data = page.evaluate("""async (view) => {
      const response = await fetch('/api/workspace/minutes', {headers:{'X-Delivery-View':view}});
      return response.json();
    }""", picker.input_value())
    assert admin_data["pending"] is None
    assert all(source["ownerId"] != admin_data["member"]["id"] for source in admin_data["sources"])
    denied = page.evaluate("""async (view) => {
      const response = await fetch('/api/workspace/minutes/authorize', {
        method:'POST', headers:{'Content-Type':'application/json','X-Delivery-View':view},body:'{}'});
      return response.status;
    }""", picker.input_value())
    assert denied == 403
    filter_owner = page.get_by_role("combobox", name="筛选听记所属成员")
    expect(filter_owner.locator("option")).to_have_text(["全部成员", "经理a", "经理b"])
    filter_owner.select_option(label="经理a")
    expect(page.locator(".minute-record .minute-title")).to_have_text(["经理a个人会议"])
    filter_owner.select_option(label="全部成员")
    expect(page.locator(".minute-record .minute-title")).to_have_count(2)
    page.get_by_role("searchbox", name="搜索听记").fill("经理b")
    page.get_by_role("button", name="查询").click()
    expect(page.locator(".minute-title")).to_have_text(["经理b个人会议"])
    page.get_by_label("结束日期").fill("2000-01-01")
    page.get_by_role("button", name="查询").click()
    expect(page.get_by_text("没有符合条件的听记")).to_be_visible()
    page.get_by_role("button", name="重置").click()
    expect(page.locator(".minute-record .minute-title")).to_have_count(2)
    page.get_by_role("button", name="内容待补齐").click()
    expect(page.get_by_text("没有符合条件的听记")).to_be_visible()
    page.get_by_role("button", name="听记总数").click()
    page.set_viewport_size({"width": 375, "height": 812})
    expect(page.locator(".minute-record .minute-title")).to_have_count(2)
    assert page.locator(".minute-list").evaluate("el => el.scrollWidth <= el.clientWidth")
    page.set_viewport_size({"width": 1280, "height": 800})
    picker.select_option(label="经理a · 项目经理")
    expect(page.locator(".minute-record .minute-title")).to_have_text(["经理a个人会议"])
    expect(page.get_by_role("button", name="连接钉钉账号", exact=True)).to_be_visible()
    expect(desktop.locator("a[aria-current=page]")).to_have_attribute("aria-label", "客户沟通")
    expect(page.get_by_role("combobox", name="筛选听记所属成员")).to_have_count(0)
    colleague = next(source for source in admin_data["sources"] if source["ownerName"] == "经理b")
    denied = page.evaluate("""async ({view,owner,source}) => {
      const headers = {'X-Delivery-View':view};
      const own = await fetch('/api/workspace/minutes', {headers});
      const filtered = await fetch('/api/workspace/minutes?'+new URLSearchParams({owner}), {headers});
      const sync = await fetch('/api/workspace/minutes/sync', {method:'POST',
        headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({sourceId:source})});
      return {own:await own.json(),filtered:filtered.status,sync:sync.status};
    }""", {"view":picker.input_value(),"owner":colleague["ownerId"],"source":colleague["id"]})
    assert denied["filtered"] == 403 and denied["sync"] == 404
    own = denied["own"]
    assert len(own["records"]) == 1 and len(own["sources"]) == 1 and len(own["members"]) == 1
    assert all(row["ownerId"] == own["member"]["id"] for row in own["records"] + own["sources"])
    picker.select_option(label="经理b · 项目经理")
    expect(page.locator(".minute-record .minute-title")).to_have_text(["经理b个人会议"])
    expect(page.get_by_role("combobox", name="筛选听记所属成员")).to_have_count(0)
    picker.select_option(label="管理员 · 管理员")
    expect(page.get_by_role("combobox", name="筛选听记所属成员")).to_be_visible()
    expect(page.locator(".minute-record .minute-title")).to_have_count(2)
    expect(page.locator(".minute-connections")).to_have_count(0)


def check_remote_minutes_authorization(page, base):
    page.goto(base + "/#/minutes")
    page.get_by_role("combobox", name="切换业务身份").select_option(label="经理a · 项目经理")
    expect(page.get_by_role("button", name="连接钉钉账号", exact=True)).to_be_visible()
    code = "TEST-ONLY"
    url = "https://login.dingtalk.com/oauth2/device/verify.htm?user_code=" + code
    member = {"id": "local-fixture-member", "role": "pm", "name": "经理a"}
    pending = {"url": url, "code": code, "flowId": "fixture-authorization-1",
               "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=2)).isoformat()}
    connection = {"id": "fixture-source", "ownerId": member["id"], "status": "connected",
                  "accountName": member["name"], "organization": "隔离测试组织"}
    approved = False
    checked = []

    def read(route):
        records = [{"id": "test-record", "sourceId": connection["id"], "title": "已收录的听记"}] if approved else []
        route.fulfill(json={"member": member, "members": [member], "records": records,
                            "sources": [connection] if approved else [], "pending": None if approved else pending})

    def poll(route):
        nonlocal approved
        checked.append(route.request.post_data_json)
        approved = True
        route.fulfill(json={"status": "connected", "sourceId": connection["id"], "pending": None})

    page.route("**/api/workspace/minutes", read)
    page.route("**/api/workspace/minutes/poll", poll)
    page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=base)
    page.reload()
    copy = page.get_by_role("button", name="复制授权链接", exact=True)
    expect(copy).to_be_visible()
    assert code not in page.locator(".minute-connections").inner_html()
    expect(page.get_by_text("验证码", exact=False)).to_have_count(0)
    copy.click()
    assert page.evaluate("navigator.clipboard.readText()") == url
    expect(page.locator(".minute-record")).to_contain_text("已收录的听记", timeout=12000)
    expect(page.locator(".minute-message")).to_have_text("钉钉授权已核验。")
    expect(page.locator(".minute-connections")).to_have_count(0)
    for label in ["隔离测试组织", "已连接", "导入听记", "断开连接"]:
        expect(page.get_by_text(label, exact=False)).to_have_count(0)
    assert checked == [{"flowId": pending["flowId"]}]
    page.unroute("**/api/workspace/minutes", read)
    page.unroute("**/api/workspace/minutes/poll", poll)
    page.context.clear_permissions()
    page.get_by_role("combobox", name="切换业务身份").select_option(label="管理员 · 管理员")
    expect(page.get_by_role("combobox", name="筛选听记所属成员")).to_be_visible()
    expect(page.locator(".minute-connections")).to_have_count(0)


def check_workhours(page, base):
    page.goto(base + "/#/workhours")
    tabs = page.get_by_role("navigation", name="工时栏目")
    tabs.get_by_role("link", name="成员与项目").click()
    expect(tabs.locator("[aria-current=page]")).to_have_text("成员与项目")
    expect(page.locator("#navigation [aria-current=page]")).to_have_attribute("aria-label", "工时填报")
    tabs.get_by_role("link", name="填报明细").click()
    for title in ["填报明细", "按工作类型", "按项目投入"]:
        expect(page.get_by_role("heading", name=title, exact=True)).to_be_visible()
    expect(page.locator(".hours-stats")).to_contain_text("3.75 人天")
    page.get_by_placeholder("搜索成员 / 项目 / 内容").fill("验收工时 05")
    page.get_by_placeholder("搜索成员 / 项目 / 内容").press("Enter")
    expect(page.locator(".hours-stats")).to_contain_text("0.25 人天")
    expect(page.locator(".hours-scroll tbody tr")).to_have_count(1)
    page.goto(base + "/#/workhours?tab=analysis&date=2025-05-11")
    expect(page.get_by_role("heading", name="项目经理工作量热力图")).to_be_visible()
    expect(page.get_by_role("heading", name="每周人力负载")).to_be_visible()
    colors = []
    for level in range(6):
        cell = page.locator(f".wc-day-cell.wc-level-{level}").first
        expect(cell).to_be_visible()
        colors.append(cell.evaluate("(el) => getComputedStyle(el).backgroundColor"))
    assert len(set(colors)) == 6 and "rgba(0, 0, 0, 0)" not in colors, colors
    expect(page.locator(".wc-week-cell").first).to_be_visible()
    empty = page.locator(".wc-day-cell[data-heat-manager=ma][data-heat-date='2025-05-11']")
    expect(empty).to_have_attribute("aria-label", re.compile("未填报"))
    cell = page.locator(".wc-day-cell[data-heat-manager=ma][data-heat-date='2025-05-09']")
    cell.hover()
    expect(page.get_by_role("tooltip")).to_contain_text("10 小时")
    cell.click()
    detail = page.locator("[data-daily-detail]")
    expect(detail).to_contain_text("2025-05-09")
    expect(detail).to_contain_text("验收工时 09")
    expect(detail).to_contain_text("10 小时")
    expect(detail.get_by_role("button", name="填写该项目工时")).to_be_visible()
    expect(detail).to_contain_text("录入：经理a")
    expect(page.get_by_text("工作日参考：周一至周五")).to_be_visible()
    empty.click()
    page.locator("[data-daily-detail]").get_by_role("button", name="填报工时").click()
    form = page.locator("dialog.hour-dialog")
    expect(form.locator("input[name=date]")).to_have_value("2025-05-11")
    form.get_by_role("button", name="取消", exact=True).click()


def check_project_tab_history(page, base):
    page.goto(base + "/#/projects/a")
    tabs = page.locator(".project-section-tabs")
    expect(tabs.locator("[aria-current]")).to_have_text("交付与工时")
    top = tabs.evaluate("e => { window.scrollBy(0, e.getBoundingClientRect().top - 160); return e.getBoundingClientRect().top; }")
    link = tabs.get_by_role("link", name="工作量清单")
    link.evaluate("e => e.focus({preventScroll: true})")
    page.keyboard.press("Enter")
    for action, title in [(None, "工作量清单"), (page.go_back, "交付与工时"), (page.go_forward, "工作量清单")]:
        if action:
            action()
        expect(tabs.locator("[aria-current]")).to_have_text(title)
        assert abs(tabs.evaluate("e => e.getBoundingClientRect().top") - top) <= 1


def check_workhour_entries(page, base):
    """The same scoped form should open and save without leaving its origin."""
    form = page.locator("dialog.hour-dialog")
    entry = page.get_by_role("button", name="新建项目", exact=True)
    page.goto(base + "/#/overview?section=all&project=a")
    expect(entry).to_be_visible()
    entry.evaluate("(button) => { button.click(); button.click(); }")
    project_form = page.get_by_role("dialog", name="新建项目")
    expect(project_form).to_have_count(1)
    expect(project_form.locator("[name=name]")).to_be_empty()
    saved_url = page.url
    project_form.get_by_role("button", name="取消").click()
    assert page.url == saved_url

    page.goto(base + "/#/projects/a?tab=delivery&owner=经理a")
    tools = page.locator(".project-panel-head").filter(has=page.get_by_role("heading", name="投入与评估"))
    saved_url = page.url
    for width in [1200, 375]:
        page.set_viewport_size({"width": width, "height": 812})
        box, title, status, action = [elem.bounding_box() for elem in [tools, tools.locator("h3"), tools.locator(".rec-badge"), tools.locator(".hour-entry")]]
        assert action["x"] + action["width"] <= box["x"] + box["width"] + 1, (width, box, action)
        gap_left = status["x"] - title["x"] - title["width"]
        gap_right = action["x"] - status["x"] - status["width"]
        assert abs(gap_left - gap_right) <= 2 and gap_left > 0
        assert abs(action["width"] - 68) < 1 and abs(action["height"] - (34 if width == 375 else 30)) < 1
        expect(tools.locator(".hour-entry")).not_to_have_class(re.compile("rec-primary"))
    tools.get_by_role("button", name="填报工时").click()
    expect(form.locator("[name=project]")).to_have_value("a")
    expect(form.locator("[name=person]:checked")).to_have_count(0)
    form.locator("[data-hour-people] summary").click()
    form.locator("[name=person][value=ma]").check()
    form.locator("[name=date]").fill("2025-05-10")
    form.locator("[name=hours]").fill("2")
    form.locator("[name=type]").select_option("项目管理")
    form.locator("[name=content]").fill("项目详情工时测试")
    form.get_by_role("button", name="保存并核对", exact=True).click()
    expect(form).to_have_count(0)
    expect(page.locator(".project-reader .rec-facts").first).to_contain_text("4 人天")
    assert page.url == saved_url
    page.locator(".project-panel-head").filter(has=page.get_by_role("heading", name="近期工时")).get_by_role("link", name="查看工时").click()
    expect(page.locator(".hours-scroll")).to_contain_text("项目详情工时测试")
    page.get_by_role("link", name="返回项目详情").click()
    expect(tools).to_be_visible()
    assert "tab=delivery" in page.url and "owner=" in page.url
    page.set_viewport_size({"width": 1280, "height": 800})

    page.goto(base + "/#/overview?section=daily")
    page.locator("[data-param=date]").fill("2025-05-10")
    daily = page.locator("[data-daily-detail]")
    expect(daily).to_contain_text("项目详情工时测试")
    saved_url = page.url
    page.locator("[data-overview-create-project]").click()
    expect(project_form).to_be_visible()
    project_form.get_by_role("button", name="取消").click()
    daily.get_by_role("button", name="填写该项目工时").click()
    expect(form.locator("[name=project]")).to_have_value("a")
    expect(form.locator("[name=date]")).to_have_value("2025-05-10")
    expect(form.locator("[name=person]:checked")).to_have_count(0)
    form.locator("[data-hour-people] summary").click()
    form.locator("[name=person][value=ma]").check()
    form.locator("[name=hours]").fill("1")
    form.locator("[name=type]").select_option("项目管理")
    form.locator("[name=content]").fill("分析页工时测试")
    form.get_by_role("button", name="保存并核对", exact=True).click()
    expect(daily).to_contain_text("分析页工时测试")
    expect(page.locator("[data-param=date]")).to_have_value("2025-05-10")
    assert page.url == saved_url

    page.goto(base + "/#/workhours")
    page.get_by_placeholder("搜索成员 / 项目 / 内容").fill("分析页工时测试")
    page.get_by_placeholder("搜索成员 / 项目 / 内容").press("Enter")
    expect(page.locator(".hours-scroll tbody tr")).to_have_count(1)
    expect(page.locator(".hours-toolbar").get_by_role("button", name="填报工时")).to_have_count(0)
    page.locator(".hours-page-title").get_by_role("button", name="填报工时").click()
    form.locator("[name=project]").select_option("a")
    form.locator("[data-hour-people] summary").click()
    form.locator("[name=person][value=ma]").check()
    form.locator("[name=date]").fill("2025-05-10")
    form.locator("[name=hours]").fill("1")
    form.locator("[name=type]").select_option("项目管理")
    form.locator("[name=content]").fill("分析页工时测试追加")
    form.get_by_role("button", name="保存并核对", exact=True).click()
    expect(page.locator(".hours-scroll tbody tr")).to_have_count(2)
    expect(page.get_by_placeholder("搜索成员 / 项目 / 内容")).to_have_value("分析页工时测试")
    picker = page.get_by_role("combobox", name="切换业务身份")
    picker.select_option(label="经理a · 项目经理")
    page.locator(".hours-page-title button").click()
    expect(form.locator("[name=project] option")).to_have_count(2)
    expect(form.locator("[name=project] option[value=b]")).to_have_count(0)
    form.get_by_role("button", name="取消").click()
    picker.select_option(label="管理员 · 管理员")
    page.locator(".hours-page-title").get_by_role("button", name="填报工时").click()
    expect(form.locator("[name=project] option[value=b]")).to_have_count(1)
    form.get_by_role("button", name="取消").click()


def check_original_action_positions(page, base):
    def right_aligned(row, button):
        box, target = row.bounding_box(), button.bounding_box()
        assert box and target
        inset = row.evaluate("e=>parseFloat(getComputedStyle(e).paddingRight)+parseFloat(getComputedStyle(e).borderRightWidth)")
        assert abs(box["x"] + box["width"] - inset - target["x"] - target["width"]) < 2, (box, target)

    for width in [1440, 375]:
        page.set_viewport_size({"width": width, "height": 900})
        for path, selector in [("overview", ".ov-page-head"), ("workhours", ".hours-page-title")]:
            page.goto(base + "/#/" + path)
            row = page.locator(selector)
            action = row.get_by_role("button", name="新建项目" if path=="overview" else "填报工时", exact=True)
            expect(action).to_be_visible()
            right_aligned(row, action)
            target, title = action.bounding_box(), row.locator("h1").bounding_box()
            assert target["height"] >= 30 and target["width"] >= 64, (width, target)
            assert title["x"] + title["width"] <= target["x"] + 1, (title, target)
        page.goto(base + "/#/projects/a?tab=business")
        head = page.locator(".project-reader-content > .rec-head")
        expect(head.get_by_role("button")).to_have_text(["编辑项目", "关闭留档"])
        group = head.locator(".rec-actions")
        if width == 375:
            assert group.bounding_box()["y"] > head.get_by_role("heading").bounding_box()["y"]
        else:
            right_aligned(head, group)
        expect(page.locator(".project-renewals").get_by_role("button", name="登记服务期限")).to_be_visible()
        payments = page.locator(".project-panel-head").filter(has=page.get_by_role("heading", name="分期回款记录"))
        right_aligned(payments, payments.get_by_role("button", name="添加回款记录"))
        expect(page.locator(".project-panel-head").filter(has=page.get_by_role("heading", name="运维状态")).get_by_role("button")).to_have_count(0)
        tabs = page.get_by_role("navigation", name="项目详情分组")
        for tab, section, name, dialog_title in [
            ("沟通与责任", "客户问题与责任确认", "+ 登记客户问题", "新增客户问题"),
            ("沟通与责任", "客户沟通记录", "+ 添加", "新增沟通"),
            ("规则与风险", "风险登记", "+ 添加", "新增风险"),
        ]:
            tabs.get_by_role("link", name=tab).click()
            row = page.locator(".project-panel-head").filter(has=page.get_by_role("heading", name=section, exact=True))
            btn = row.get_by_role("button", name=name, exact=True)
            right_aligned(row, btn)
            btn.click()
            dialog = page.get_by_role("dialog")
            expect(dialog.get_by_role("heading", name=dialog_title)).to_be_visible()
            expect(dialog.locator("[name=projectId]")).to_have_value("a")
            dialog.get_by_role("button", name="取消").click()
        page.goto(base + "/#/overview?section=daily")
        date_controls = page.locator(".hours-date-controls")
        expect(date_controls.get_by_role("button")).to_have_text(["‹", "›", "今天"])
        expect(page.get_by_role("group", name="分析项目经理").get_by_role("button")).to_have_text(["全部", "经理a", "经理b"])
        heat = page.locator(".hours-detail").filter(has=page.get_by_role("heading", name="项目经理工作量热力图"))
        scope = heat.get_by_role("group", name="热力图投入范围")
        expect(scope).to_be_visible()
        expect(heat.get_by_role("group", name="工作量日期范围").get_by_role("button")).to_have_text(["近 7 天", "近 14 天", "近 30 天", "近 60 天"])
        scope.get_by_role("button", name="负责项目的团队").click()
        expect(scope.get_by_role("button", name="负责项目的团队")).to_have_attribute("aria-pressed", "true")
    page.set_viewport_size({"width": 1280, "height": 800})


def check_daily_alignment(page, base):
    page.goto(base + "/#/overview?section=daily&date=2025-05-07")
    heat = page.locator(".wc-day-table")
    expect(heat.locator("thead .wc-date-heading")).to_have_count(14)
    expect(page.locator(".daily-metric-personal strong")).to_have_text("6 小时")
    page.get_by_role("button", name="后一天").evaluate("(button) => { button.click(); button.click(); }")
    date = page.get_by_label("工作日期", exact=True)
    expect(date).to_have_value("2025-05-09")
    expect(page.locator(".daily-metric-personal strong")).to_have_text("10 小时")
    manager = page.get_by_role("group", name="分析项目经理").get_by_role("button", name="经理a", exact=True)
    manager.click()
    compare = page.locator(".daily-compare")
    expect(compare.locator("tbody tr")).to_have_count(1)
    expect(compare.locator(".daily-project-allocation li b")).to_have_text(["10 小时", "10 小时"])
    page.get_by_role("group", name="热力图投入范围").get_by_role("button", name="负责项目的团队").click()
    detail = page.locator("[data-daily-detail]")
    expect(detail.get_by_role("button", name="负责项目团队工作")).to_have_attribute("aria-pressed", "true")
    expect(detail.locator(".daily-type-totals")).to_contain_text("10 小时")
    detail.locator(".hours-day-project h3 a").click()
    page.get_by_role("link", name="返回交付总览").click()
    expect(date).to_have_value("2025-05-09")
    expect(manager).to_have_attribute("aria-pressed", "true")
    expect(detail.get_by_role("button", name="负责项目团队工作")).to_have_attribute("aria-pressed", "true")
    expect(compare.locator("header time")).to_have_text("2025-05-09")
    heat.locator("[data-heat-date='2025-05-07']").click()
    expect(detail).to_contain_text("验收工时 07")
    expect(heat.locator(".wc-date-picked")).to_have_text("5/7")
    expect(compare.locator("header time")).to_have_text("2025-05-07")
    expect(page.locator(".daily-metric-personal strong")).to_have_text("6 小时")
    heat_end = page.get_by_label("热力图结束日期")
    heat_end.fill("2025-02-01")
    expect(page.locator(".daily-analysis [role=alert]")).to_contain_text("顺序正确")
    expect(heat_end).to_have_value("2025-05-07")
    expect(heat.locator(".wc-date-picked")).to_have_text("5/7")


def check_overview(page, base):
    page.goto(base + "/#/overview")
    nav = page.get_by_role("navigation", name="总览分区")
    panels = {
        "整体态势": ["优先处理", "实际与预计投入"],
        "交付与进度": ["项目甘特图", "人力负载 · 每周投入", "里程碑预警"],
        "经营与回款": ["人天投入", "回款概览"],
        "风险·客户·运维": ["高优先级风险", "客户问题与责任确认", "运维到期"],
        "每日分析": ["项目经理工作量热力图", "项目经理每日投入"],
    }
    expect(nav.get_by_role("link")).to_have_text(list(panels))
    for label, headings in panels.items():
        nav.get_by_role("link", name=label, exact=True).click()
        expect(nav.locator("[aria-current=page]")).to_have_text(label)
        expect(page.locator("#navigation [aria-current=page]")).to_have_attribute("aria-label", "总览")
        for heading in headings:
            expect(page.get_by_role("heading", name=heading, exact=True)).to_be_visible()
        if label == "交付与进度":
            expect(page.locator("[data-weekly] .wc-week-cell").first).to_be_visible()
        if label == "每日分析":
            expect(page.locator(".wc-day-cell").first).to_be_visible()


def main():
    local = Path(__file__).resolve().parent
    server = subprocess.Popen(
        ["node", str(local / "browser-test-server.cjs")],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
    )
    try:
        fixture = json.loads(server.stdout.readline())
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            ctx = browser.new_context(extra_http_headers={"X-Fixture-Key": fixture["key"]})
            page = ctx.new_page()
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            check_navigation(page, fixture["url"])
            check_remote_minutes_authorization(page, fixture["url"])
            check_overview(page, fixture["url"])
            check_workhours(page, fixture["url"])
            check_project_tab_history(page, fixture["url"])
            check_workhour_entries(page, fixture["url"])
            check_daily_alignment(page, fixture["url"])
            check_original_action_positions(page, fixture["url"])
            page.goto(fixture["url"] + "/#/payments?sort=stage&direction=asc")
            page.wait_for_load_state("networkidle")
            first_page = page.locator("table").filter(has=page.get_by_role("link", name="期次"))
            expect(first_page.locator("tbody tr")).to_have_count(10)
            page.get_by_role("navigation", name="分期记录分页").get_by_role("link", name="下一页").click()
            expect(first_page.locator("tbody tr")).to_have_count(6)
            expect(first_page).to_contain_text("验收款 16")
            page.get_by_role("navigation", name="分期记录分页").get_by_role("link", name="上一页").click()
            target = first_page.locator("tr").filter(has_text="验收款 01")
            target.get_by_role("button", name="编辑", exact=True).click()
            dialog = page.locator("dialog.rec-dialog")
            dialog.locator("[name=received]").fill("5000")
            # Another open page saves the very same row while this form retains its draft.
            second = ctx.new_page()
            second.on("pageerror", lambda error: errors.append(str(error)))
            second.goto(page.url)
            second.wait_for_load_state("networkidle")
            second.locator("tr").filter(has_text="验收款 01").get_by_role("button", name="编辑", exact=True).click()
            winner = second.locator("dialog.rec-dialog")
            winner.locator("[name=received]").fill("3000")
            winner.get_by_role("button", name="保存", exact=True).click()
            expect(winner).to_have_count(0)
            dialog.get_by_role("button", name="保存", exact=True).click()
            expect(dialog.get_by_role("alert")).to_contain_text("已修改")
            expect(dialog.locator("[name=received]")).to_have_value("5000")
            with page.expect_download() as download:
                dialog.get_by_role("button", name="下载当前草稿").click()
            draft = json.loads(download.value.path().read_text(encoding="utf-8"))
            assert draft["values"]["received"] == "5000"
            dialog.get_by_role("button", name="核对已保存记录").click()
            expect(dialog).to_contain_text("3000")
            expect(dialog.locator("[name=received]")).to_have_value("5000")
            second.goto(fixture["url"] + "/#/minutes")
            detail = second.locator("dialog.minute-detail")
            second.get_by_role("button", name="经理a个人会议", exact=True).click()
            expect(detail.get_by_role("button", name="关联项目")).to_have_count(0)
            detail.get_by_role("button", name="关闭听记详情").click()
            second.get_by_role("combobox", name="切换业务身份").select_option(label="经理a · 项目经理")
            own = second.get_by_role("button", name="经理a个人会议", exact=True)
            own.click()
            detail.get_by_role("button", name="关联项目").click()
            choose = second.locator("dialog.rec-dialog")
            expect(choose.locator("[name=projectId]")).to_have_value("")
            choose.locator("[name=projectId]").select_option("a")
            choose.get_by_role("button", name="确认关联").click()
            expect(second.get_by_role("heading", name="经理a个人会议")).to_be_visible()
            expect(second.get_by_text("check-s-a", exact=True)).to_be_visible()
            expect(second.get_by_text("核准的待办", exact=True)).to_be_visible()
            second.goto(fixture["url"] + "/#/minutes")
            own.click()
            expect(detail.get_by_role("link", name="查看关联的项目沟通")).to_be_visible()
            expect(detail.get_by_role("button", name="关联项目")).to_have_count(0)
            assert not errors, errors
            browser.close()
        print("PASS: ten modules, five overview sections, mobile navigation, workload charts, in-place workhour saves, customer minutes, account switching, pagination and concurrent saves")
    finally:
        server.stdin.close()
        server.wait(timeout=15)


if __name__ == "__main__":
    main()
