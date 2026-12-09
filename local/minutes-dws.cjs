'use strict';

const {execFile,spawn}=require('node:child_process');
const {promisify}=require('node:util');
const {join}=require('node:path');
const {existsSync}=require('node:fs');
const {readFile}=require('node:fs/promises');
const {homedir}=require('node:os');
const execute=promisify(execFile);

const fail=(status,code,message)=>Object.assign(new Error(message),{status,code});
const mismatch=()=>fail(403,'MINUTES_ACCOUNT_MISMATCH','授权的钉钉账号与当前业务成员不一致，请由该成员本人授权');
const invalid=()=>fail(502,'MINUTES_RESPONSE','钉钉返回的数据不完整，本次未导入');
const expired=()=>fail(401,'MINUTES_AUTH_EXPIRED','本人的钉钉听记授权已失效，请重新连接');
const asText=value=>typeof value==='string'?value:'';
const idOk=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);

function dwsBinary(projectRoot) {
  const executable=process.platform==='win32'?'dws.exe':'dws';
  return process.env.DELIVERY_DWS_BIN ||
    [join(projectRoot,'.private','tools',executable),join(homedir(),'.local','bin',executable)].find(existsSync) || executable;
}
function environment(dir) {
  // A token, alternate endpoint or a profile inherited from a developer shell
  // would defeat the business account boundary even with a private registry.
  const allowed=/^(PATH|PATHEXT|SystemRoot|SystemDrive|WINDIR|COMSPEC|USERPROFILE|USER|USERNAME|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|TEMP|TMP|TMPDIR|LANG|LC_[A-Z_]+|TZ|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR)$/i;
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>allowed.test(k)));
  return {...env,DWS_CONFIG_DIR:dir,DWS_KEYCHAIN_DIR:join(dir,'keychain'),DWS_LANG:'zh',NO_COLOR:'1',
    ...(process.platform==='darwin'?{DWS_DISABLE_KEYCHAIN:'1'}:{})};
}
function cliError(e,output='') {
  const diagnostic=[output,e?.stdout,e?.stderr].join('\n');
  if (e?.code==='ENOENT') return fail(503,'MINUTES_DWS_MISSING','本机未安装钉钉听记连接工具');
  if (/expired_token|invalid_grant|refresh.?token.{0,15}(invalid|expired)|unauthenticated|未登录|登录已过期/i.test(diagnostic)) return expired();
  if (/access_denied|authorization_declined|用户取消|拒绝授权/i.test(diagnostic)) return fail(403,'MINUTES_AUTH_DENIED','本次钉钉授权已取消或被拒绝');
  if (/CLI_(ORG|CHANNEL|USER)_NOT_AUTHORIZED|CLI\s*数据访问权限/.test(diagnostic)) return fail(403,'MINUTES_CLI_DENIED','当前组织或成员尚未获得钉钉 CLI 数据访问权限');
  return fail(502,'MINUTES_UPSTREAM','钉钉听记服务未完成请求，请稍后重试');
}
function parsePrompt(raw) {
  const plain=raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g,'');
  const code=plain.match(/(?:授权码|User code|Code)\s*[:：]\s*([A-Z0-9-]{4,32})/i)?.[1];
  const seconds=Number(plain.match(/授权码将在\s*(\d+)\s*秒后过期|expires?\s+in\s+(\d+)\s+seconds/i)?.slice(1).find(Boolean));
  if (!code || !(seconds>=1 && seconds<=3600)) return null;
  const links=(plain.match(/https:\/\/[^\s│┃┌┐└┘]+/g)||[]).filter(item=>{
    if (!URL.canParse(item)) return false;
    const url=new URL(item);
    return url.origin==='https://login.dingtalk.com' && !url.username && !url.password && url.pathname.startsWith('/oauth2/');
  });
  const url=links.find(link=>new URL(link).searchParams.get('user_code')===code) || links.at(-1);
  return url?{url,code,expiresAt:new Date(Date.now()+seconds*1000).toISOString()}:null;
}
function createDws({projectRoot,binary=dwsBinary(projectRoot),exec=execute,spawnProcess=spawn}={}) {
  async function command(dir,args) {
    let stdout='';
    try {
      ({stdout}=await exec(binary,[...args,'--format','json'],{env:environment(dir),windowsHide:true,
        encoding:'utf8',maxBuffer:16*1024*1024,timeout:120000}));
      // The official reset subcommand prints a human acknowledgement even with
      // --format json. Its process exit status is the success indicator.
      if (args[0]==='auth' && args[1]==='reset') return {cleared:true};
      return JSON.parse(stdout);
    } catch (error) {
      const failure=cliError(error,stdout);
      if (args[0]==='minutes' && args[1]==='+detail' && error.code===1 && failure.code==='MINUTES_UPSTREAM') {
        try {
          const partial=JSON.parse(error.stdout);
          if (partial?.complete===false && (Array.isArray(partial.results) || typeof partial.taskUuid==='string')) return partial;
        } catch { /* An unstructured failure cannot identify any readable artifacts. */ }
      }
      throw failure;
    }
  }
  function login(dir,onPrompt,signal) {
    return new Promise((resolve,reject)=>{
      const child=spawnProcess(binary,['auth','login','--device','--no-browser','--format','json'],
        {env:environment(dir),windowsHide:true,stdio:['ignore','pipe','pipe'],signal});
      let stdout='',stderr='',announced=false;
      let launchError;
      child.on('error',error=>{launchError=error;});
      child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
      child.stdout.on('data',chunk=>{stdout+=chunk;if (stdout.length>1024*1024) child.kill();});
      child.stderr.on('data',chunk=>{
        stderr=(stderr+chunk).slice(-65536);
        const prompt=!announced && parsePrompt(stderr);
        if (prompt) {announced=true;onPrompt(prompt);}
      });
      child.on('close',code=>{
        if (launchError) return reject(signal.aborted?expired():cliError(launchError));
        if (signal.aborted || code!==0) return reject(signal.aborted?expired():cliError(null,stderr+'\n'+stdout));
        try {
          const data=JSON.parse(stdout);
          if (!announced || data.success!==true || data.token_valid!==true ||
              !/^ding[a-zA-Z0-9]+$/.test(data.corp_id) || !idOk(data.user_id)) throw invalid();
          resolve({corpId:data.corp_id,dwsId:data.user_id,organization:asText(data.corp_name),name:asText(data.user_name)});
        } catch {reject(invalid());}
      });
    });
  }
  return {login,command};
}

function directoryVerifier(projectRoot,fetchImpl=global.fetch) {
  const {createNotableAdapter}=require('../app/lib/backend-adapter');
  const {configFile}=require('./workspace-auth.cjs');
  const mobileKey=(number,country)=>{
    const phone=String(number || '').replace(/[ -]/g,''),area=String(country || '').replace(/^\+/,'').trim();
    return /^\d{6,14}$/.test(phone) && /^[1-9]\d{0,2}$/.test(area)?area+':'+phone:null;
  };
  return async (member,self)=>{
    const claimed=mobileKey(self.orgUserMobile,self.stateCode);
    if (!claimed || !member.unionId) throw invalid();
    let cfg;
    try {cfg=JSON.parse((await readFile(configFile(projectRoot,{NODE_ENV:'production'}),'utf8')).replace(/^\uFEFF/,''));}
    catch {throw fail(503,'MINUTES_DIRECTORY','尚未配置本企业通讯录，无法确认该账号的听记身份');}
    if (cfg.corpId!==member.corpId || !cfg.members?.some(m=>m.enabled!==false && ['owner','pm'].includes(m.role) &&
      m.userId===member.userId && m.unionId===member.unionId)) throw mismatch();
    const {request,getToken}=createNotableAdapter({...cfg,appSecret:cfg.appSecret || process.env.DELIVERY_DINGTALK_APP_SECRET},fetchImpl);
    const token=await getToken(),staff=async (cmd,body)=>(await request('https://oapi.dingtalk.com/topapi/v2/user/'+cmd+
      '?access_token='+encodeURIComponent(token),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).result;
    const actual=await staff('get',{userid:member.userId});
    if (actual?.userid!==member.userId || actual.unionid!==member.unionId || actual.active===false) throw mismatch();
    const registered=mobileKey(actual.mobile,actual.state_code);
    if (registered) {
      if (registered!==claimed) throw mismatch();
    } else {
      const [country,mobile]=claimed.split(':');
      if (country!=='86' || !/^1\d{10}$/.test(mobile)) throw invalid();
      if ((await staff('getbymobile',{mobile}))?.userid!==member.userId) throw mismatch();
    }
    return {userId:actual.userid,unionId:actual.unionid};
  };
}
async function verifyAccount(call,session,member,resolveDirectory) {
  const status=await call(['auth','status']);
  if (status.authenticated!==true || status.token_valid!==true) throw expired();
  if (status.corp_id!==session.corpId || String(status.user_id)!==session.dwsId) throw mismatch();
  const self=(await call(['contact','user','get-self'])).result;
  if (!Array.isArray(self)) throw invalid();
  const matching=self.map(r=>r?.orgEmployeeModel).filter(r=>r?.corpId===session.corpId);
  if (matching.length!==1) throw mismatch();
  const row=matching[0], ids=[row.userId,row.userid].filter(value=>value!=null);
  if (!ids.length || !ids.every(id=>String(id)===session.dwsId)) throw mismatch();
  const name=asText(row.orgUserName)||session.name||member.name;
  if (session.corpId!==member.corpId) {
    if (!member.unionId || typeof resolveDirectory!=='function') throw mismatch();
    const anchor=await resolveDirectory(member,row);
    if (anchor?.userId!==member.userId || anchor.unionId!==member.unionId) throw mismatch();
    // Other organizations are pinned to their own DWS profile and verified against the CRM member.
    return {corpId:session.corpId,userId:session.dwsId,unionId:anchor.unionId,name,organization:session.organization};
  }
  let orgId=row.orgUserId,unionId=row.unionId;
  if (!orgId) {
    const canResolve=resolveDirectory && row.orgUserMobile && row.stateCode && member.unionId;
    let detail;
    try {
      // Query the authenticated DWS account ID in the pinned organization. The
      // directory response can omit userId while disclosing its orgUserId.
      const result=(await call(['contact','user','get','--ids',session.dwsId])).result;
      if (!Array.isArray(result) || result.length>1) throw mismatch();
      detail=result[0]?.orgEmployeeModel;
    } catch(error) {
      if (!canResolve || ![502,503].includes(error.status)) throw error;
    }
    if (detail) {
      const returnedIds=[detail.userId,detail.userid].filter(value=>value!=null);
      if (returnedIds.some(id=>String(id)!==session.dwsId) || detail.corpId && detail.corpId!==member.corpId ||
          unionId && detail.unionId && unionId!==detail.unionId) throw mismatch();
      orgId=detail.orgUserId;
      unionId ||= detail.unionId;
    }
    if (!orgId && canResolve) {
      const actual=await resolveDirectory(member,row);
      if (unionId && actual.unionId!==unionId) throw mismatch();
      orgId=actual.userId;unionId=actual.unionId;
    }
  }
  if (orgId!==member.userId || unionId && member.unionId && unionId!==member.unionId) throw mismatch();
  return {corpId:session.corpId,userId:orgId,...(unionId && {unionId}),name,
    organization:session.organization};
}

module.exports={createDws,environment,fail,invalid,mismatch,expired,parsePrompt,verifyAccount,directoryVerifier};
