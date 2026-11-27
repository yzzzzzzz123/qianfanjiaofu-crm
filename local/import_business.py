"""Adapt the offline workbench's calculations to the fields in the exported workbook."""

import re
from pathlib import Path


def adapt_business(html: str) -> str:
    def replace(old, new):
        nonlocal html
        if html.count(old) != 1:
            raise ValueError(f"导入版经营页面模板不匹配 {old[:60]}")
        html = html.replace(old, new, 1)

    def section(start, end, replacement):
        left = html.index(start)
        right = html.index(end, left)
        replace(html[left:right], replacement)

    def body(name, code):
        # These template declarations keep the outer closing brace in column one.
        pattern = r"(?m)^function " + name + r"\([^\n()]*\)\{"
        match = re.search(pattern, html)
        if not match:
            raise ValueError(f"导入版经营函数缺失 {name}")
        line_end = html.index("\n", match.end())
        rest = html[match.end():line_end]
        close = line_end - 1 if rest.strip().endswith("}") else html.index("\n}", line_end) + 1
        replace(html[match.start():close + 1], match.group() + "\n " + code + "\n}")

    helpers = Path(__file__).with_suffix(".js").read_text(encoding="utf-8")
    replace("function mapState(raw){", helpers + "\nfunction mapState(raw){")
    old_fields = ("contractAmount:optionalNum(f['合同总额']),amount:optionalNum(f['合同总额'])"
                  "??(num(f['产品金额'])+num(f['开发服务包金额'])),estDays:optionalNum(f['评估人天']),"
                  "contractStatus:sel(f['合同状态'])||'已签'")
    new_fields = (
        "contractAmount:optionalNum(f['合同总额']),amount:optionalNum(f['合同总额']),"
        "estDays:optionalNum(f['评估人天']),reportedDays:optionalNum(f['新系统实际人天']),"
        "reportedCollected:optionalNum(f['已回款金额']),reportedReceivable:optionalNum(f['新系统应收金额']),"
        "systemCollected:optionalNum(f['新系统已收金额']),systemOutstanding:optionalNum(f['新系统未收金额']),"
        "reportedCollectionStatus:f['已回款情况']||'',reportedPaymentDetail:f['新系统回款明细']||'',"
        "contractStatus:sel(f['合同状态'])||''"
    )
    replace(old_fields, new_fields)
    body("projectHealth", "return {score:null,level:'待完善',factors:['原表未提供综合健康评分'],dims:[]};")
    body("projectDataGaps", """const checks = [
   ['reportedDays', '实际人天'], ['estDays', '评估人天'], ['reportedCollected', '已回款金额']
 ];
 return checks.filter(([key]) => p[key] == null).map(([, label]) => label);""")
    body("projectOutstanding", """return {
   label: '合同余额', value: importedValue(importedBalance(p)), tone: 'outstanding-metric',
   note: '合同总额减去项目已回款金额，两项均有数值时计算'
 };""")
    body("projectCost", "return importedCosts(p);")
    body("costComment", "return importedCostNote(p);")
    # Retain a confirmed overdue installment. Legacy installment tags lack due dates.
    section("  const pays=paysByProject(p.id);\n  const con=pays.reduce", "  const ops=opsByProject(p.id);",
            """  const latePayments=paysByProject(p.id).filter(item =>
    item.receivableDate && item.receivableDate < today &&
    item.receivable != null && item.received != null && item.received < item.receivable);
  if (latePayments.length) iss.push({sev:'med',tag:'应收逾期',txt:latePayments.length+' 笔已到期分期仍有余额'});
""")
    body("payMini", "return importedTotals(visibleProjects(), importedMetrics.filter(m => !m.days));")
    body("viewPayments", "return importedPaymentPage();")
    body("viewTimesheet", "return importedEffortPage();")
    body("viewDailyTimesheet", "return projectManagerSwitch() + '<div class=\"empty\">原表未提供每日工时明细。</div>' + importedEffortRows();")
    body("renderPersonDayChart", "return importedEffortRows(8);")
    body("renderCostTable", "return importedEffortRows(limit);")
    for name in ("memberLoadList", "renderWorkloadChart"):
        body(name, "return '<div class=\"empty\">原表未提供人员每日工时明细。</div>';")
    section("  const costs=ps.map(p=>({p,c:projectCost(p)})),recorded=", "  html+='<div class=\"dashboard-overview\">",
            "  const costs=ps.map(p=>({p,c:projectCost(p)}));\n"
            "  html+=importedTotals(ps, importedMetrics);\n")
    replace("b.c.overDays-a.c.overDays", "Number(b.c.hasHours)-Number(a.c.hasHours)||b.c.overDays-a.c.overDays")
    replace("依据已录工时与当前评估；未填报不代表零投入。", "取自原表的新系统实际人天和评估人天。")
    replace("<span class=\"tag\">不健康优先</span>", "<span class=\"tag\">已填实际人天优先</span>")
    start = " const effortNote=!cst.hasHours"
    section(start, "\n let html=p.closed?", " const effortNote=importedCostNote(p);")
    section(" const amountLabel=value=>", "  // 运维状态",
            " panels.business+=importedProjectFinance(p)+paymentRows(p.id);\n")
    return html
