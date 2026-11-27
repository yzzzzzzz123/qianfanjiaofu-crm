'use strict';

const invalid = reason => Object.assign(new Error('钉钉网页身份核验未通过'),{status:403,loginReason:reason});
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

function safeLoginNext(value) {
  return typeof value === 'string' && /^#\/[a-zA-Z][a-zA-Z0-9/_?=&.%+-]{0,768}$/.test(value)
    ? value : '#/overview';
}

function browserAuthorizeUrl(config,state) {
  const target = new URL('https://login.dingtalk.com/oauth2/auth');
  target.search = new URLSearchParams({client_id:config.appKey,
    redirect_uri:config.publicOrigin + config.basePath + '/api/auth/dingtalk/callback',
    response_type:'code',scope:'openid corpid',state,prompt:'consent',corpId:config.corpId}).toString();
  return target.href;
}

async function browserProfile(config,code) {
  const adapter = config.adapter;
  const token = await adapter.request('https://api.dingtalk.com/v1.0/oauth2/userAccessToken',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({clientId:config.appKey,clientSecret:config.appSecret,code,grantType:'authorization_code'})
  });
  if (token.corpId !== config.corpId) throw invalid(token.corpId?'corp_mismatch':'corp_missing');
  if (typeof token.accessToken!=='string' || !token.accessToken || token.accessToken.length>8192 ||
      !Number.isFinite(Number(token.expireIn)) || Number(token.expireIn) < 60) throw invalid('token_invalid');
  const profile = await adapter.request('https://api.dingtalk.com/v1.0/contact/users/me',{
    method:'GET',headers:{'x-acs-dingtalk-access-token':token.accessToken}
  });
  if (!id(profile.unionId)) throw invalid('profile_union_missing');
  const appToken = await adapter.getToken();
  const legacy = (route,body) => adapter.request('https://oapi.dingtalk.com' + route +
    '?access_token=' + encodeURIComponent(appToken),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const mapped = await legacy('/topapi/user/getbyunionid',{unionid:profile.unionId});
  if (!id(mapped.result?.userid)) throw invalid('member_lookup_empty');
  const detail = (await legacy('/topapi/v2/user/get',{userid:mapped.result.userid})).result;
  if (detail?.userid !== mapped.result.userid || detail?.unionid !== profile.unionId) throw invalid('member_identity_mismatch');
  if (detail.active === false) throw invalid('member_inactive');
  if (detail.corp_id && detail.corp_id !== config.corpId) throw invalid('member_corp_mismatch');
  return {uid:detail.userid,uni:detail.unionid,name:detail.name || profile.nick || '',
    seconds:Math.min(7200,Math.floor(Number(token.expireIn)))};
}

module.exports = {safeLoginNext,browserAuthorizeUrl,browserProfile};
