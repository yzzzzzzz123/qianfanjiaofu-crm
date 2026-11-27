'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');

// Render the real overview with the established frontend harness.
const harnessPath=path.join(__dirname,'frontend.test.js');
const harnessSource=fs.readFileSync(harnessPath,'utf8');
const harnessModule=new Module(harnessPath,module);
harnessModule.filename=harnessPath;harnessModule.paths=Module._nodeModulePaths(__dirname);
harnessModule._compile(harnessSource.slice(0,harnessSource.indexOf('\ntest('))+'\nmodule.exports={harness,setup};',harnessPath);
const {harness,setup}=harnessModule.exports;

function renderEffort(estimated,hours){
 const h=harness(),s=setup(h);s.projects[0].estDays=estimated;
 s.timesheets=hours==null?[]:[{id:'personal-hours',projectId:'p',memberId:'pm',hours,date:h.todayStr(),contributionRole:'项目经理'}];
 h.event('click',{dataset:{dashTab:'g1'}});
 const card=()=>h.viewDash().match(/<section class="dashboard-effort">([\s\S]*?)<\/section>/)[1];
 return {h,s,card,html:card()};
}
function row(html){return html.match(/<button[^>]*class="effort-row"[\s\S]*?<\/button>/)[0];}

test('超额只强调超过评估的条段，并显示超出人天和文字图例',()=>{
 const {h,html}=renderEffort(48,480),item=row(html);
 assert.match(item,/class="effort-actual" style="width:80%"/);
 assert.match(item,/class="effort-overrun" style="left:80%;width:20%"/);
 assert.match(item,/class="effort-over-value">60<\/span>/);
 assert.match(item,/class="muted">\/ 48<\/span>/);
 assert.match(item,/class="effort-over-note">超出 12 人天<\/span>/);
 assert.match(item,/aria-label="实际 60，预计 48 人天，超出 12 人天"/);
 assert.match(html,/class="overrun">超出预计<\/span>/);
 h.event('click',{dataset:{openProject:'p'}});assert.equal(h.navigation().selected,'p');
});

test('正好达到预计与低于预计均不误报超额',()=>{
 for(const [estimated,hours,width] of [[10,80,100],[10,64,80],[0,0,0]]){
  const item=row(renderEffort(estimated,hours).html);
  assert.doesNotMatch(item,/effort-overrun|effort-over-value|effort-over-note|超出/);
  assert.match(item,new RegExp('class="effort-actual" style="width:'+width+'%"'));
 }
});

test('明确为零的预计仍与实际投入比较，全部实际投入标为超额',()=>{
 const item=row(renderEffort(0,16).html);
 assert.match(item,/class="effort-actual" style="width:0%"/);
 assert.match(item,/class="effort-overrun" style="left:0%;width:100%"/);
 assert.match(item,/class="effort-over-note">超出 2 人天<\/span>/);
 assert.match(item,/aria-label="实际 2，预计 0 人天，超出 2 人天"/);
});

test('缺评估或缺工时仍保持待补状态，不把缺失数据当零投入或超额',()=>{
 const missingEstimate=row(renderEffort(null,80).html);
 assert.match(missingEstimate,/待评估/);assert.doesNotMatch(missingEstimate,/effort-planned|effort-overrun|effort-over-value|effort-over-note/);
 const missingHours=row(renderEffort(10,null).html);
 assert.match(missingHours,/待填报/);assert.match(missingHours,/effort-planned/);
 assert.doesNotMatch(missingHours,/effort-actual|effort-overrun|effort-over-value|effort-over-note/);
 const missingBoth=row(renderEffort(null,null).html);
 assert.match(missingBoth,/投入资料待补/);assert.doesNotMatch(missingBoth,/effort-track|effort-overrun|effort-over-value|effort-over-note/);
});

test('保持 PM 与开发工时口径，销售投入不制造超额',()=>{
 const {s,card}=renderEffort(3,8);
 s.timesheets.push({id:'development',projectId:'p',memberId:'dev',hours:16,contributionRole:'开发'},{id:'sales',projectId:'p',memberId:'sale',hours:240,contributionRole:'销售'});
 const item=row(card());assert.match(item,/aria-label="实际 3，预计 3 人天"/);
 assert.doesNotMatch(item,/effort-overrun|effort-over-value|effort-over-note/);
});

test('小数人天的超额保留准确读数和归一化比例',()=>{
 const item=row(renderEffort(2,18).html);
 assert.match(item,/超出 0\.25 人天/);
 const excess=item.match(/class="effort-overrun" style="left:([\d.]+)%;width:([\d.]+)%"/);
 assert.ok(Math.abs(Number(excess[1])-2/2.25*100)<1e-9);
 assert.ok(Math.abs(Number(excess[2])-.25/2.25*100)<1e-9);
 assert.ok(Math.abs(Number(excess[1])+Number(excess[2])-100)<1e-9);
});

test('实际和预计沿用紫色数据 token，超额使用柔和危险语义 token',()=>{
 const theme=fs.readFileSync(path.join(__dirname,'../public/theme-purple.css'),'utf8');
 assert.match(theme,/\.effort-track \.effort-actual\{background:var\(--chart-3\)\}/);
 assert.match(theme,/\.effort-track \.effort-planned\{background:var\(--heat-1\)\}/);
 assert.match(theme,/\.effort-track \.effort-overrun\{[^}]*background:var\(--danger-text\);opacity:\.8/);
 assert.match(theme,/\.effort-over-value,\.effort-over-note\{color:var\(--danger-text\)/);
 const effortRules=theme.split('\n').filter(line=>line.includes('.effort-')).join('\n');
 assert.doesNotMatch(effortRules,/#(?:[0-9a-f]{3}){1,2}\b|\b(?:pink|magenta|red)\b/i);
 assert.doesNotMatch(renderEffort(10,96).html,/#(?:[0-9a-f]{3}){1,2}\b|\b(?:pink|magenta)\b/i);
});
