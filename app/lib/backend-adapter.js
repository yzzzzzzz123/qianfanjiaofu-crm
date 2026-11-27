'use strict';
const crypto = require('node:crypto');
const {AppError, clone} = require('./backend-store');
const TABLES = {projects:'EXAMPLE_REF_024',members:'EXAMPLE_REF_103',milestones:'EXAMPLE_REF_091',timesheets:'EXAMPLE_REF_030',risks:'EXAMPLE_REF_077',comms:'EXAMPLE_REF_002',payments:'EXAMPLE_REF_051',ops:'EXAMPLE_REF_038'};
function demoRecords(tables = TABLES) {
  const records = {};
  Object.values(tables).forEach(id => {records[id] = [];});
  records[tables.members] = [
    {id:'demo-member-pm1',fields:{'姓名':'演示经理甲','角色':'项目经理','钉钉UnionId':'demo-pm-1','钉钉UserId':'demo-user-1','状态':'在职'}},
    {id:'demo-member-pm2',fields:{'姓名':'演示经理乙','角色':'项目经理','钉钉UnionId':'demo-pm-2','钉钉UserId':'demo-user-2','状态':'在职'}},
    {id:'demo-member-dev',fields:{'姓名':'演示开发员','角色':'交付工程师','钉钉UnionId':'demo-dev-1','钉钉UserId':'demo-dev-user','状态':'在职'}},
    {id:'demo-member-sales',fields:{'姓名':'演示销售员','角色':'销售','钉钉UnionId':'demo-sales-1','钉钉UserId':'demo-sales-user','状态':'在职'}}
  ];
  records[tables.projects] = [
    {id:'demo-project-1',fields:{'项目名称':'虚构星港交付项目','客户名称':'虚构星港公司','负责PM':[{unionId:'demo-pm-1'}],'开发人员':[{unionId:'demo-dev-1'}],'销售':[{unionId:'demo-sales-1'}],'项目阶段':'执行交付','优先级':'中','评估人天':20,'人天单价':1800,'开发服务包金额':36000,'产品金额':0,'开始日期':'2026-10-01','计划完成':'2026-11-10'}},
    {id:'demo-project-2',fields:{'项目名称':'虚构青禾数据项目','客户名称':'虚构青禾公司','负责PM':[{unionId:'demo-pm-2'}],'开发人员':[],'销售':[],'项目阶段':'立项','优先级':'中','评估人天':12,'人天单价':1800,'开发服务包金额':21600,'产品金额':0,'开始日期':'2026-10-10','计划完成':'2026-11-20'}}
  ];
  records[tables.comms] = [{id:'demo-unclaimed-1',fields:{'主题':'[待复核] 虚构客户沟通','沟通日期':'2026-10-15','纪要摘要':'这是完全虚构的演示听记，供项目经理体验认领流程。','来源':'闪记','项目':{linkedRecordIds:[]}}}];
  return records;
}
function createDemoAdapter(store) {
  return {
    async list(tableId) { return store.get().records[tableId] || []; },
    async create(tableId, rows) {
      const created = rows.map(r => ({id:'demo-' + crypto.randomUUID(),fields:clone(r.fields)}));
      store.mutate(s => {s.records[tableId].push(...created);});
      return {records:created};
    },
    async update(tableId, rows) {
      store.mutate(s => rows.forEach(r => {const row = s.records[tableId].find(x => (x.id || x.recordId) === r.id); if (!row) throw new AppError(404,'NOT_FOUND','记录不存在'); Object.assign(row.fields, clone(r.fields));}));
      return {ok:true};
    },
    async delete(tableId, ids) { store.mutate(s => {s.records[tableId] = s.records[tableId].filter(r => !ids.includes(r.id || r.recordId));}); return {ok:true}; }
  };
}
function createNotableAdapter(config, fetchImpl = global.fetch) {
  let tokenCache = {token:'', exp:0};
  async function request(url, options = {}) {
    let response, json;
    try { response = await fetchImpl(url,{...options,signal:AbortSignal.timeout(20000)}); }
    catch (_) { throw new AppError(502,'UPSTREAM_UNAVAILABLE','钉钉接口连接失败，请稍后重试'); }
    try {json = await response.json();} catch (_) { throw new AppError(502,'UPSTREAM_INVALID_RESPONSE','钉钉接口返回了无法解析的响应'); }
    const businessError = json && ((json.errcode !== undefined && Number(json.errcode) !== 0) || (json.code !== undefined && ![0,'0','OK','Success','success'].includes(json.code)) || json.success === false || json.error);
    if (!response.ok || businessError) {
      throw new AppError(502,'UPSTREAM_ERROR','钉钉接口拒绝或未完成请求', {upstreamStatus:response.status,upstreamCode:String(json?.code || json?.errcode || 'HTTP_ERROR')});
    }
    if (!json || typeof json !== 'object') throw new AppError(502,'UPSTREAM_INVALID_RESPONSE','钉钉接口响应格式异常');
    return json;
  }
  async function getToken() {
    if(tokenCache.token && Date.now() < tokenCache.exp - 60000) return tokenCache.token;
    if(!config.appKey || !config.appSecret) throw new AppError(503,'CONFIG_REQUIRED','钉钉连接配置尚未完成');
    const j = await request('https://api.dingtalk.com/v1.0/oauth2/accessToken',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({appKey:config.appKey,appSecret:config.appSecret})});
    if(!j.accessToken) throw new AppError(502,'UPSTREAM_INVALID_RESPONSE','钉钉未返回访问令牌');
    tokenCache = {token:j.accessToken,exp:Date.now()+(j.expireIn || 7200)*1000}; return tokenCache.token;
  }
  async function notable(method, tableId, body, query = {}) {
    if(!config.operator || !config.baseId) throw new AppError(503,'CONFIG_REQUIRED','钉钉业务表配置尚未完成');
    const token = await getToken();
    const suffix = method === 'DELETE' ? '/delete' : '';
    return request(`https://api.dingtalk.com/v1.0/notable/bases/${encodeURIComponent(config.baseId)}/sheets/${encodeURIComponent(tableId)}/records${suffix}?${new URLSearchParams({...query,operatorId:config.operator})}`,{
      method:method==='DELETE'?'POST':method,
      headers:{'x-acs-dingtalk-access-token':token,'Content-Type':'application/json'},
      ...(body ? {body:JSON.stringify(body)} : {})
    });
  }
  return {
    request,getToken,
    async list(tableId) {
      const rows = [], seen = new Set(); let cursor = '';
      for(let page=0;page<1000;page++) {
        const j = await notable('GET',tableId,null,{maxResults:100,...(cursor?{nextCursor:cursor}:{})});
        const data = j.value || j;
        if(!Array.isArray(data.records)) throw new AppError(502,'UPSTREAM_INVALID_RESPONSE','钉钉未返回记录列表');
        rows.push(...data.records);
        const next = data.nextCursor || j.nextCursor || '';
        const more = data.hasMore ?? j.hasMore ?? !!next;
        if(!more) return rows;
        if(!next || seen.has(next)) throw new AppError(502,'UPSTREAM_PAGINATION_ERROR','钉钉分页游标异常，未使用不完整数据');
        seen.add(next); cursor=next;
      }
      throw new AppError(502,'UPSTREAM_PAGINATION_ERROR','钉钉分页超过安全上限');
    },
    create:(tableId,rows)=>notable('POST',tableId,{records:rows}),
    update:(tableId,rows)=>notable('PUT',tableId,{records:rows}),
    delete:(tableId,ids)=>notable('DELETE',tableId,{recordIds:ids}),
    async login(code) {
      const token = await getToken();
      const j = await request('https://oapi.dingtalk.com/topapi/v2/user/getuserinfo?access_token='+encodeURIComponent(token),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});
      const userId = j.result?.userid == null ? '' : String(j.result.userid);
      if(!userId) throw new AppError(502,'UPSTREAM_INVALID_RESPONSE','钉钉未返回登录身份');
      const detail = await request('https://oapi.dingtalk.com/topapi/v2/user/get?access_token='+encodeURIComponent(token),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userid:userId})});
      if(!detail.result?.unionid) throw new AppError(502,'UPSTREAM_INVALID_RESPONSE','钉钉未返回登录身份');
      if ((detail.result.userid && String(detail.result.userid) !== userId) || detail.result.active === false ||
          (j.result.unionid && j.result.unionid !== detail.result.unionid) ||
          (config.corpId && detail.result.corp_id && detail.result.corp_id !== config.corpId)) {
        throw new AppError(403,'IDENTITY_NOT_ACTIVE','钉钉企业成员身份校验未通过');
      }
      return {uid:userId,uni:String(detail.result.unionid),name:detail.result.name || j.result.name || ''};
    }
  };
}
module.exports = {TABLES, demoRecords, createDemoAdapter, createNotableAdapter};
