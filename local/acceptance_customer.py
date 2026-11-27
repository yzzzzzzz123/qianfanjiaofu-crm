"""Verify communication parity with isolated records and no external accounts."""
import json
import os
from pathlib import Path
import subprocess

from playwright.sync_api import expect, sync_playwright


def main():
    local=Path(__file__).resolve().parent
    artifacts=Path(os.environ['DELIVERY_TEST_ARTIFACTS']) if os.environ.get('DELIVERY_TEST_ARTIFACTS') else None
    if artifacts:artifacts.mkdir(parents=True,exist_ok=True)
    server=subprocess.Popen(['node',str(local/'browser-test-server.cjs')],stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,text=True,env={**os.environ,'WORKSPACE_COMMUNICATION_FIXTURE':'1'})
    try:
        fixture=json.loads(server.stdout.readline())
        with sync_playwright() as p:
            browser=p.chromium.launch(headless=True)
            page=browser.new_page(extra_http_headers={'X-Fixture-Key':fixture['key']},viewport={'width':1440,'height':1000})
            errors=[]
            page.on('pageerror',lambda error:errors.append(str(error)))
            page.goto(fixture['url']+'/#/comms')
            expect(page.get_by_role('heading',name='客户沟通记录',exact=True)).to_be_visible()
            expect(page.locator('.comm-card')).to_have_count(80)
            expect(page.locator('.rec-head')).to_contain_text('先看关键信息，点击详情查看完整纪要 · 当前 80 条')
            first=page.locator('.comm-card').first
            expect(first).to_contain_text('尚未生成简要总结；可在详情中查看已保存的纪要。')
            expect(first.locator('.comm-keywords .rec-badge')).to_have_text(['测试','交付','范围确认'])
            expect(first.locator('.comm-signals')).to_contain_text('尚未分析 / 待补充')
            expect(page.locator('.comm-card').nth(1)).to_contain_text('未识别到明确风险')
            expect(page.locator('.comm-card').nth(1)).to_contain_text('未识别到明确商机')
            expect(page.locator('.comm-card').nth(1).locator('.comm-brief p')).to_have_text('项目进展 已确认范围 下一步')
            expect(first.locator('.comm-context .rec-green')).to_have_text('情绪 · 积极')
            expect(page.locator('.comm-card').nth(2).locator('.comm-context .rec-red')).to_have_text('情绪 · 消极')
            assert '完整纪要第一段' not in first.inner_text()
            if artifacts:page.screenshot(path=str(artifacts/'communications-list.png'))
            original_url=page.url
            opener=first.get_by_role('button',name='查看详情')
            opener.click()
            dialog=page.locator('dialog.comm-detail-dialog')
            expect(dialog).to_be_visible()
            expect(dialog.get_by_role('heading',name='纪要全文',exact=True)).to_be_visible()
            expect(dialog.get_by_role('button',name='删除记录',exact=True)).to_be_visible()
            expect(dialog.locator('.comm-transcript')).to_have_text('完整纪要第一段\n完整纪要第二段\n<script>window.__unsafeCommunication=true</script>\n'+'原始正文。'*120)
            assert page.evaluate('window.__unsafeCommunication') is None
            source=dialog.get_by_role('link',name='打开听记原文')
            expect(source).to_have_attribute('href','https://shanji.dingtalk.com/app/transcribes/isolated')
            expect(source).to_have_attribute('referrerpolicy','no-referrer')
            expect(source).to_have_attribute('rel','noopener noreferrer')
            if artifacts:page.screenshot(path=str(artifacts/'communication-detail.png'))
            page.keyboard.press('Escape')
            expect(dialog).to_have_count(0)
            expect(opener).to_be_focused()
            assert page.url==original_url
            opener.press('Enter')
            expect(dialog).to_have_count(1)
            page.mouse.click(5,5)
            expect(dialog).to_have_count(0)
            expect(opener).to_be_focused()
            opener.click()
            dialog.get_by_role('button',name='编辑沟通',exact=True).click()
            edit=page.locator('dialog.rec-dialog')
            expect(edit.locator('[name=summary]')).to_have_value('完整纪要第一段\n完整纪要第二段\n<script>window.__unsafeCommunication=true</script>\n'+'原始正文。'*120)
            edit.locator('[name=brief]').fill('人工核对后的简要总结')
            edit.get_by_role('button',name='保存',exact=True).click()
            expect(edit).to_have_count(0)
            expect(page.locator('.comm-card').first).to_contain_text('人工核对后的简要总结')
            assert page.url==original_url
            page.locator('.ledger-filters [name=owner]').select_option(label='经理a')
            expect(page.locator('.comm-card')).to_have_count(40)
            expect(page.locator('.rec-head')).to_contain_text('当前 40 条')
            search=page.get_by_placeholder('搜索纪要 / 客户 / 关键词')
            search.fill('经理a沟通02')
            search.press('Enter')
            expect(page.locator('.comm-card')).to_have_count(1)
            expect(page.locator('.rec-head')).to_contain_text('当前 1 条')
            page.get_by_role('button',name='清除搜索',exact=True).click()
            expect(page.locator('.comm-card')).to_have_count(40)
            page.get_by_role('textbox',name='结束日期',exact=True).fill('2026-11-23')
            page.get_by_role('textbox',name='结束日期',exact=True).press('Tab')
            expect(page.locator('.comm-card')).to_have_count(0)
            expect(page.locator('.rec-head')).to_contain_text('当前 0 条')
            page.get_by_role('textbox',name='结束日期',exact=True).fill('2026-11-24')
            page.get_by_role('textbox',name='结束日期',exact=True).press('Tab')
            expect(page.locator('.comm-card')).to_have_count(40)
            for width in [1440,1000,375]:
                page.set_viewport_size({'width':width,'height':900})
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),width
                page.locator('.comm-card').first.get_by_role('button',name='查看详情').click()
                box=dialog.bounding_box()
                assert box and box['x']>=0 and box['width']<=width and box['height']<=900,(width,box)
                assert abs(box['width']-(width-20 if width<570 else min(780,width-32)))<=2,(width,box)
                assert box['height']<=900*(.94 if width<570 else .90)+2,(width,box)
                expect(dialog.get_by_role('button',name='关闭',exact=True)).to_be_visible()
                if artifacts and width==375:page.screenshot(path=str(artifacts/'communication-mobile.png'))
                page.keyboard.press('Escape')
            page.set_viewport_size({'width':1440,'height':1000})
            page.get_by_role('combobox',name='切换业务身份').select_option(label='经理a · 项目经理')
            expect(page.locator('.comm-card')).to_have_count(40)
            expect(page.locator('.comm-card').filter(has_text='经理b沟通')).to_have_count(0)
            page.locator('.comm-card').first.get_by_role('button',name='查看详情').click()
            expect(dialog.locator('[data-delete-kind]')).to_have_count(0)
            page.keyboard.press('Escape')
            page.get_by_role('combobox',name='切换业务身份').select_option(label='管理员 · 管理员')
            expect(page.locator('.comm-card')).to_have_count(80)
            page.locator('.comm-card').first.get_by_role('button',name='查看详情').click()
            dialog.get_by_role('button',name='删除记录',exact=True).click()
            page.locator('dialog.rec-dialog').get_by_role('button',name='确认删除沟通',exact=True).click()
            expect(page.locator('dialog.rec-dialog')).to_have_count(0)
            expect(page.locator('.comm-card')).to_have_count(79)
            assert not errors,errors
            browser.close()
        print('PASS: 80 isolated communications, card wording, semantic states, full transcript dialog, escaping, focus, edit/save, filters, responsive layout and account scope')
    finally:
        server.stdin.close()
        server.wait(timeout=15)


if __name__=='__main__':
    main()
