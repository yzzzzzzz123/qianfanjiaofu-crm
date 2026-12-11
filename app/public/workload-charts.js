/* Readable workload matrices; aggregation keeps the daily-analysis accounting rules. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./daily-workload.js'));
  else root.WorkloadCharts = factory(root.DailyWorkload);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (DailyWorkload) {
  'use strict';
  const DAY = 86400000;
  const round = number => Math.round(number * 10000) / 10000;
  const number = value => Number(value.toFixed(4)).toString();
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const dateString = stamp => new Date(stamp).toISOString().slice(0, 10);
  function parseDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new TypeError('请选择有效日期（YYYY-MM-DD）。');
    const stamp = Date.parse(value + 'T00:00:00Z');
    if (!Number.isFinite(stamp) || dateString(stamp) !== value) throw new TypeError('请选择有效日期（YYYY-MM-DD）。');
    return stamp;
  }
  function range(from, to) {
    const start = parseDate(from), end = parseDate(to);
    if (start > end) throw new RangeError('开始日期不能晚于结束日期。');
    return [start, end];
  }
  function monday(stamp) { return stamp - ((new Date(stamp).getUTCDay() + 6) % 7) * DAY; }
  function dayList(start, end) {
    const days = [];
    for (let stamp = start; stamp <= end; stamp += DAY) days.push(dateString(stamp));
    return days;
  }
  const isDelivery = role => ['项目经理', 'PM', '开发'].includes(role);
  const idValid = id => typeof id === 'string' && !!id;
  function eligibleEntries(projects, timesheets, from, to) {
    const projectMap = new Map(projects.filter(p => p && idValid(p.id) && !p.closed).map(p => [p.id, p]));
    return timesheets.filter(entry => {
      const project = entry && projectMap.get(entry.projectId);
      if (!project || !idValid(entry.memberId) || !Number.isFinite(entry.hours) || entry.hours <= 0 || typeof entry.date !== 'string' || entry.date < from || entry.date > to) return false;
      try { parseDate(entry.date); } catch (_) { return false; }
      return entry.contributionRole ? isDelivery(entry.contributionRole) : entry.memberId === project.pmId || (project.developerIds || []).includes(entry.memberId);
    });
  }
  function weeklyModel({ members = [], projects = [], timesheets = [], from, to } = {}) {
    const [requestedStart, requestedEnd] = range(from, to);
    const lastWeek = monday(requestedEnd), requestedFirst = monday(requestedStart);
    const firstWeek = Math.max(requestedFirst, lastWeek - 25 * 7 * DAY), end = lastWeek + 6 * DAY;
    const weeks = [];
    for (let stamp = firstWeek; stamp <= lastWeek; stamp += 7 * DAY) weeks.push({ from: dateString(stamp), to: dateString(stamp + 6 * DAY) });
    const entries = eligibleEntries(projects, timesheets, dateString(firstWeek), dateString(end));
    const assignedIds = new Set(projects.filter(p => p && !p.closed).flatMap(p => [p.pmId, ...(p.developerIds || [])]).filter(idValid));
    const entryIds = new Set(entries.map(entry => entry.memberId));
    const memberMap = new Map(members.filter(m => m && idValid(m.id)).map(m => [m.id, m]));
    const ids = [...new Set([...members.filter(m => m && (assignedIds.has(m.id) || entryIds.has(m.id))).map(m => m.id), ...assignedIds, ...entryIds])];
    const rows = ids.map(id => {
      const member = memberMap.get(id), records = entries.filter(entry => entry.memberId === id);
      // A sales role may have changed since a recorded delivery contribution; the snapshot wins.
      if (member?.role === '销售' && !records.length) return null;
      const cells = weeks.map(week => {
        const group = records.filter(entry => entry.date >= week.from && entry.date <= week.to);
        const hours = round(group.reduce((sum, entry) => sum + entry.hours, 0));
        return { ...week, hours, days: round(hours / 8), hasEntries: group.length > 0, entryCount: group.length, projectCount: new Set(group.map(entry => entry.projectId)).size };
      });
      const hours = round(cells.reduce((sum, cell) => sum + cell.hours, 0));
      return { id, name: member?.name || id, role: member?.role || '交付成员', hours, days: round(hours / 8), hasEntries: records.length > 0, cells };
    }).filter(Boolean);
    return { from: dateString(firstWeek), to: dateString(end), requestedFrom: from, requestedTo: to, truncated: firstWeek > requestedFirst, weeks, rows };
  }
  function managerModel({ members = [], projects = [], timesheets = [], from, to, managerId = 'all', scope = 'personal' } = {}) {
    const [requestedStart, end] = range(from, to), start = Math.max(requestedStart, end - 61 * DAY);
    if (!['personal', 'team'].includes(scope)) throw new TypeError('请选择本人或负责团队的投入。');
    const dates = dayList(start, end), rowMap = new Map(), daily = [];
    for (const date of dates) {
      const model = DailyWorkload.summarize({ members, projects, timesheets, date, managerId });
      daily.push(model);
      for (const row of model.rows) if (!rowMap.has(row.id)) rowMap.set(row.id, { id: row.id, name: row.name });
    }
    const rows = [...rowMap.values()].map(manager => {
      const projectIds = new Set(), personIds = new Set();
      const cells = daily.map(model => {
        const row = model.rows.find(item => item.id === manager.id), value = scope === 'team' ? row?.team : row;
        for (const project of value?.projects || []) projectIds.add(project.id);
        for (const entry of value?.entries || []) personIds.add(entry.memberId);
        return { date: model.date, hours: value?.hours || 0, days: value?.days || 0, hasEntries: value?.hasEntries || false, projectCount: value?.projectCount || 0,
          entryCount: value?.entryCount || 0, personCount: value?.personCount ?? (value?.hasEntries ? 1 : 0), projects: (value?.projects || []).map(project => ({ id: project.id, name: project.name, hours: project.hours })) };
      });
      const hours = round(cells.reduce((sum, cell) => sum + cell.hours, 0));
      return { ...manager, hours, days: round(hours / 8), hasEntries: cells.some(cell => cell.hasEntries), reportedDays: cells.filter(cell => cell.hasEntries).length,
        projectCount: projectIds.size, personCount: personIds.size, cells };
    });
    return { from: dates[0], to: dates.at(-1), requestedFrom: from, requestedTo: to, truncated: start > requestedStart, dates, scope, managerId, rows,
      hours: round(rows.reduce((sum, row) => sum + row.hours, 0)) };
  }
  function colorLevel(cell, stops, value = 'hours') {
    if (!cell.hasEntries) return 0;
    const index = stops.findIndex(stop => cell[value] <= stop);
    return index < 0 ? stops.length + 1 : index + 1;
  }
  function legend(labels, extraClass = '') {
    return `<div class="wc-legend${extraClass ? ' ' + esc(extraClass) : ''}" aria-label="颜色图例"><span><i class="wc-level-0"></i>未填报</span>${labels.map((label, index) => `<span><i class="wc-level-${index + 1}"></i>${esc(label)}</span>`).join('')}</div>`;
  }
  function shortDate(value) { const [, month, day] = value.split('-'); return `${+month}/${+day}`; }
  function renderWeekly(model, { requestedRange = false } = {}) {
    if (!model.rows.length) return '<div class="wc-empty">所选项目暂无关联的项目经理或开发人员。</div>';
    const headers = model.weeks.map(week => `<th scope="col"><span>${shortDate(week.from)}</span><small>至 ${shortDate(week.to)}</small></th>`).join('');
    const rows = model.rows.map(row => `<tr><th class="wc-name" scope="row"><span>${esc(row.name)}</span><small>${esc(row.role)}</small></th>${row.cells.map(cell => {
      const tip = `${row.name}\n${cell.from} 至 ${cell.to}\n${cell.hasEntries ? `${number(cell.hours)} 小时 / ${number(cell.days)} 人天\n${cell.projectCount} 个项目 · ${cell.entryCount} 条记录` : '未填报，不代表空闲'}`;
      return `<td><span class="wc-week-cell wc-level-${colorLevel(cell, [2.5, 5, 7.5], 'days')}" tabindex="0" data-chart-tooltip="${esc(tip)}" aria-label="${esc(tip)}">${cell.hasEntries ? number(cell.days) : '—'}</span></td>`;
    }).join('')}<td class="wc-total"><strong>${row.hasEntries ? number(row.days) : '—'}</strong><small>人天</small></td></tr>`).join('');
    const start = requestedRange && !model.truncated ? model.requestedFrom : model.from;
    const end = requestedRange ? model.requestedTo : model.to;
    return `<div class="wc-table-scroll" tabindex="0" role="region" aria-label="人员每周投入，可横向滚动"><table class="wc-table wc-week-table"><caption class="sr-only">人员每周投入，单位人天</caption><thead><tr><th class="wc-name" scope="col">交付成员</th>${headers}<th class="wc-total" scope="col">区间合计</th></tr></thead><tbody>${rows}</tbody></table></div>${legend(['≤2.5 人天', '2.5–5 人天', '5–7.5 人天', '>7.5 人天'])}<p class="wc-note">${esc(start)} 至 ${esc(end)}，${requestedRange ? '按自然周分组' : '按完整自然周汇总'}${model.truncated ? '，仅显示最近 26 周' : ''}。1 人天 = 8 小时；未填报不代表空闲，销售投入不计入。</p>`;
  }
  function renderManager(model, { selectedDate, selectedManagerId } = {}) {
    if (!model.rows.length) return '<div class="wc-empty">当前范围内暂无项目经理。</div>';
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
    const team = model.scope === 'team', weekdays = ['日', '一', '二', '三', '四', '五', '六'];
    // Keep the aggregation model chronological; the matrix presents recent days first.
    const dates = [...model.dates].reverse();
    const headers = dates.map(date => {
      const day = new Date(date + 'T00:00:00Z').getUTCDay();
      const picked = date === selectedDate;
      return `<th scope="col" class="wc-date-heading${date === today ? ' wc-today' : ''}${picked ? ' wc-date-picked' : ''}" aria-label="${esc(date)} 星期${weekdays[day]}"><span class="wc-date-axis"><span class="wc-date-label">${shortDate(date)}</span></span></th>`;
    }).join('');
    const rows = model.rows.map(row => `<tr><th class="wc-name" scope="row"><span title="${esc(row.name)}">${esc(row.name)}</span></th>${[...row.cells].reverse().map(cell => {
      const projects = cell.projects.slice(0, 6).map(project => `${project.name}：${number(project.hours)}h`).join('\n');
      const tip = `${row.name} · ${team ? '负责项目团队' : '本人'}\n${cell.date}\n${cell.hasEntries ? `${number(cell.hours)} 小时 / ${number(cell.days)} 人天\n${cell.projectCount} 个项目${team ? ` · ${cell.personCount} 人` : ''}\n${projects}${cell.projects.length > 6 ? '\n其余项目请点击查看' : ''}` : '未填报，不代表空闲'}\n点击查看当天项目与工作内容`;
      const selected = cell.date === selectedDate && row.id === selectedManagerId;
      return `<td><button type="button" class="wc-day-cell wc-level-${colorLevel(cell, [2, 4, 6, 8])}${selected ? ' wc-day-selected' : ''}" data-heat-date="${esc(cell.date)}" data-heat-manager="${esc(row.id)}" data-heat-scope="${esc(model.scope)}" data-chart-tooltip="${esc(tip)}" aria-label="${esc(tip)}" aria-pressed="${selected}"><span class="wc-day-value" aria-hidden="true">${cell.hasEntries ? number(cell.hours)+' h' : '—'}</span></button></td>`;
    }).join('')}<td class="wc-total"><strong>${row.hasEntries ? number(row.hours)+'<span>h</span>' : '—'}</strong></td></tr>`).join('');
    return `${legend(['≤2 小时', '>2～4 小时', '>4～6 小时', '>6～8 小时', '>8 小时'], 'wc-manager-legend')}<div class="wc-table-scroll wc-manager-scroll" tabindex="0" role="region" aria-label="项目经理每日工作量，最新日期在左，可横向滚动"><table class="wc-table wc-day-table" style="--wc-day-count:${dates.length}"><caption class="sr-only">${team ? '项目经理负责团队' : '项目经理本人'}每日工时，单位小时，最新日期在左，点击日期方格查看项目明细</caption><thead><tr><th class="wc-name" scope="col">项目经理</th>${headers}<th class="wc-total" scope="col">区间合计</th></tr></thead><tbody>${rows}</tbody></table></div><p class="wc-note">每行一位项目经理，每格一天，最新日期在左。${team ? '按负责项目汇总经理与开发投入' : '按经理本人实际投入汇总'}，一天多个项目合并计算。悬停查看工时和项目，点击查看当天明细；未填报不代表空闲。${model.truncated ? ' 当前仅显示最近 62 天。' : ''}</p>`;
  }

  let tooltipDocument = null, tooltip = null, tooltipTarget = null, previousDescription = null;
  function hideTooltip() {
    if (tooltipTarget) {
      if (previousDescription === null) tooltipTarget.removeAttribute('aria-describedby');
      else tooltipTarget.setAttribute('aria-describedby', previousDescription);
    }
    tooltipTarget = null; previousDescription = null;
    if (tooltip) tooltip.hidden = true;
  }
  function installTooltips(doc) {
    if (!doc || tooltipDocument === doc) return;
    tooltipDocument = doc;
    tooltip = doc.createElement('div'); tooltip.id = 'workload-chart-tooltip'; tooltip.className = 'wc-tooltip'; tooltip.setAttribute('role', 'tooltip'); tooltip.hidden = true;
    doc.body.appendChild(tooltip);
    function findTarget(event) { return event.target?.closest?.('[data-chart-tooltip]'); }
    function show(target) {
      if (!target || !target.getAttribute('data-chart-tooltip')) return;
      hideTooltip(); tooltipTarget = target; previousDescription = target.getAttribute('aria-describedby');
      target.setAttribute('aria-describedby', [previousDescription, tooltip.id].filter(Boolean).join(' '));
      tooltip.textContent = target.getAttribute('data-chart-tooltip'); tooltip.hidden = false;
      const rect = target.getBoundingClientRect(), popup = tooltip.getBoundingClientRect(), win = doc.defaultView;
      const viewWidth = win?.innerWidth || doc.documentElement.clientWidth, viewHeight = win?.innerHeight || doc.documentElement.clientHeight;
      let top = rect.bottom + 9;
      if (top + popup.height > viewHeight - 8) top = Math.max(8, rect.top - popup.height - 9);
      tooltip.style.left = `${Math.max(8, Math.min(rect.left, viewWidth - popup.width - 8))}px`;
      tooltip.style.top = `${top}px`;
    }
    doc.addEventListener('pointerover', event => { const target = findTarget(event); if (target && target !== tooltipTarget) show(target); });
    doc.addEventListener('pointerout', event => { if (tooltipTarget && findTarget(event) === tooltipTarget && !tooltipTarget.contains(event.relatedTarget)) hideTooltip(); });
    doc.addEventListener('focusin', event => show(findTarget(event)));
    doc.addEventListener('focusout', event => { if (tooltipTarget && event.target === tooltipTarget) hideTooltip(); });
    doc.addEventListener('click', event => { const target = findTarget(event); if (target && doc.contains(target)) show(target); else hideTooltip(); });
    doc.addEventListener('keydown', event => { if (event.key === 'Escape') hideTooltip(); });
    doc.addEventListener('scroll', hideTooltip, true);
    doc.defaultView?.addEventListener('resize', hideTooltip);
  }
  return Object.freeze({ weeklyModel, managerModel, renderWeekly, renderManager, installTooltips, hideTooltip });
});
