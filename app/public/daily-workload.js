/* Pure aggregation of managers' own time and their current projects' team time. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof define === 'function' && define.amd) define([], factory);
  else root.DailyWorkload = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const isManagerRole = role => role === '项目经理' || role === 'PM';
  const isDeliveryRole = role => isManagerRole(role) || role === '开发';
  const validId = id => typeof id === 'string' && id.length > 0;
  const round4 = value => Math.round(value * 10000) / 10000;
  const measure = hours => ({ hours: round4(hours), days: round4(hours / 8) });
  function validDate(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const parsed = new Date(date + 'T00:00:00Z');
    return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date;
  }
  function summarize({ members = [], projects = [], timesheets = [], date, managerId = 'all' } = {}) {
    if (!validDate(date)) throw new TypeError('请选择有效日期（YYYY-MM-DD）。');
    if (![members, projects, timesheets].every(Array.isArray)) throw new TypeError('成员、项目与工时须为数组。');
    const memberMap = new Map(members.filter(member => member && validId(member.id)).map(member => [member.id, member]));
    const projectMap = new Map(projects.filter(project => project && validId(project.id) && !project.closed).map(project => [project.id, project]));
    const managerMap = new Map();
    function addManager(id) {
      if (!validId(id) || managerMap.has(id)) return;
      const member = memberMap.get(id), name = member?.name || id;
      managerMap.set(id, { id, name, member: member ? { ...member } : { id, name, role: '项目经理', _virtual: true } });
    }
    for (const member of members) if (member && isManagerRole(member.role)) addManager(member.id);
    for (const project of projectMap.values()) addManager(project.pmId);

    const eligible = timesheets.filter(entry => {
      if (!entry || entry.date !== date || !validId(entry.memberId) || !Number.isFinite(entry.hours) || entry.hours <= 0) return false;
      const project = projectMap.get(entry.projectId);
      if (!project) return false;
      // A recorded contribution role survives later staff or project changes.
      if (entry.contributionRole) return isDeliveryRole(entry.contributionRole);
      return entry.memberId === project.pmId || (project.developerIds || []).includes(entry.memberId);
    });
    for (const entry of eligible) if (isManagerRole(entry.contributionRole)) addManager(entry.memberId);
    function aggregate(records) {
      const entries = records.map(entry => ({ ...entry }));
      const byProject = new Map(), byType = new Map();
      let rawHours = 0;
      for (const entry of entries) {
        rawHours += entry.hours;
        if (!byProject.has(entry.projectId)) {
          const project = projectMap.get(entry.projectId);
          byProject.set(entry.projectId, { id: project.id, name: project.name || project.id, hours: 0, entries: [] });
        }
        const project = byProject.get(entry.projectId);
        project.hours += entry.hours; project.entries.push(entry);
        const type = typeof entry.workType === 'string' && entry.workType.trim() ? entry.workType.trim() : '未分类';
        byType.set(type, (byType.get(type) || 0) + entry.hours);
      }
      return { ...measure(rawHours), hasEntries: entries.length > 0,
        projectCount: byProject.size, entryCount: entries.length,
        projects: [...byProject.values()].map(project => ({ ...project, ...measure(project.hours) })),
        types: [...byType].map(([name, hours]) => ({ name, hours: round4(hours) })), entries };
    }
    function teamFor(managerIds) {
      const seen = new Set();
      const entries = eligible.filter(entry => {
        if (!managerIds.has(projectMap.get(entry.projectId).pmId)) return false;
        const key = validId(entry._recordId) ? entry._recordId : validId(entry.id) ? entry.id : entry;
        if (seen.has(key)) return false;
        seen.add(key); return true;
      });
      return { ...aggregate(entries), personCount: new Set(entries.map(entry => entry.memberId)).size };
    }
    const managers = [...managerMap.values()];
    const rows = managers.filter(manager => managerId === 'all' || manager.id === managerId).map(manager => {
      return { ...manager, ...aggregate(eligible.filter(entry => entry.memberId === manager.id)), team: teamFor(new Set([manager.id])) };
    });
    const selectedEntries = rows.flatMap(row => row.entries);
    const totals = { ...measure(selectedEntries.reduce((sum, entry) => sum + entry.hours, 0)),
      reportedCount: rows.filter(row => row.hasEntries).length, managerCount: rows.length,
      projectCount: new Set(selectedEntries.map(entry => entry.projectId)).size, entryCount: selectedEntries.length,
      team: teamFor(new Set(rows.map(row => row.id))) };
    return { managers, rows, totals, date };
  }
  return Object.freeze({ summarize, version: '1.1.0' });
});
