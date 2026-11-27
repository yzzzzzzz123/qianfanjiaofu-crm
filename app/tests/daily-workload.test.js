'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const DailyWorkload = require('../public/daily-workload.js');
const date = '2026-10-17';
const manager = (id = 'pm-1', name = '经理甲') => ({ id, name, role: '项目经理' });
const project = (overrides = {}) => ({ id: 'p1', name: '项目甲', pmId: 'pm-1', developerIds: ['dev-1'], closed: null, ...overrides });
const entry = (overrides = {}) => ({ id: 't1', date, memberId: 'pm-1', projectId: 'p1', hours: 2, workType: '项目管理', note: '确认任务进展', contributionRole: '项目经理', enteredBy: '代录人', enteredById: 'recorder', ...overrides });
const summarize = (overrides = {}) => DailyWorkload.summarize({ members: [manager()], projects: [project()], timesheets: [entry()], date, ...overrides });
const personalTotals = ({ team, ...totals }) => totals;

test('按选定日精确聚合经理本人记录，输出项目、工作内容、类型和合计', () => {
  const result = summarize({ timesheets: [entry(), entry({ id: 't2', hours: 1.5, workType: '客户沟通', note: '沟通交付范围' })] });
  assert.equal(result.date, date);
  assert.deepEqual(personalTotals(result.totals), { hours: 3.5, days: 0.4375, reportedCount: 1, managerCount: 1, projectCount: 1, entryCount: 2 });
  assert.deepEqual(result.managers.map(({ id, name }) => ({ id, name })), [{ id: 'pm-1', name: '经理甲' }]);
  const row = result.rows[0];
  assert.equal(row.member.role, '项目经理'); assert.equal(row.hasEntries, true);
  assert.equal(row.projectCount, 1); assert.equal(row.entryCount, 2);
  assert.deepEqual(row.types, [{ name: '项目管理', hours: 2 }, { name: '客户沟通', hours: 1.5 }]);
  assert.equal(row.projects[0].hours, 3.5); assert.equal(row.projects[0].days, 0.4375);
  assert.deepEqual(row.projects[0].entries.map(item => item.note), ['确认任务进展', '沟通交付范围']);
});

test('同经理同日多项目按实际关联分配：A 两条合计 3h、B 5h，团队开发留在各自项目且切日不串', () => {
  const data = {
    projects: [project({ id: 'A', name: 'A 项目' }), project({ id: 'B', name: 'B 项目' })],
    timesheets: [
      entry({ id: 'a-1', projectId: 'A', hours: 1, note: 'A 项目需求确认' }),
      entry({ id: 'a-2', projectId: 'A', hours: 2, note: 'A 项目交付沟通' }),
      entry({ id: 'b-1', projectId: 'B', hours: 5, note: 'B 项目实施推进' }),
      entry({ id: 'a-dev', projectId: 'A', memberId: 'dev-1', hours: 4, contributionRole: '开发', workType: '开发', enteredById: 'pm-1' }),
      entry({ id: 'b-dev', projectId: 'B', memberId: 'dev-1', hours: 2, contributionRole: '开发', workType: '开发', enteredById: 'pm-1' }),
      entry({ id: 'next-b', date: '2026-10-18', projectId: 'B', hours: 2, note: '次日 B 项目工作' }),
      entry({ id: 'next-a-dev', date: '2026-10-18', projectId: 'A', memberId: 'dev-1', hours: 1.5, contributionRole: '开发', workType: '开发' })
    ]
  };
  const current = summarize(data), row = current.rows[0];
  assert.equal(row.hours, 8); assert.equal(row.days, 1);
  assert.equal(row.projectCount, 2); assert.equal(row.entryCount, 3);
  assert.deepEqual(row.projects.map(p => [p.id, p.name, p.hours, p.days]), [['A', 'A 项目', 3, 0.375], ['B', 'B 项目', 5, 0.625]]);
  assert.deepEqual(row.projects[0].entries.map(record => [record.id, record.note]), [['a-1', 'A 项目需求确认'], ['a-2', 'A 项目交付沟通']]);
  assert.deepEqual(row.projects[1].entries.map(record => record.id), ['b-1']);
  assert.deepEqual(row.team.projects.map(p => [p.id, p.hours, p.days]), [['A', 7, 0.875], ['B', 7, 0.875]]);
  assert.deepEqual(row.team.projects[0].entries.map(record => record.id), ['a-1', 'a-2', 'a-dev']);
  assert.deepEqual(row.team.projects[1].entries.map(record => record.id), ['b-1', 'b-dev']);
  assert.equal(row.team.hours, 14); assert.equal(row.team.days, 1.75); assert.equal(row.team.personCount, 2);
  assert.equal(current.totals.hours, 8); assert.equal(current.totals.team.hours, 14);

  const next = summarize({ ...data, date: '2026-10-18' }), nextRow = next.rows[0];
  assert.equal(nextRow.hours, 2); assert.equal(nextRow.days, 0.25); assert.equal(nextRow.entryCount, 1);
  assert.deepEqual(nextRow.projects.map(p => [p.id, p.hours]), [['B', 2]]);
  assert.deepEqual(nextRow.team.projects.map(p => [p.id, p.hours]), [['B', 2], ['A', 1.5]]);
  assert.equal(next.totals.team.hours, 3.5); assert.equal(next.totals.team.days, 0.4375);
  assert.deepEqual(nextRow.team.entries.map(record => record.id), ['next-b', 'next-a-dev']);
  assert.deepEqual(summarize(data), current, '切换日期后返回当天，项目分配不被上次结果污染');
});

test('日期须精确匹配，不混入前后一天、时间戳或缺失日期', () => {
  const result = summarize({ timesheets: [entry(), ...['2026-10-16', '2026-10-18', '2026-10-17T00:00:00Z', '2026-10-17 ', null].map((value, index) => entry({ id: 'other-' + index, date: value, hours: 8 }))] });
  assert.equal(result.totals.hours, 2); assert.equal(result.totals.entryCount, 1);
  for (const invalid of [undefined, '', '2026-2-1', '2026-02-30', '2026-10-17T00:00:00Z']) assert.throws(() => summarize({ date: invalid }), /有效日期/);
  assert.equal(summarize({ date: '2024-02-29', timesheets: [] }).date, '2024-02-29');
});

test('代录开发不算经理本人，当前经理以开发角色投入仍计本人且保留原字段', () => {
  const ownDev = entry({ id: 'own-dev', hours: 1.25, contributionRole: '开发', workType: '开发', enteredById: 'other-pm' });
  const delegatedDev = entry({ id: 'dev', memberId: 'dev-1', hours: 8, contributionRole: '开发', enteredById: 'pm-1', enteredBy: '经理甲' });
  const result = summarize({ members: [manager(), { id: 'dev-1', name: '开发甲', role: '交付工程师' }], timesheets: [ownDev, delegatedDev] });
  assert.equal(result.totals.hours, 1.25); assert.equal(result.totals.entryCount, 1);
  assert.deepEqual(result.rows[0].entries[0], ownDev);
  assert.deepEqual(result.rows[0].types, [{ name: '开发', hours: 1.25 }]);
  assert.equal(result.managers.length, 1);
});

test('角色快照优先：销售和其他角色不被当前 PM 或开发关联重新计入', () => {
  const result = summarize({ timesheets: [
    entry({ contributionRole: '销售', hours: 8 }), entry({ id: 'other', contributionRole: '其他', hours: 4 }),
    entry({ id: 'old-pm', contributionRole: '', hours: 1 }),
    entry({ id: 'old-dev', contributionRole: null, memberId: 'pm-2', hours: 2 }),
    entry({ id: 'old-sale', contributionRole: null, memberId: 'sale', hours: 8 })
  ], members: [manager(), manager('pm-2', '经理乙'), { id: 'sale', name: '销售', role: '销售' }],
    projects: [project({ developerIds: ['pm-2'], salesIds: ['sale'] })] });
  assert.deepEqual(result.rows.map(row => [row.id, row.hours]), [['pm-1', 1], ['pm-2', 2]]);
  assert.equal(result.totals.hours, 3); assert.equal(result.totals.entryCount, 2);
});

test('项目转交和目录角色变化后，历史 PM 快照仍归实际人员而不归现任经理', () => {
  const result = summarize({ members: [{ id: 'former', name: '历史经理', role: '销售' }, manager('current', '现任经理')],
    projects: [project({ pmId: 'current', developerIds: [] })],
    timesheets: [entry({ memberId: 'former', contributionRole: 'PM', enteredById: 'current' }), entry({ id: 'unregistered', memberId: 'old-missing', hours: 0.5, contributionRole: '项目经理' })] });
  assert.deepEqual(result.managers.map(value => value.id), ['current', 'former', 'old-missing']);
  assert.equal(result.rows.find(row => row.id === 'current').hasEntries, false);
  assert.equal(result.rows.find(row => row.id === 'former').hours, 2);
  assert.equal(result.rows.find(row => row.id === 'old-missing').name, 'old-missing');
  assert.equal(result.totals.hours, 2.5);
  const noSnapshot = summarize({ members: [manager('current')], projects: [project({ pmId: 'current' })], timesheets: [entry({ memberId: 'former', contributionRole: '' })] });
  assert.equal(noSnapshot.totals.entryCount, 0, '无快照旧数据只按当前项目关联兜底，不猜测历史');
});

test('关闭及缺失项目全部排除，正常已结项仍可记录，历史名单仅用当天有效记录扩充', () => {
  const result = summarize({ projects: [project({ status: '已结项' }), project({ id: 'closed', pmId: 'closed-manager', closed: { type: '其他' } })], timesheets: [
    entry(), entry({ id: 'closed-record', projectId: 'closed', memberId: 'closed-manager', contributionRole: 'PM' }),
    entry({ id: 'missing-record', projectId: 'missing', memberId: 'missing-manager', contributionRole: 'PM' }),
    entry({ id: 'other-date', memberId: 'other-day-manager', date: '2026-10-16', contributionRole: 'PM' }),
    entry({ id: 'invalid-hours', memberId: 'invalid-manager', hours: 0, contributionRole: 'PM' })
  ] });
  assert.deepEqual(result.managers.map(value => value.id), ['pm-1']);
  assert.equal(result.totals.hours, 2); assert.equal(result.totals.projectCount, 1);
});

test('同名项目仍按 ID 分开，跨经理参与同项目的总项目数去重', () => {
  const result = summarize({ members: [manager(), manager('pm-2', '经理乙')], projects: [project({ name: '同名项目' }), project({ id: 'p2', name: '同名项目' })],
    timesheets: [entry(), entry({ id: 'second', projectId: 'p2', hours: 3 }), entry({ id: 'shared', memberId: 'pm-2', hours: 1, contributionRole: '开发' })] });
  assert.equal(result.rows[0].projects.length, 2);
  assert.deepEqual(result.rows[0].projects.map(value => [value.id, value.name, value.hours]), [['p1', '同名项目', 2], ['p2', '同名项目', 3]]);
  assert.equal(result.totals.projectCount, 2); assert.equal(result.totals.entryCount, 3);
  assert.equal(result.rows[1].projectCount, 1);
});

test('无记录的名册经理和项目关联经理保留，hasEntries 明确未填报', () => {
  const result = summarize({ members: [manager(), { id: 'english-pm', name: '经理乙', role: 'PM' }, { id: 'owner', name: '负责人', role: '部门负责人' }], projects: [project({ pmId: 'linked-pm' })], timesheets: [] });
  assert.deepEqual(result.managers.map(value => value.id), ['pm-1', 'english-pm', 'linked-pm']);
  for (const row of result.rows) {
    assert.equal(row.hasEntries, false); assert.equal(row.hours, 0); assert.equal(row.days, 0);
    assert.equal(row.projectCount, 0); assert.equal(row.entryCount, 0); assert.deepEqual(row.entries, []);
  }
  assert.deepEqual(personalTotals(result.totals), { hours: 0, days: 0, reportedCount: 0, managerCount: 3, projectCount: 0, entryCount: 0 });
});

test('筛选只影响 rows 与 totals，managers 按完整权限内名单保留供按钮切换', () => {
  const input = { members: [manager(), manager('pm-2', '经理乙')], timesheets: [entry(), entry({ id: 'second', memberId: 'pm-2', hours: 6, contributionRole: 'PM' })] };
  const all = summarize(input), filtered = summarize({ ...input, managerId: 'pm-2' });
  assert.deepEqual(filtered.managers, all.managers);
  assert.equal(filtered.rows.length, 1); assert.equal(filtered.rows[0].id, 'pm-2');
  assert.deepEqual(personalTotals(filtered.totals), { hours: 6, days: 0.75, reportedCount: 1, managerCount: 1, projectCount: 1, entryCount: 1 });
  const missing = summarize({ ...input, managerId: 'not-authorized' });
  assert.equal(missing.rows.length, 0); assert.equal(missing.totals.managerCount, 0); assert.equal(missing.totals.hours, 0);
});

test('工时总数换算人天并最多四位小数，未知或非法工时不产生填报记录', () => {
  const result = summarize({ timesheets: [entry({ hours: 0.1 }), entry({ id: 'fraction', hours: 0.2 }),
    ...[null, undefined, '', '8', NaN, Infinity, -1, 0, true].map((hours, index) => entry({ id: 'bad-' + index, hours }))] });
  assert.equal(result.totals.hours, 0.3); assert.equal(result.totals.days, 0.0375); assert.equal(result.totals.entryCount, 2);
  assert.equal(result.rows[0].hours, 0.3); assert.equal(result.rows[0].projects[0].days, 0.0375);
  assert.equal(summarize({ timesheets: [entry({ hours: 0.001 })] }).totals.days, 0.0001);
  const raw = summarize({ timesheets: [entry({ hours: 0.123456 })] });
  assert.equal(raw.totals.hours, 0.1235); assert.equal(raw.totals.days, 0.0154);
  assert.equal(raw.rows[0].entries[0].hours, 0.123456, '原始记录字段不改写');
});

test('聚合不修改调用方数据，UMD 浏览器入口可离线直接使用', () => {
  const input = { members: [manager()], projects: [project()], timesheets: [entry()], date };
  const before = JSON.stringify(input);
  Object.freeze(input.members[0]); Object.freeze(input.projects[0]); Object.freeze(input.timesheets[0]);
  Object.freeze(input.members); Object.freeze(input.projects); Object.freeze(input.timesheets); Object.freeze(input);
  const result = DailyWorkload.summarize(input);
  assert.equal(JSON.stringify(input), before); assert.notEqual(result.rows[0].member, input.members[0]);
  assert.notEqual(result.rows[0].entries[0], input.timesheets[0]);
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/daily-workload.js'), 'utf8'), context);
  assert.equal(typeof context.DailyWorkload.summarize, 'function');
  assert.deepEqual(JSON.parse(JSON.stringify(context.DailyWorkload.summarize(input))), result);
  assert.deepEqual(DailyWorkload.summarize({ date }).rows, []);
});

test('经理代录开发计入负责项目团队，本人与团队口径分别保留', () => {
  const own = entry({ hours: 2 }), dev = entry({ id: 'dev-hours', memberId: 'dev-1', hours: 6, contributionRole: '开发', workType: '开发', enteredById: 'pm-1' });
  const result = summarize({ timesheets: [own, dev] }), row = result.rows[0];
  assert.equal(row.hours, 2); assert.equal(row.days, 0.25); assert.equal(row.entryCount, 1);
  assert.equal(row.team.hours, 8); assert.equal(row.team.days, 1); assert.equal(row.team.hasEntries, true);
  assert.equal(row.team.personCount, 2); assert.equal(row.team.entryCount, 2); assert.equal(row.team.projectCount, 1);
  assert.deepEqual(row.team.entries, [own, dev]);
  assert.deepEqual(row.team.types, [{ name: '项目管理', hours: 2 }, { name: '开发', hours: 6 }]);
  assert.equal(row.team.projects[0].hours, 8); assert.equal(row.team.projects[0].days, 1);
  assert.deepEqual(result.totals.team, row.team, '团队含本人投入，不能把两者相加');
});

test('经理支援别家项目仍是本人投入，但归对方负责项目的团队', () => {
  const result = summarize({ members: [manager(), manager('pm-2', '经理乙')],
    projects: [project(), project({ id: 'p2', name: '经理乙的项目', pmId: 'pm-2', developerIds: ['pm-1'] })],
    timesheets: [entry({ id: 'support', projectId: 'p2', contributionRole: '开发', hours: 3 }), entry({ id: 'own-team-dev', memberId: 'dev-1', contributionRole: '开发', hours: 5 })] });
  const first = result.rows.find(row => row.id === 'pm-1'), second = result.rows.find(row => row.id === 'pm-2');
  assert.equal(first.hours, 3); assert.equal(first.projects[0].id, 'p2');
  assert.equal(first.team.hours, 5); assert.equal(first.team.projects[0].id, 'p1');
  assert.equal(second.hasEntries, false); assert.equal(second.team.hours, 3);
  assert.equal(second.team.entries[0].memberId, 'pm-1');
  assert.equal(result.totals.hours, 3); assert.equal(result.totals.team.hours, 8);
});

test('项目转交后团队投入归当前负责人，历史经理本人投入继续按实际人员归属', () => {
  const data = { members: [manager('current', '现任经理'), manager('former', '历史经理')], projects: [project({ pmId: 'current' })],
    timesheets: [entry({ memberId: 'former', contributionRole: 'PM', hours: 2 }), entry({ id: 'dev', memberId: 'dev-1', contributionRole: '开发', hours: 4, enteredById: 'former' })] };
  const result = summarize(data), current = result.rows.find(row => row.id === 'current'), former = result.rows.find(row => row.id === 'former');
  assert.equal(current.hasEntries, false); assert.equal(current.team.hours, 6); assert.equal(current.team.personCount, 2);
  assert.equal(former.hours, 2); assert.equal(former.team.hasEntries, false); assert.equal(former.team.hours, 0);
  const currentOnly = summarize({ ...data, managerId: 'current' }), formerOnly = summarize({ ...data, managerId: 'former' });
  assert.equal(currentOnly.totals.hours, 0); assert.equal(currentOnly.totals.team.hours, 6);
  assert.equal(formerOnly.totals.hours, 2); assert.equal(formerOnly.totals.team.entryCount, 0);
  assert.deepEqual(currentOnly.managers, formerOnly.managers);
});

test('本人未填报但团队已有记录时，两个 hasEntries 独立表达', () => {
  const result = summarize({ timesheets: [entry({ memberId: 'dev-1', contributionRole: '开发', hours: 8, enteredById: 'pm-1' })] });
  assert.equal(result.rows[0].hasEntries, false); assert.equal(result.rows[0].hours, 0);
  assert.equal(result.rows[0].team.hasEntries, true); assert.equal(result.rows[0].team.hours, 8);
  assert.equal(result.totals.reportedCount, 0); assert.equal(result.totals.team.personCount, 1);
  assert.deepEqual(result.managers.map(member => member.id), ['pm-1'], '团队开发人员不自动进入经理名单');
});

test('团队总人数跨项目去重，同名项目分开，重复记录不会重复累计团队', () => {
  const first = entry({ id: 'dev-p1', memberId: 'dev-1', contributionRole: '开发', hours: 3 });
  const second = entry({ id: 'dev-p2', projectId: 'p2', memberId: 'dev-1', contributionRole: '开发', hours: 5 });
  const result = summarize({ members: [manager(), manager('pm-2', '经理乙')],
    projects: [project({ name: '同名项目' }), project({ id: 'p2', name: '同名项目', pmId: 'pm-2' })], timesheets: [first, second, { ...first }] });
  assert.equal(result.rows[0].team.personCount, 1); assert.equal(result.rows[1].team.personCount, 1);
  assert.equal(result.totals.team.personCount, 1); assert.equal(result.totals.team.entryCount, 2);
  assert.equal(result.totals.team.hours, 8); assert.equal(result.totals.team.projectCount, 2);
  assert.deepEqual(result.totals.team.projects.map(value => [value.id, value.name, value.hours]), [['p1', '同名项目', 3], ['p2', '同名项目', 5]]);
  const none = summarize({ managerId: 'outside', timesheets: [first] }).totals.team;
  assert.equal(none.hasEntries, false); assert.equal(none.entryCount, 0); assert.equal(none.personCount, 0);
});

test('团队沿用日期及快照规则，关闭、缺失项目和销售投入均排除', () => {
  const result = summarize({ projects: [project(), project({ id: 'closed', closed: { type: '其他' } })], timesheets: [
    entry({ id: 'sale', contributionRole: '销售', hours: 8 }),
    entry({ id: 'closed-record', projectId: 'closed', hours: 16 }),
    entry({ id: 'missing', projectId: 'missing', hours: 8 }),
    entry({ id: 'yesterday', date: '2026-10-16', hours: 8 }),
    entry({ id: 'former-dev', memberId: 'removed-dev', contributionRole: '开发', hours: 1.2345 }),
    entry({ id: 'legacy-dev', memberId: 'dev-1', contributionRole: '', hours: 0.5 })
  ] });
  const team = result.rows[0].team;
  assert.equal(team.hours, 1.7345); assert.equal(team.days, 0.2168);
  assert.equal(team.entryCount, 2); assert.equal(team.personCount, 2); assert.equal(team.projectCount, 1);
  assert.deepEqual(team.entries.map(value => value.id), ['former-dev', 'legacy-dev']);
  assert.equal(result.rows[0].hasEntries, false);
});
