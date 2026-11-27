'use strict';
// 纯 Node.js 白名单 ZIP：不遍历运行数据、凭据或旧交接包。
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const root=path.resolve(__dirname,'..'),{name:projectName,version}=require('../package.json');
const files=['README.md','PRODUCT.md','DESIGN.md','.env.example','.gitignore','.dockerignore','package.json','app.js','server.js'];
function walk(dir,accept){for(const entry of fs.readdirSync(path.join(root,dir),{withFileTypes:true})){if(entry.isSymbolicLink())throw Error('打包不接受符号链接：'+entry.name);const rel=dir+'/'+entry.name;if(entry.isDirectory()){if(entry.name!=='__pycache__')walk(rel,accept);}else if(accept(rel))files.push(rel);}}
walk('scripts',p=>/\.(js|py|sh)$/.test(p));walk('deploy',p=>p.endsWith('Dockerfile')||/\.(yaml|conf|txt|example)$/.test(p));walk('lib',p=>p.endsWith('.js'));walk('public',p=>/\.(html|css|js|ico)$/.test(p));walk('docs',p=>p.endsWith('.md'));walk('config',p=>p.endsWith('.json'));walk('tests',p=>/\.(js|py)$/.test(p));
files.push('public/fonts/InterVariable.woff2','public/fonts/Inter-LICENSE.txt','public/fonts/README.md','public/vendor/LICENSE.sheetjs.txt','public/vendor/SHEETJS-SOURCE.txt','pmsync/sync_minutes.py','pmsync/backfill_minutes.py','pmsync/config.example.json');
const entries=[...new Set(files)].sort().map(name=>({name,data:fs.readFileSync(path.join(root,name))}));
const manifest={version,createdAt:new Date().toISOString(),files:entries.map(x=>({path:x.name,bytes:x.data.length,sha256:crypto.createHash('sha256').update(x.data).digest('hex')}))};
entries.push({name:'MANIFEST.json',data:Buffer.from(JSON.stringify(manifest,null,2)+'\n')});
const table=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc32(buffer){let crc=0xffffffff;for(const b of buffer)crc=table[(crc^b)&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
const local=[],central=[];let offset=0;const folder=projectName+'-v'+version+'/';
for(const entry of entries){
  const name=Buffer.from(folder+entry.name),data=zlib.deflateRawSync(entry.data),crc=crc32(entry.data);
  const header=Buffer.alloc(30);header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt16LE(0x800,6);header.writeUInt16LE(8,8);header.writeUInt16LE(0x21,12);header.writeUInt32LE(crc,14);header.writeUInt32LE(data.length,18);header.writeUInt32LE(entry.data.length,22);header.writeUInt16LE(name.length,26);
  local.push(header,name,data);
  const index=Buffer.alloc(46);index.writeUInt32LE(0x02014b50);index.writeUInt16LE(0x314,4);index.writeUInt16LE(20,6);index.writeUInt16LE(0x800,8);index.writeUInt16LE(8,10);index.writeUInt16LE(0x21,14);index.writeUInt32LE(crc,16);index.writeUInt32LE(data.length,20);index.writeUInt32LE(entry.data.length,24);index.writeUInt16LE(name.length,28);index.writeUInt32LE(((entry.name.endsWith('.command')?0o100755:0o100644)*65536)>>>0,38);index.writeUInt32LE(offset,42);central.push(index,name);offset+=header.length+name.length+data.length;
}
const cd=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);
const archive=Buffer.concat([...local,cd,end]),outDir=process.env.DELIVERY_ARTIFACTS_DIR||path.join(root,'artifacts');fs.mkdirSync(outDir,{recursive:true});
const out=path.join(outDir,'交付项目管理系统_修复版_v'+version+'.zip');fs.writeFileSync(out,archive);
fs.writeFileSync(out+'.sha256',crypto.createHash('sha256').update(archive).digest('hex')+'  '+path.basename(out)+'\n');
console.log('已打包 '+entries.length+' 个文件：'+out);
