// Browser evidence for the isolated validation records, never the personal browser profile.
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {createApp,passwordHash} from '../server/app.mjs';
const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'output/test-report-v2-20261202');
const summary=JSON.parse(await fs.readFile(path.join(out,'results.json'),'utf8'));
assert.equal(summary.passed,45);assert.equal(summary.failed,0);
const require=createRequire(import.meta.url);
const runtime=process.env.GEOKG_NODE_MODULES||'C:/Users/asus/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules';
const {chromium}=require(path.join(runtime,'playwright'));
const escape=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const json=x=>escape(JSON.stringify(x,null,2));
const style=`*{box-sizing:border-box}body{margin:0;font-family:'Microsoft YaHei',sans-serif;color:#233249;background:#f4f7fc}.bar{height:64px;padding:10px 24px;display:flex;align-items:center;justify-content:space-between;background:#fff;border-bottom:1px solid #cdd8e7}.bar strong{font-size:17px}.bar small{display:block;font-size:11px;color:#6a7c94;margin-top:4px}.pass{color:#117b68;background:#e3f5f0;padding:6px 16px;border-radius:18px;font-size:14px}iframe{display:block;width:100%;height:calc(100vh - 64px);border:0}.panel{background:white;border:1px solid #dde5ef;border-radius:8px;padding:22px;margin-bottom:16px}main{padding:24px 36px}h1{font-size:25px;margin:0 0 8px}h2{font-size:17px;margin:0 0 14px}p{color:#687b94;font-size:13px}pre{font:14px/1.6 Consolas,'Microsoft YaHei',monospace;white-space:pre-wrap;word-break:break-all;margin:0}.grid{display:grid;grid-template-columns:1fr 1fr;gap:20px}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;border-bottom:1px solid #dce5f0;padding:12px}th{background:#f5f8fc}svg{width:100%;height:160px}svg text{font-family:'Microsoft YaHei',sans-serif;font-size:17px;fill:#24416a}`;
function relationPage(c){
 const a=c.actual[0];return `<!doctype html><meta charset="utf-8"><style>${style}</style><main><p>智能地质导向知识图谱平台 / 关系抽取引擎 / 本次执行结果检查</p><h1>${escape(c.title)}</h1><p>实际调用 src/construction-core.js 的 kcRelations；输入为一条合成实体端点对。此页为单元结果检查页。</p><section class="panel"><svg viewBox="0 0 1120 160"><defs><marker id="a" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8" fill="#3674db"/></marker></defs><rect x="35" y="35" width="350" height="90" rx="12" fill="#edf4ff" stroke="#7ba7eb"/><rect x="735" y="35" width="350" height="90" rx="12" fill="#eaf7f3" stroke="#72b9a5"/><line x1="390" y1="80" x2="724" y2="80" stroke="#3674db" stroke-width="2" marker-end="url(#a)"/><text x="210" y="73" text-anchor="middle">主体 ${escape(a.value.subjectId)}</text><text x="210" y="100" text-anchor="middle">${escape(c.title.split('（')[1]?.split('→')[0]||'')}</text><text x="560" y="62" text-anchor="middle">${escape(a.typeName)} / ${escape(a.typeId)}</text><text x="910" y="73" text-anchor="middle">客体 ${escape(a.value.objectId)}</text><text x="910" y="100" text-anchor="middle">${escape(c.title.split('→')[1]?.replace('）','')||'')}</text></svg><table><tr><th>关系类型</th><th>预期关系数</th><th>实际关系数</th><th>方向</th><th>结果</th></tr><tr><td>${escape(a.typeId)}</td><td>1</td><td>${c.actual.length}</td><td>${escape(a.value.subjectId)} → ${escape(a.value.objectId)}</td><td>通过</td></tr></table></section><div class="grid"><section class="panel"><h2>主体输入</h2><pre>${json(c.input.subject)}</pre></section><section class="panel"><h2>客体输入</h2><pre>${json(c.input.object)}</pre></section></div><section class="panel"><h2>关系标识与原始证据</h2><pre>${json({id:a.id,typeId:a.typeId,sourceVersion:a.evidence.versionId,row:a.evidence.row,line:a.evidence.line,depthType:a.evidence.depthType,datum:a.evidence.datum})}</pre></section></main>`;
}
let upstreamPort=0,current;
const outer=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1:5191');
 if(url.pathname==='/capture'){
  const route=current.group===1?'construction':current.group===2?'relation':current.group===3&&Number(current.id.slice(-2))<=8?'home':current.group===3?'graph':current.group===4?'reasoning':current.group===5?'integration':'reasoning';
  const src=route==='relation'?'/relation':'/#/'+route;
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(`<!doctype html><meta charset="utf-8"><title>${escape(current.id)} ${escape(current.title)}</title><style>${style}</style><header class="bar"><div><strong>${escape(current.id)}　${escape(current.title)}</strong><small>本次测试执行截图 · ${escape(current.groupName)} · 数据 ${escape(current.dataFile)} · ${escape(current.time)}</small></div><b class="pass">本组校验通过</b></header><iframe id="business" src="${src}"></iframe>`);return;
 }
 if(url.pathname==='/relation'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(relationPage(current));return;}
 const p=http.request({hostname:'127.0.0.1',port:upstreamPort,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
 p.on('error',e=>{if(!res.headersSent)res.writeHead(502);res.end(e.message);});req.pipe(p);
});
await new Promise(r=>outer.listen(5191,'127.0.0.1',r));
const browser=await chromium.launch({channel:'chrome',headless:true});
const records=[];
const selected=process.argv.find(x=>x.startsWith('--case='))?.slice(7);
const resume=process.argv.includes('--resume');
if(resume)records.push(...JSON.parse(await fs.readFile(path.join(out,'screenshots','capture-manifest.json'),'utf8')));
const recapture=process.argv.find(x=>x.startsWith('--recapture='))?.slice(12);
if(recapture){const i=records.findIndex(r=>r.id===recapture);if(i>=0)records.splice(i,1);}
const cases=selected?summary.cases.filter(c=>c.id===selected):summary.cases.filter(c=>!records.some(r=>r.id===c.id));
const directory=path.join(out,'work','capture-instance');await fs.mkdir(path.join(directory,'ingestion','files'),{recursive:true});
for(const s of summary.sources)await fs.writeFile(path.join(directory,'ingestion','files',s.fileId+'.bin'),s.text,'utf8');
let app;
try{
 for(const c of cases){
  current=c;const db=JSON.parse(await fs.readFile(path.join(out,'work','snapshots',c.id+'.json'),'utf8'));
  await fs.writeFile(path.join(directory,'platform.json'),JSON.stringify({db,passwords:Object.fromEntries(db.users.map(u=>[u.id,passwordHash('GeoDemo!2026')]))}));
  app=await createApp({root,dataFile:path.join(directory,'platform.json'),labelBackupRoot:path.join(out,'work','capture-backups')});await new Promise(r=>app.listen(0,'127.0.0.1',r));upstreamPort=app.address().port;
  const context=await browser.newContext({viewport:{width:1440,height:850},deviceScaleFactor:1,locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  const auth=await context.request.post('http://127.0.0.1:5191/api/auth/login',{data:{account:'admin',password:'GeoDemo!2026'}});assert.equal(auth.status(),200);
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:5191/capture',{waitUntil:'networkidle'});
  const frame=page.frames().find(f=>f.parentFrame());assert.ok(frame);
  if(c.group===1){
   await frame.locator(`[data-kc="select"][data-id="${c.actual.taskId}"]`).waitFor();
   await frame.locator(`[data-kc="select"][data-id="${c.actual.taskId}"]`).click();
   await frame.locator('[data-kc="tab"][data-id="structured"]').click();
   await frame.getByText('原表与抽取结果对照',{exact:true}).waitFor();
   await frame.locator('.kc-structured').scrollIntoViewIfNeeded();
   assert.ok((await frame.locator('.kc-structured').innerText()).includes(c.id+'.csv'));
  }else if(c.group===2){await frame.getByRole('heading',{name:c.title,exact:true}).waitFor();}
  else if(c.group===3&&c.actual.runId){
   await frame.locator('[data-action="home-tab"][data-tab="history"]').click();
   await frame.locator(`[data-action="run-detail"][data-run="${c.actual.runId}"]`).click();
   await frame.locator('dialog[open]').waitFor();assert.ok((await frame.locator('dialog[open]').innerText()).includes(c.actual.title));
  }else if(c.id==='KG-3-09'){
   await frame.locator('#gm-filter').waitFor();await frame.locator('#gm-filter [name="text"]').click();await page.waitForLoadState('networkidle');await frame.locator('#gm-filter [name="type"]').selectOption('stratum');await page.waitForLoadState('networkidle');
   await frame.locator('#gm-filter [name="text"]').fill(c.input.keyword);const search=page.waitForResponse(r=>r.url().includes('/api/retrieval/search'));await frame.locator('#gm-filter button[type="submit"],#gm-filter button.primary').first().click();const response=await search;assert.equal(response.status(),200);const actual=await response.json();assert.equal(actual.conditions.keyword,c.input.keyword);assert.equal(actual.directHits.length,c.actual.directHits.length);
   await frame.locator('[data-rt-output="graph:browse"].rt-workflow').waitFor();await frame.locator('[data-rt-output="graph:browse"] .rt-fragments').scrollIntoViewIfNeeded();
  }else if(c.id==='KG-3-10'){
   await frame.locator('[data-gm="tab"][data-id="paths"]').waitFor();await frame.locator('[data-gm="tab"][data-id="paths"]').click();
   const p=c.actual.paths[0];await frame.locator('#gm-paths [name="start"]').selectOption(p.nodes[0]);await frame.locator('#gm-paths [name="end"]').selectOption(p.nodes.at(-1));
   await frame.locator('#gm-paths button.primary').click();
   try{await frame.getByRole('heading',{name:/查询路径 ·/}).waitFor({timeout:5000});await frame.getByRole('heading',{name:/查询路径 ·/}).scrollIntoViewIfNeeded();}
   catch(e){await page.screenshot({path:path.join(out,'work','paths-debug.png')});await fs.writeFile(path.join(out,'work','paths-debug.txt'),await frame.locator('body').innerText());throw e;}
  }else if(c.group===4){
   await frame.locator(`[data-action="joint-detail"][data-analysis="${c.actual.id}"]`).waitFor();
   await frame.locator(`[data-action="joint-detail"][data-analysis="${c.actual.id}"]`).click();await frame.locator('dialog[open]').waitFor();
   assert.ok((await frame.locator('dialog[open]').innerText()).includes(c.actual.result.conclusion.title));
  }else if(c.group===5){
   await frame.locator('[data-action="integration-tab"][data-tab="stability"]').waitFor();
   if(c.actual.chain){await frame.locator('[data-action="integration-tab"][data-tab="tools"]').click();await frame.locator(`[data-action="integration-chain-detail"][data-chain="${c.actual.chain.id}"]`).click();}
   else{await frame.locator('[data-action="integration-tab"][data-tab="stability"]').click();await frame.locator(`[data-action="integration-request-detail"][data-request="${c.actual.request.id}"]`).click();}
   await frame.locator('dialog[open]').waitFor();
  }else if(c.group===6){
   const response=page.waitForResponse(r=>r.url().includes('/api/regression?'));
   await frame.locator('[data-action="regression-open"]').click();const result=await response;
   try{assert.equal(result.status(),200);await frame.locator('[data-action="regression-tab"][data-tab="cases"]').waitFor({timeout:5000});}
   catch(e){await page.screenshot({path:path.join(out,'work','regression-debug.png')});await fs.writeFile(path.join(out,'work','regression-debug.txt'),JSON.stringify({errors,response:await result.text(),body:await frame.locator('body').innerText()},null,2));throw e;}
   const tab=c.id==='KG-6-02'?'review':c.id==='KG-6-03'||c.id==='KG-6-05'?'issues':c.id==='KG-6-04'?'regressions':'cases';
   await frame.locator(`[data-action="regression-tab"][data-tab="${tab}"]`).click();
   await frame.locator('.regression-tabs').scrollIntoViewIfNeeded();
   if(c.id==='KG-6-04')await frame.getByRole('heading',{name:'回归记录',exact:false}).last().scrollIntoViewIfNeeded();
  }
  await page.evaluate(()=>document.fonts.ready);
  const screenshot='screenshots/'+c.id+'.png';await page.screenshot({path:path.join(out,screenshot),animations:'disabled'});
  const rec={id:c.id,screenshot,url:page.url(),frameUrl:frame.url(),capturedAt:new Date().toISOString(),browser:browser.version(),pageErrors:errors,sha256:createHash('sha256').update(await fs.readFile(path.join(out,screenshot))).digest('hex'),kind:c.group===2?'关系引擎实际结果检查页':'项目业务页面'};
  assert.deepEqual(errors,[]);records.push(rec);await fs.writeFile(path.join(out,'screenshots','capture-manifest.json'),JSON.stringify(records,null,2));
  console.log(c.id+' captured '+rec.kind);await context.close();await new Promise(r=>app.close(r));app=null;
 }
}finally{if(app)await new Promise(r=>app.close(r));await browser.close();await new Promise(r=>outer.close(r));}
if(!selected){assert.equal(records.length,45);assert.equal(new Set(records.map(r=>r.sha256)).size,45);}
console.log('CAPTURED '+records.length);
