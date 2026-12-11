import { React, createRoot, flushSync, NavItem, Counter, Chip, Button, ButtonLink, Switch, SegmentedControl, SegmentedControlItem, Table, TableHeader, TableColumn, TableBody, TableRow, TableCell } from "./board-vendor.js";
const roots = /* @__PURE__ */ new Map();
function mount(host, content) {
  let root = roots.get(host);
  if (!root) {
    root = createRoot(host);
    roots.set(host, root);
  }
  flushSync(() => root.render(content));
}
function releaseContent(main) {
  for (const [host, root] of roots) {
    if (main.contains(host) || !host.isConnected) {
      root.unmount();
      roots.delete(host);
    }
  }
}
function renderBoardNav(host, modules, active, links, icon, counts) {
  const ranges = [[0, 4, "\u4EA4\u4ED8\u5DE5\u4F5C"], [4, 8, "\u9879\u76EE\u534F\u4F5C"], [8, 10, "\u5DE5\u4F5C\u53F0\u7BA1\u7406"]];
  mount(host, ranges.map(([start, end, title]) => /* @__PURE__ */ React.createElement("section", { className: "board-nav-group", key: title }, /* @__PURE__ */ React.createElement("h2", null, title), modules.slice(start, end).map(([id, label, symbol]) => /* @__PURE__ */ React.createElement(
    NavItem,
    {
      key: id,
      label,
      href: links(id),
      icon: () => /* @__PURE__ */ React.createElement("span", { className: "board-nav-icon", "aria-hidden": "true", dangerouslySetInnerHTML: { __html: icon(symbol) } }),
      isSelected: id === active,
      badge: counts[id] == null ? null : /* @__PURE__ */ React.createElement(Counter, { color: id === active ? "primary" : "neutral" }, counts[id])
    }
  )))));
  for (const link of host.querySelectorAll('a')) {
    if (link.getAttribute('href') === links(active)) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
}
function renderViewLinks(host) {
  const links = Array.from(host.querySelectorAll("a"), (a) => ({ href: a.getAttribute("href"), label: a.textContent, active: a.getAttribute("aria-current") }));
  mount(host, links.map((link) => /* @__PURE__ */ React.createElement(ButtonLink, { key: link.href, href: link.href, "aria-current": link.active || void 0, variant: "ghost", size: "small" }, link.label)));
}
function renderCreate(host, openProject, icon) {
  mount(host, /* @__PURE__ */ React.createElement(
    Button,
    {
      type: "button",
      className: "board-create rec-btn rec-primary",
      "data-overview-create-project": "",
      leadingIcon: () => /* @__PURE__ */ React.createElement("span", { "aria-hidden": "true", dangerouslySetInnerHTML: { __html: icon("plus", 16) } }),
      onClick: openProject
    },
    "\u65B0\u5EFA\u9879\u76EE"
  ));
}
const periodTones = {'已到期':'rose','30天内到期':'orange','60天内到期':'yellow','在保':'blue','未填日期':'neutral'};
const serviceColumns = [
  ['name','客户 / 服务'], ['status','期限状态'], ['expiresOn','到期日期'], ['owner','负责人'],
  ['fee','年运维费'], ['serverFee','服务器费'], ['action','操作']
];
const serviceOrder = new Intl.Collator('zh-CN',{numeric:true});
function DueLedger({rows,periods,query,update,money,details,project,edit,remove}) {
  const h=React.createElement;
  const periodLabels=new Map(periods);
  const group=periodLabels.has(query.get('status'))?query.get('status'):'all';
  const free=query.get('free')==='1';
  const scope=free?rows.filter(row=>row.fee===0):rows;
  const filtered=scope.filter(row=>group==='all' || row.status===group);
  const column=serviceColumns.some(([id])=>id!=='action' && id===query.get('sort'))?query.get('sort'):'expiresOn';
  const descending=query.get('direction')==='desc';
  filtered.sort((a,b)=>{
    const first=a[column],second=b[column];
    const missingA=first==null || first==='',missingB=second==null || second==='';
    if(missingA || missingB) return Number(missingA)-Number(missingB);
    const order=typeof first==='number' && typeof second==='number'?first-second:serviceOrder.compare(first,second);
    return (descending?-order:order) || serviceOrder.compare(a.client || a.name,b.client || b.name);
  });
  const limit=15, pages=Math.max(1,Math.ceil(filtered.length/limit));
  const page=Math.min(pages,Math.max(1,Number.parseInt(query.get('p'),10) || 1));
  const start=(page-1)*limit, visible=filtered.slice(start,start+limit);
  function renderRow(row) {
    const related=project(row),detailUrl=details(row);
    return h(TableRow,{key:row.id,id:row.id,textValue:row.name || row.client || row.id},
      h(TableCell,null,
        h('a',{className:'board-client',href:related || detailUrl},row.client || row.name || '未填写'),
        row.name && row.name!==row.client && h('small',null,row.name)),
      h(TableCell,null,h(Chip,{className:'board-chip','data-tone':periodTones[row.status] || 'neutral',
        color:periodTones[row.status] || 'neutral',variant:'caption'},periodLabels.get(row.status) || row.status)),
      h(TableCell,null,row.expiresOn || '待补日期'),h(TableCell,null,row.owner || '待分配'),
      h(TableCell,null,money(row.fee)),h(TableCell,null,money(row.serverFee)),
      h(TableCell,null,h('div',{className:'board-row-actions'},
        h('a',{className:'board-details',href:detailUrl},'查看详情'),
        h(Button,{size:'small',className:'board-edit',onClick:()=>edit(row)},'编辑 / 续签'),
        remove && h(Button,{size:'small',className:'board-remove',onClick:()=>remove(row)},'删除'))));
  }
  const segments=h(SegmentedControl,{className:'board-segments','aria-label':'期限状态',selectedKeys:[group],
    onSelectionChange:keys=>{
      const [key]=keys;
      if(key)update({status:key==='all'?null:key,p:1});
    }},
    [['all','全部'],...periods].map(([id,label])=>h(SegmentedControlItem,{key:id,id},label,
      h(Counter,null,id==='all'?scope.length:scope.filter(row=>row.status===id).length))));
  return h('div',{className:'board-due'},
    h('div',{className:'board-filter-row'},h('div',{className:'board-segments-wrap'},segments),
      h(Switch,{className:'board-free-switch',size:'sm',isSelected:free,onChange:on=>update({free:on?'1':null,p:1})},'仅看免费运维')),
    h(Table,{'aria-label':'运维台账',size:'sm',containerClassName:'board-table-scroll',
      sortDescriptor:{column,direction:descending?'descending':'ascending'},
      onSortChange:sort=>update({sort:sort.column,direction:sort.direction==='descending'?'desc':'asc',p:1})},
      h(TableHeader,null,serviceColumns.map(([id,label])=>h(TableColumn,{id,key:id,isRowHeader:id==='name',allowsSorting:id!=='action'},label,
        id===column && h('span',{'aria-hidden':'true'},descending?' ↓':' ↑')))),
      h(TableBody,{renderEmptyState:()=>h('div',{className:'board-empty'},'没有符合当前筛选条件的运维记录')},visible.map(renderRow))),
    h('footer',{className:'board-table-foot'},
      h('span',{'aria-live':'polite'},filtered.length?(start+1)+'–'+(start+visible.length)+' / '+filtered.length+' 条':'0 条'),
      pages>1 && h('div',null,
        h(Button,{size:'small',disabled:page===1,onClick:()=>update({p:page-1})},'上一页'),
        h(Button,{size:'small',disabled:page===pages,onClick:()=>update({p:page+1})},'下一页'))));
}
function renderDueLedger(host,props) {
  mount(host,React.createElement(DueLedger,props));
}
export {
  releaseContent,
  renderBoardNav,
  renderCreate,
  renderDueLedger,
  renderViewLinks
};
