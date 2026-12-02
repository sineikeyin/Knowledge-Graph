import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {timingSafeEqual} from 'node:crypto';
import {createApp} from './server/app.mjs';

// This entry point is copied to the packaged app directory at build time.
const root=path.dirname(fileURLToPath(import.meta.url));
const directory=process.env.GEOKG_DATA_DIR;
const token=process.env.GEOKG_CONTROL_TOKEN;
const parentPid=Number(process.env.GEOKG_PARENT_PID);
if(!directory||!token||!Number.isSafeInteger(parentPid)||parentPid<=0)throw new Error('请通过软件包中的启动程序运行。');
await fs.mkdir(directory,{recursive:true});
const stateFile=path.join(directory,'desktop-instance.json');
const server=await createApp({root,dataFile:path.join(directory,'platform.json'),labelBackupRoot:path.join(directory,'backups')});
const handlers=server.listeners('request');
server.removeAllListeners('request');
let stopping=false;
async function stop(){
  if(stopping)return;
  stopping=true;
  clearInterval(parentCheck);
  try{
    const state=JSON.parse(await fs.readFile(stateFile,'utf8'));
    if(state.token===token)await fs.unlink(stateFile);
  }catch{}
  server.close(()=>process.exit(0));
  server.closeIdleConnections();
  setTimeout(()=>process.exit(0),10000).unref();
}
server.on('request',(req,res)=>{
  if(req.url?.startsWith('/__desktop/')){
    const value=String(req.headers['x-desktop-token']||'');
    const authenticated=Buffer.byteLength(value)===Buffer.byteLength(token)&&timingSafeEqual(Buffer.from(value),Buffer.from(token));
    res.setHeader('Cache-Control','no-store');
    if(!authenticated){res.writeHead(404);res.end();return;}
    if(req.url==='/__desktop/health'&&req.method==='GET'){
      res.writeHead(200,{'Content-Type':'text/plain'});res.end('geokg-desktop-ready');return;
    }
    if(req.url==='/__desktop/shutdown'&&req.method==='POST'){
      res.writeHead(200);res.end('stopping');void stop();return;
    }
    res.writeHead(404);res.end();return;
  }
  for(const handler of handlers)handler.call(server,req,res);
});
const parentCheck=setInterval(()=>{
  try{process.kill(parentPid,0);}catch{void stop();}
},2000);
process.on('SIGTERM',()=>void stop());
process.on('SIGINT',()=>void stop());
server.on('error',error=>{console.error(error);process.exit(1);});
server.listen(0,'127.0.0.1',async()=>{
  const state={url:'http://127.0.0.1:'+server.address().port,token,pid:process.pid,parentPid};
  try{
    await fs.writeFile(stateFile,JSON.stringify(state),'utf8');
    console.log('平台服务已启动：'+state.url);
  }catch(error){console.error(error);void stop();}
});
