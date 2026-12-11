'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const charts = require('../public/workload-charts.js');
const input = () => ({
  from: '2026-10-13', to: '2026-10-17',
  members: [{ id: 'pm1', name: '经理甲', role: '项目经理' }, { id: 'pm2', name: '经理乙', role: 'PM' }, { id: 'dev', name: '开发甲', role: '开发' }, { id: 'sale', name: '销售甲', role: '销售' }],
  projects: [{ id: 'p1', name: '项目一', pmId: 'pm1', developerIds: ['dev'], salesIds: ['sale'] }, { id: 'p2', name: '项目二', pmId: 'pm2', developerIds: ['pm1', 'dev'] }],
  timesheets: [
    { id: 't1', date: '2026-10-17', projectId: 'p1', memberId: 'pm1', contributionRole: '项目经理', hours: 3 },
    { id: 't2', date: '2026-10-17', projectId: 'p2', memberId: 'pm1', contributionRole: '开发', hours: 5 },
    { id: 't3', date: '2026-10-17', projectId: 'p1', memberId: 'dev', contributionRole: '开发', hours: 6 },
    { id: 't4', date: '2026-10-17', projectId: 'p1', memberId: 'sale', contributionRole: '销售', hours: 8 }
  ]
});

test('周矩阵展开到完整周，按实际人员聚合多项目，销售不生成行或投入', () => {
  const data = input();
  data.timesheets.push({ id: 'monday', date: '2026-10-12', projectId: 'p1', memberId: 'pm1', hours: 2 });
  data.timesheets.push({ id: 'sunday', date: '2026-10-18', projectId: 'p1', memberId: 'dev', hours: 4 });
  const model = charts.weeklyModel(data);
  assert.equal(model.from, '2026-10-12'); assert.equal(model.to, '2026-10-18');
  assert.deepEqual(model.weeks, [{ from: '2026-10-12', to: '2026-10-18' }]);
  assert.deepEqual(model.rows.map(r => r.id), ['pm1', 'pm2', 'dev']);
  assert.equal(model.rows[0].cells[0].hours, 10); assert.equal(model.rows[0].cells[0].days, 1.25);
  assert.equal(model.rows[0].cells[0].projectCount, 2);
  assert.equal(model.rows[2].hours, 10);
  assert.equal(model.rows[1].hasEntries, false);
});

test('周矩阵最多26周，跨年自然周不混淆，不受本地时区影响', () => {
  const model = charts.weeklyModel({ ...input(), from: '2025-01-01', to: '2026-01-01' });
  assert.equal(model.weeks.length, 26); assert.equal(model.truncated, true);
  assert.deepEqual(model.weeks.at(-1), { from: '2025-12-29', to: '2026-01-04' });
  assert.equal(model.from, '2025-07-07');
});

test('关闭、缺失项目、非法工时日期不纳入，已结项仍按活跃口径保留', () => {
  const data = input();
  data.projects[0].status = '已结项';
  data.projects.push({ id: 'closed', pmId: 'closed-pm', developerIds: ['closed-dev'], closed: { reason: '终止' } });
  for (const [index, record] of [
    { projectId: 'closed', memberId: 'closed-pm' }, { projectId: 'missing' }, { hours: -5 }, { hours: '8' }, { date: '2026-10-17T00:00:00Z' }, { contributionRole: '销售' }
  ].entries()) data.timesheets.push({ ...data.timesheets[0], id: 'bad-' + index, hours: 100, ...record });
  const model = charts.weeklyModel(data);
  assert.deepEqual(model.rows.map(row => row.id), ['pm1', 'pm2', 'dev']);
  assert.equal(model.rows[0].hours, 8);
});

test('周矩阵保留缺失名册的关联与历史交付人员，角色快照优先', () => {
  const data = input();
  data.projects[0].developerIds.push('missing-dev');
  data.timesheets.push({ ...data.timesheets[0], id: 'history', memberId: 'former', contributionRole: 'PM', hours: 1 });
  data.timesheets.push({ ...data.timesheets[0], id: 'pm-sales', contributionRole: '销售', hours: 10 });
  const model = charts.weeklyModel(data);
  assert.equal(model.rows.find(r => r.id === 'missing-dev').hasEntries, false);
  assert.equal(model.rows.find(r => r.id === 'former').hours, 1);
  assert.equal(model.rows.find(r => r.id === 'pm1').hours, 8);
});

test('经理热力图区分本人和负责团队，一天多个项目按实际归属汇总', () => {
  const data = input(), personal = charts.managerModel(data), team = charts.managerModel({ ...data, scope: 'team' });
  assert.equal(personal.dates.length, 5); assert.equal(personal.rows[0].hours, 8); assert.equal(personal.rows[0].projectCount, 2);
  assert.equal(personal.rows[0].cells.at(-1).projects[0].hours, 3);
  assert.equal(personal.rows[0].cells.at(-1).projects[1].hours, 5);
  assert.equal(personal.rows[1].hasEntries, false);
  assert.equal(team.rows[0].hours, 9); assert.equal(team.rows[0].projectCount, 1); assert.equal(team.rows[0].personCount, 2);
  assert.equal(team.rows[1].hours, 5); assert.equal(team.rows[1].personCount, 1);
  assert.equal(team.hours, 14, '团队合计含PM本人，不再重复加本人合计');
});

test('经理热力图无填报保留空格，超过62天显示最近62天，可按PM筛选', () => {
  const model = charts.managerModel({ ...input(), from: '2026-01-01', managerId: 'pm2' });
  assert.equal(model.dates.length, 62); assert.equal(model.from, '2026-08-17'); assert.equal(model.to, '2026-10-17');
  assert.equal(model.truncated, true); assert.equal(model.rows.length, 1); assert.equal(model.rows[0].id, 'pm2');
  assert.equal(model.rows[0].cells.every(cell => cell.hasEntries === false), true);
  const html = charts.renderManager(model);
  assert.match(html, /wc-level-0/); assert.match(html, /未填报不代表空闲/); assert.match(html, /最近 62 天/);
  assert.doesNotMatch(html, />0<\/button>/);
});

test('经理热力图中途出现的历史经理保留整段日期，团队重复记录仍沿用每日分析去重', () => {
  const data = input();
  data.timesheets.push({ ...data.timesheets[0], id: 'historical', memberId: 'former', hours: 2, date: '2026-10-15', contributionRole: 'PM' });
  data.timesheets.push({ ...data.timesheets[2] });
  const personal = charts.managerModel(data), team = charts.managerModel({ ...data, scope: 'team' });
  assert.equal(personal.rows.find(row => row.id === 'former').cells.length, 5);
  assert.equal(personal.rows.find(row => row.id === 'former').hours, 2);
  assert.equal(team.rows.find(row => row.id === 'pm1').hours, 11);
});

test('日期校验拒绝反向范围与非法日期，范围包含起止日', () => {
  for (const build of [charts.weeklyModel, charts.managerModel]) {
    assert.throws(() => build({ ...input(), from: '2026-02-30' }), /有效日期/);
    assert.throws(() => build({ ...input(), from: '2026-10-18' }), /开始日期/);
  }
  assert.equal(charts.managerModel({ ...input(), from: '2026-10-17' }).dates.length, 1);
  assert.throws(() => charts.managerModel({ ...input(), scope: 'random' }), /本人或负责团队/);
});

test('输出可点击日期、经理、口径关联，提示列出多项目，HTML属性完整转义', () => {
  const data = input();
  data.members[0].name = '<script>甲</script>"';
  data.projects[0].name = '<客户A> & "项目"';
  const model = charts.managerModel(data), html = charts.renderManager(model);
  assert.match(html, /data-heat-date="2026-10-17" data-heat-manager="pm1" data-heat-scope="personal"/);
  assert.match(html, /&lt;script&gt;甲&lt;\/script&gt;&quot;/);
  assert.match(html, /&lt;客户A&gt; &amp; &quot;项目&quot;：3h/);
  assert.doesNotMatch(html, /<script>/); assert.match(html, /项目二：5h/);
  const weekly = charts.renderWeekly(charts.weeklyModel(data));
  assert.match(weekly, /单位人天/); assert.match(weekly, /data-chart-tooltip=/);
  assert.match(weekly, /tabindex="0"/);
});

test('聚合不修改输入，浏览器UMD与Node输出一致', () => {
  const data = input(), before = JSON.stringify(data);
  const expected = charts.managerModel(data);
  charts.weeklyModel(data);
  assert.equal(JSON.stringify(data), before);
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(require.resolve('../public/daily-workload.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(require.resolve('../public/workload-charts.js'), 'utf8'), context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.WorkloadCharts.managerModel(data))), expected);
});

test('无项目或经理时输出明确空态', () => {
  assert.match(charts.renderWeekly(charts.weeklyModel({ from: '2026-10-17', to: '2026-10-17' })), /暂无关联/);
  assert.match(charts.renderManager(charts.managerModel({ from: '2026-10-17', to: '2026-10-17' })), /暂无项目经理/);
});

test('共享提示支持悬停、焦点、触摸点击，离开子元素或Escape及时关闭并恢复描述', () => {
  const listeners = {}, attrs = new Map([['data-chart-tooltip', '里程碑：验收\n2026-10-17'], ['aria-describedby', 'original']]);
  const popup = { style: {}, hidden: true, setAttribute() {}, getBoundingClientRect: () => ({ width: 160, height: 60 }) };
  const target = { getAttribute: key => attrs.get(key) ?? null, setAttribute: (key, value) => attrs.set(key, value), removeAttribute: key => attrs.delete(key),
    getBoundingClientRect: () => ({ left: 300, top: 450, bottom: 470 }), contains: item => item === child, closest: () => target };
  const child = { closest: () => target };
  const doc = { createElement: () => popup, body: { appendChild() {} }, contains: item => item === target,
    defaultView: { innerWidth: 400, innerHeight: 500, addEventListener() {} }, addEventListener: (event, fn) => { listeners[event] = fn; } };
  charts.installTooltips(doc);
  listeners.pointerover({ target: child });
  assert.equal(popup.hidden, false); assert.equal(popup.textContent, '里程碑：验收\n2026-10-17');
  assert.equal(popup.style.left, '232px'); assert.equal(popup.style.top, '381px');
  assert.equal(attrs.get('aria-describedby'), 'original workload-chart-tooltip');
  listeners.pointerout({ target: child, relatedTarget: null });
  assert.equal(popup.hidden, true); assert.equal(attrs.get('aria-describedby'), 'original');
  listeners.focusin({ target }); assert.equal(popup.hidden, false);
  listeners.keydown({ key: 'Escape' }); assert.equal(popup.hidden, true);
  listeners.click({ target }); assert.equal(popup.hidden, false);
  listeners.scroll(); assert.equal(popup.hidden, true);
  assert.equal(attrs.get('aria-describedby'), 'original');
});

test('每日五档边界包含小数，个人和团队采用相同小时分档', () => {
  const values = [2, 2.01, 4, 4.01, 6, 6.01, 8, 8.01];
  const expected = [1, 2, 2, 3, 3, 4, 4, 5];
  const data = input();
  data.from = '2026-10-01'; data.to = '2026-10-08';
  data.timesheets = values.map((hours, index) => ({ ...data.timesheets[0], id: 'boundary-' + index, date: `2026-10-0${index + 1}`, hours }));
  for (const scope of ['personal', 'team']) {
    const model = charts.managerModel({ ...data, managerId: 'pm1', scope });
    const html = charts.renderManager(model);
    const cells = [...html.matchAll(/class="wc-day-cell wc-level-(\d)[^"]*" data-heat-date="([^"]+)"/g)];
    assert.deepEqual(cells.map(match => Number(match[1])), [...expected].reverse());
    assert.deepEqual(cells.map(match => match[2]), [...model.dates].reverse());
    assert.match(html, /&gt;8 小时/);
    assert.match(html, /2\.01 小时/);
    assert.match(html, /8\.01 小时/);
  }
});

test('每日矩阵标出已填小时与未填占位，最新日期在左且选中状态保留可访问描述', () => {
  const model = charts.managerModel(input()), before = JSON.stringify(model);
  const html = charts.renderManager(model, { selectedDate: '2026-10-17', selectedManagerId: 'pm1' });
  const buttons = [...html.matchAll(/<button type="button" class="wc-day-cell ([^"]*)"([^>]*(?:&gt;[^>]*)*)>([\s\S]*?)<\/button>/g)];
  assert.equal(buttons.length, model.rows.length * model.dates.length);
  const cells=model.rows.flatMap(row => [...row.cells].reverse());
  assert.deepEqual(buttons.map(match => match[3]), cells.map(cell =>
    `<span class="wc-day-value" aria-hidden="true">${cell.hasEntries ? cell.hours+' h' : '—'}</span>`));
  assert.equal(buttons.filter(match => match[1].includes('wc-day-selected')).length, 1);
  assert.match(html, /wc-day-selected[^>]*aria-pressed="true"/);
  assert.match(html, /最新日期在左/);
  assert.equal(JSON.stringify(model), before);
  const headers = [...html.matchAll(/class="wc-date-heading[^"]*" aria-label="(\d{4}-\d{2}-\d{2})/g)];
  assert.deepEqual(headers.map(match => match[1]), [...model.dates].reverse());
});

test('经理五档调整不改变周投入原有四档阈值与人天读数', () => {
  const data = input();
  data.timesheets = [2.5, 5, 7.5, 8].map((days, index) => ({ ...data.timesheets[0], id: 'week-' + index, memberId: 'pm-' + index, contributionRole: 'PM', hours: days * 8 }));
  const html = charts.renderWeekly(charts.weeklyModel(data));
  for (const [index, days] of [2.5, 5, 7.5, 8].entries()) assert.match(html, new RegExp(`wc-week-cell wc-level-${index + 1}[^>]*>${days}</span>`));
  assert.doesNotMatch(html, /wc-level-5/);
  assert.match(html, /≤2\.5 人天/);
});
