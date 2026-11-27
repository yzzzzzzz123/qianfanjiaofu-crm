'use strict';

const minute=60000;
const day=24*60*minute;
const interval=5*minute;

function minutesWindow(syncedUntil,now) {
  const local=new Date(now+8*60*minute);
  const weekday=local.getUTCDay();
  const midnight=Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate())-8*60*minute;
  const monday=midnight-((weekday+6)%7)*day;
  const overlap=weekday===1?monday-7*day:monday;
  const from=syncedUntil?new Date(Math.min(Date.parse(syncedUntil)-day,overlap)).toISOString():null;
  return {from,to:new Date(now).toISOString()};
}

function nextMinutesRun(now,failures=0) {
  const delay=Math.min(60*minute,interval*2**Math.max(0,Math.min(4,failures-1)));
  return new Date(now+delay).toISOString();
}

module.exports={minutesWindow,nextMinutesRun};
