'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const child=spawn(process.execPath,[path.join(__dirname,'../app.js')],{stdio:'inherit',env:{...process.env,MODE:'demo',READ_ONLY:'false',HOST:'127.0.0.1',PORT:process.env.PORT||'8081'}});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill(signal));
child.on('exit',code=>{process.exitCode=code||0;});
