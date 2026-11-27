// Read-only workbook presentation. The workbook stores project totals and installments separately.
const importedMetrics = [
  {key: 'contractAmount', label: '合同总额'},
  {key: 'reportedCollected', label: '已回款金额'},
  {key: 'reportedReceivable', label: '新系统应收金额'},
  {key: 'systemCollected', label: '新系统已收金额'},
  {key: 'systemOutstanding', label: '新系统未收金额'},
  {key: 'reportedDays', label: '新系统实际人天', days: true},
  {key: 'estDays', label: '新系统评估人天', days: true}
];

function importedValue(value, days = false) {
  if (value == null) return '未填写';
  const printed = value.toLocaleString('zh-CN', {maximumFractionDigits: days ? 6 : 2});
  return days ? printed + ' 人天' : '¥' + printed;
}

function importedTotals(projects, metrics, style) {
  const cards = metrics.map(metric => {
    const known = projects.map(p => p[metric.key]).filter(Number.isFinite);
    const sum = known.reduce((total, value) => total + value, 0);
    return {
      label: metric.label,
      value: importedValue(known.length ? sum : null, metric.days),
      note: '已填写 ' + known.length + ' / ' + projects.length + ' 个项目'
    };
  });
  return summaryStrip(cards, style || 'dashboard-metrics');
}

function importedBalance(project) {
  if (project.contractAmount == null || project.reportedCollected == null) return null;
  return Math.round((project.contractAmount - project.reportedCollected) * 100) / 100;
}

function importedCosts(project) {
  const actualDays = project.reportedDays;
  const estDays = project.estDays;
  const comparable = actualDays != null && estDays != null;
  const remainDays = comparable ? Math.round((estDays - actualDays) * 1e6) / 1e6 : null;
  let status = '已填报';
  if (actualDays == null) status = '待填报';
  else if (estDays == null) status = '未评估';
  else if (remainDays < 0) status = '超支';
  return {
    actualDays, estDays, remainDays, status, hasHours: actualDays != null,
    actualHours: null, overDays: comparable ? Math.max(0, -remainDays) : null,
    burn: comparable && estDays > 0 ? actualDays / estDays : null,
    prog: null
  };
}

function importedCostNote(project) {
  return '新系统实际人天 ' + importedValue(project.reportedDays, true)
    + '，新系统评估人天 ' + importedValue(project.estDays, true) + '。';
}

function importedProjectTable(projects, metrics) {
  const header = '<tr><th>项目</th>' + metrics.map(m => '<th>' + m.label + '</th>').join('') + '</tr>';
  const rows = projects.map(project => {
    const projectButton = '<button type="button" class="btn btn-sm" data-open-project="' + esc(project.id) + '">'
      + esc(project.name || project.client || '未填写名称') + '</button>';
    return '<tr><td>' + projectButton + '</td>'
      + metrics.map(m => '<td>' + importedValue(project[m.key], m.days) + '</td>').join('') + '</tr>';
  }).join('');
  return '<div class="card tbl-scroll"><table class="tbl"><thead>' + header + '</thead><tbody>'
    + rows + '</tbody></table>' + (projects.length ? '' : '<p class="empty">未找到项目</p>') + '</div>';
}

function importedEffortRows(limit) {
  const projects = visibleProjects().slice().sort((a, b) =>
    Number(b.reportedDays != null) - Number(a.reportedDays != null)
    || Number(b.estDays != null) - Number(a.estDays != null)
  );
  return importedProjectTable(limit ? projects.slice(0, limit) : projects, importedMetrics.filter(m => m.days));
}

function importedEffortPage() {
  const projects = visibleProjects();
  return pageHead('项目投入', '原表按项目记录累计实际人天和评估人天，人员每日工时明细未提供。')
    + filterBar({ph: '搜索客户 / 项目', count: projects.length + ' 个项目'})
    + importedTotals(projects, importedMetrics.filter(m => m.days))
    + importedEffortRows();
}

function importedPaymentPage() {
  const projects = visibleProjects();
  const metrics = importedMetrics.filter(m => !m.days);
  return pageHead('回款管理', '已回款金额取自项目汇总。新系统应收、已收和未收金额按各自的原表字段展示。')
    + filterBar({ph: '搜索客户 / 项目', count: projects.length + ' 个项目'})
    + importedTotals(projects, metrics)
    + importedProjectTable(projects, metrics);
}

function importedProjectFinance(project) {
  const metrics = [
    {key: 'prodAmt', label: '产品金额'},
    {key: 'devAmt', label: '开发服务包金额'},
    ...importedMetrics.filter(m => !m.days)
  ].map(m => ({label: m.label, value: importedValue(project[m.key])}));
  metrics.push({label: '合同状态', value: project.contractStatus || '未填写'});
  let html = summaryStrip(metrics, 'business-metrics');
  if (project.reportedCollectionStatus || project.reportedPaymentDetail) {
    html += '<div class="detail-block">';
    if (project.reportedCollectionStatus) html += '<p><strong>已回款情况</strong> ' + esc(project.reportedCollectionStatus) + '</p>';
    if (project.reportedPaymentDetail) html += '<p><strong>新系统回款明细</strong> ' + esc(project.reportedPaymentDetail) + '</p>';
    html += '</div>';
  }
  return html;
}
