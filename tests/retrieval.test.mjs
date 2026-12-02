import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import {EventEmitter} from 'node:events';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {makeDatabase,mutate} from '../src/access-model.js';
import {ingRecordUpload,ingSetParsed,ingMutation} from '../src/ingestion-model.js';
import {ingParse} from '../src/ingestion-core.js';
import {ontoEnsure,ontoMutation} from '../src/ontology-model.js';
import {kcEnsure,kcMutation,kcDetail,kcAdvance} from '../src/construction-model.js';
import {gmEnsure,gmVersion,gmDashboard,gmQuery,gmMutation,gmRetrievalCoverage} from '../src/graph-model.js';
import {gmTypes,gmAlgorithms} from '../src/graph-core.js';
import {retrieve,createRetrieval,normalizeQuery} from '../server/retrieval.mjs';
import {createModelService,modelRequest,validateEndpoint,publicAddress,validateAnalysis,modelInput} from '../server/retrieval-model.mjs';
import {createApp} from '../server/app.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
function fixture(){
  const db=makeDatabase(),admin=db.users[0];kcEnsure(db);ontoEnsure(db);gmEnsure(db);
  let ontology=ontoMutation(db,admin,'create',{projectId:'p1',templateId:'geosteering'});
  for(const action of ['submit','approve','publish'])ontology=ontoMutation(db,admin,action,{projectId:'p1',versionId:ontology.id,expectedRevision:ontology.revision,note:'隔离验收',confirmImpact:true});
  function publish(wellId,code,thickness,depthType='MD'){
    const text=`井名,层位,顶深,底深,厚度,深度单位,深度类型,参考基准,岩性\n${code},长 8₁,100,${100+thickness},${thickness},m,${depthType},KB,砂岩\n`;
    const upload=ingRecordUpload(db,admin,{projectId:'p1',wellId,objectType:'stratum',name:`${code}-验收.csv`,hash:`rt-${db.sequence}`,fileId:`rt-file-${wellId}`,size:Buffer.byteLength(text),encoding:'utf-8'});
    ingSetParsed(db,upload.jobId,ingParse(text,'csv'));const source={assetId:upload.assetId,versionId:upload.versionId};const quality=ingMutation(db,admin,'validate',source);assert.equal(quality.status,'通过',JSON.stringify(quality));const h=ingMutation(db,admin,'handoff',source);
    let task=kcMutation(db,admin,'create',{projectId:'p1',handoffIds:[h.id],ontologyVersionId:ontology.id});for(let i=0;i<7;i++)kcAdvance(db,admin,task.id);task=kcDetail(db,admin,'p1',task.id);
    for(const c of task.candidates){kcMutation(db,admin,'review',{projectId:'p1',taskId:task.id,expectedRevision:task.revision,candidateId:c.id,candidateRevision:c.revision,decision:'accept',note:'对照隔离原件'});task=kcDetail(db,admin,'p1',task.id);}
    const publication=kcMutation(db,admin,'publish',{projectId:'p1',taskId:task.id,expectedRevision:task.revision});return {...upload,publication,text};
  }
  const a=publish('w1','JH-01',9),b=publish('w2','JH-02',11);
  const q={projectId:'p1',dataset:'published',wellIds:['w1','w2'],objectTypes:['stratum'],hops:1,limit:50,question:'两口井验收层A厚度差多少？'};
  return {db,admin,a,b,q,publish};
}
function validOutput(r){const c=(r.comparisons||r.computed).find(c=>c.comparable);return {found:[],connections:[],facts:[{text:`实际厚度 ${c.values[0]} m 与 ${c.values[1]} m，绝对差 ${c.difference} m。`,nodeIds:c.nodeIds,evidenceIds:c.evidenceIds,edgeIds:[]}],uncertainties:[{text:'局部关系不能确认因果及风险。',nodeIds:[],evidenceIds:[],edgeIds:[]}],checks:[]};}
async function route(service,user,pathname,body){let response;await service.handle({req:{method:'POST'},url:new URL('http://localhost/api/retrieval/'+pathname),user,body,send:(_status,data)=>response=data});return response;}

test('共享正式检索来自逐项审核发布资料，9/11 米与差值 2 米可追溯，条件相同结果一致',()=>{
  const {db,admin,q,a,b}=fixture(),r=retrieve(db,admin,q);assert.equal(r.directHits.length,2);assert.equal(r.comparisons.length,1);assert.deepEqual(r.comparisons[0].values.slice().sort((a,b)=>a-b),[9,11]);assert.equal(r.comparisons[0].difference,2);
  assert.ok(r.nodes.length>2);assert.ok(r.edges.some(e=>!e.computed));assert.ok(r.edges.some(e=>e.computed));assert.ok(r.evidence.every(e=>[a.versionId,b.versionId].includes(e.versionId)&&e.originalVersionId&&e.row===1&&e.line===2));assert.deepEqual(retrieve(db,admin,q),r);
  const one=retrieve(db,admin,{...q,wellIds:['w1'],hops:0});assert.equal(one.nodes.length,1);assert.equal(one.comparisons.length,0);assert.notEqual(one.fingerprint,r.fingerprint);
  assert.equal(retrieve(db,admin,{...q,keyword:'不存在'}).nodes.length,0);assert.equal(retrieve(db,admin,{...q,relationTypes:['intersects']}).directHits.length,2);
  const depth=retrieve(db,admin,{...q,minDepth:101,maxDepth:105,depthType:'MD',datum:'KB'});assert.equal(depth.directHits.length,2);assert.throws(()=>normalizeQuery({...q,minDepth:10}),/基准/);
  db.assets.find(x=>x.id===a.assetId).demo=true;assert.ok(retrieve(db,admin,q).nodes.every(n=>n.assetId!==a.assetId));
});
test('权限先过滤，受限井／资料／字段不能进入图、证据、排序和模型输入；基准不一致不计算',()=>{
  const f=fixture(),{db,admin,q}=f;const expert=db.users[2];mutate(db,admin,'grants',{userId:expert.id,projectId:'p1',resourceType:'document',resourceId:f.b.assetId,actions:[],hiddenFields:[]});
  const r=retrieve(db,expert,q);assert.equal(r.directHits.length,1);assert.ok(!JSON.stringify(modelInput(r)).includes(f.b.assetId));assert.equal(r.comparisons.length,0);
  assert.throws(()=>retrieve(db,db.users[3],q));const reader=retrieve(db,db.users[3],{...q,wellIds:['w1']});assert.equal(reader.nodes.length,0);
  for(const n of db.construction.facts.filter(n=>n.assetId===f.b.assetId)){n.value.depthType='TVD';n.evidence.depthType='TVD';}
  const incomparable=retrieve(db,admin,q);assert.equal(incomparable.comparisons[0].comparable,false);assert.equal(incomparable.comparisons[0].difference,undefined);
});
test('截断、缺失、未发布和示例隔离明确返回',()=>{
  const {db,admin,q}=fixture();const small=retrieve(db,admin,{...q,limit:1});assert.equal(small.truncated,true);assert.equal(small.nodes.length,1);
  delete db.construction.facts.find(n=>n.typeId==='stratum').value.thickness;assert.ok(retrieve(db,admin,q).missing.some(s=>s.includes('thickness')));
  for(const a of db.assets)a.demo=true;assert.equal(retrieve(db,admin,q).nodes.length,0);assert.match(retrieve(db,admin,q).summary,/无检索证据/);
  const fresh=makeDatabase();gmEnsure(fresh);assert.equal(retrieve(fresh,fresh.users[0],{projectId:'p1'}).nodes.length,0);
});

test('空结果区分项目无知识、选错井、条件无命中和未选片段，并返回可用井',()=>{
  const {db,admin,q}=fixture();
  const wrongWell=retrieve(db,admin,{...q,wellIds:['w3']});
  assert.equal(wrongWell.diagnostics.code,'no-knowledge-in-selected-wells');assert.equal(wrongWell.diagnostics.counts.selectedWellNodes,0);assert.ok(wrongWell.diagnostics.counts.authorizedProjectNodes>0);assert.deepEqual(wrongWell.diagnostics.availableWells.map(w=>w.id),['w1','w2']);assert.match(wrongWell.summary,/JH-01/);
  const wrongLayer=retrieve(db,admin,{...q,layer:'不存在的层位'});assert.equal(wrongLayer.diagnostics.code,'conditions-no-match');assert.deepEqual(wrongLayer.diagnostics.availableLayers,['长 8₁']);assert.ok(wrongLayer.diagnostics.availableObjectTypes.includes('stratum'));
  const unselected=retrieve(db,admin,{...q,selectionNodeIds:[]});assert.equal(unselected.diagnostics.code,'no-selected-objects');
  const fresh=makeDatabase(),empty=retrieve(fresh,fresh.users[0],{projectId:'p1'});assert.equal(empty.diagnostics.code,'no-authorized-knowledge');assert.match(empty.summary,/不等于知识已审核发布/);
});

test('可检索数量和无结果诊断只统计授权知识，受限井、资料和字段不泄露',()=>{
  const {db,admin,q,b}=fixture();let coverage=gmRetrievalCoverage(db,admin,'p1');assert.equal(coverage.published.nodeCount,8);assert.equal(coverage.published.wells.find(w=>w.id==='w3').nodeCount,0);assert.ok(coverage.demo.nodeCount>0);
  const expert=db.users[2];mutate(db,admin,'grants',{userId:expert.id,projectId:'p1',resourceType:'document',resourceId:b.assetId,actions:[],hiddenFields:[]});coverage=gmRetrievalCoverage(db,expert,'p1');assert.equal(coverage.published.nodeCount,4);assert.equal(coverage.published.wells.find(w=>w.id==='w2').nodeCount,0);assert.deepEqual(coverage.published.wells.find(w=>w.id==='w2').layers,[]);
  const reader=db.users[3];coverage=gmRetrievalCoverage(db,reader,'p1');assert.equal(coverage.published.nodeCount,0);assert.deepEqual(coverage.published.wells.map(w=>w.id),['w1']);
  const denied=retrieve(db,reader,{...q,wellIds:['w1']});assert.equal(denied.diagnostics.counts.authorizedProjectNodes,0);assert.deepEqual(denied.diagnostics.availableWells,[]);assert.deepEqual(denied.diagnostics.availableLayers,[]);
});

test('空结果界面显示具体原因，快捷选择可用井会显式清除筛选并保留数据范围',async()=>{
  const f=fixture(),requests=[];let base={...f.q,wellIds:['w3'],layer:'不存在的层位'},selectedWell='';
  const api=async(url,body)=>{requests.push({url,body});if(url.startsWith('/retrieval/status'))return {configured:false,canConfigure:true,coverage:gmRetrievalCoverage(f.db,f.admin,'p1')};return {...retrieve(f.db,f.admin,body),queryId:'diagnostic-query'};};
  const source=(await fs.readFile(path.join(root,'src/retrieval.js'),'utf8')).replace(/^import .+;\r?\n/gm,'').replace(/^export /gm,'');
  const context=vm.createContext({api,gmTypes,offlineMode:false,URLSearchParams,document:{querySelectorAll:()=>[]},getBase:()=>base,useWell:id=>{selectedWell=id;base={wellIds:[id],scenario:'strata',targetWellId:id,layer:''};return 'hybrid:strata';}});
  vm.runInContext(source,context);vm.runInContext(`var ui=createRetrievalUI({getContext:()=>({projectId:'p1'}),getQuery:()=>getBase(),onUseWell:id=>useWell(id),repaint(){},toast(){},modal(){},go(){}});`,context);
  await vm.runInContext('ui.load()',context);assert.match(vm.runInContext('ui.fields("hybrid:strata",{hybrid:true})',context),/JH-01（4）/);
  await vm.runInContext('ui.search("hybrid:strata")',context);const html=vm.runInContext('ui.resultHtml("hybrid:strata")',context);assert.match(html,/为什么没有结果/);assert.match(html,/所选井 JH-03/);assert.match(html,/查询 JH-01（清空其他筛选）/);
  vm.runInContext('ui.preferences("hybrid:strata").keyword="旧关键词";ui.preferences("hybrid:strata").objectType="log";',context);
  await vm.runInContext('ui.click({target:{closest:()=>({dataset:{rt:"use-well",key:"hybrid:strata",id:"w1"}})}})',context);assert.equal(selectedWell,'w1');const last=requests.at(-1).body;assert.equal(last.dataset,'published');assert.equal(last.keyword,'');assert.deepEqual(Array.from(last.objectTypes),[]);assert.equal(last.layer,'');assert.deepEqual(Array.from(last.wellIds),['w1']);assert.match(vm.runInContext('ui.resultHtml("hybrid:strata")',context),/长 8₁ · 9 m/);
});
test('后端拒绝伪造、越界、不相符的引用及无依据关系结论',()=>{
  const {db,admin,q}=fixture(),r=retrieve(db,admin,q),output=validOutput(r);assert.ok(validateAnalysis(output,r).facts.length);
  assert.throws(()=>validateAnalysis({...output,facts:[{...output.facts[0],evidenceIds:['fake']}]},r),/之外/);
  assert.throws(()=>validateAnalysis({...output,facts:[{...output.facts[0],evidenceIds:[output.facts[0].evidenceIds[0]]}]},r),/不一致/);
  assert.throws(()=>validateAnalysis({...output,connections:[output.facts[0]]},r),/关系引用/);
  assert.throws(()=>validateAnalysis({facts:[]},r),/结构/);
});
test('旧查询按身份、问题、图版本及权限重验；无证据和关闭模型时零模型请求',async()=>{
  const {db,admin,q}=fixture();let calls=0;const service=createRetrieval({getDb:()=>db,model:{status:()=>({}),analyze:async r=>{calls++;return {status:'succeeded',sections:validOutput(r)};}}});
  const r=await route(service,admin,'search',q);assert.equal(calls,0);
  await assert.rejects(()=>route(service,admin,'analyze',{queryId:r.queryId,question:'另一问题',confirmed:true}),/问题已变化/);
  const empty=await route(service,admin,'search',{...q,keyword:'无结果'});assert.equal((await route(service,admin,'analyze',{queryId:empty.queryId,question:q.question,confirmed:true})).status,'no-evidence');assert.equal(calls,0);
  assert.equal((await route(service,admin,'analyze',{queryId:r.queryId,question:q.question,confirmed:true})).status,'succeeded');assert.equal(calls,1);
  await assert.rejects(()=>route(service,db.users[1],'validate',{queryId:r.queryId}),/失效/);
  db.grants.push({id:'changed',userId:admin.id});await assert.rejects(()=>route(service,admin,'validate',{queryId:r.queryId}),/权限已变化/);
  const updated=await route(service,admin,'search',q);gmVersion(db,'p1','验收变更','test');await assert.rejects(()=>route(service,admin,'analyze',{queryId:updated.queryId,question:q.question,confirmed:true}),/图版本/);
});
test('SSRF 拒绝内部地址、非白名单、重绑定、非HTTPS、凭据及非443端口',async()=>{
  for(const ip of ['127.0.0.1','10.1.1.1','169.254.169.254','172.16.1.1','192.168.0.1','100.64.0.1','::1','::ffff:127.0.0.1','fc00::1','2002:7f00:1::'])assert.equal(publicAddress(ip),false,ip);
  const allowed=['api.example.com'],lookup=async()=>[{address:'8.8.8.8',family:4}];
  assert.ok(await validateEndpoint('https://api.example.com/v1',allowed,lookup));
  for(const url of ['http://api.example.com/v1','https://127.0.0.1/v1','https://evil.com','https://key@api.example.com','https://api.example.com:8443','https://api.example.com/v1?target=local'])await assert.rejects(()=>validateEndpoint(url,allowed,lookup));
  await assert.rejects(()=>validateEndpoint('https://api.example.com/v1',allowed,async()=>[{address:'8.8.8.8',family:4},{address:'127.0.0.1',family:4}]),/内部/);
});
test('生产 HTTPS 适配器固定已校验 DNS、禁止重定向，发送真实协议及超时取消',async t=>{
  t.mock.method(dns,'lookup',async()=>[{address:'8.8.8.8',family:4}]);let status=200,hang=false,captured;
  t.mock.method(https,'request',(url,options,onResponse)=>{
    captured={url:String(url),options};const req=new EventEmitter();req.destroy=e=>req.emit('error',e);req.end=bytes=>{captured.payload=JSON.parse(bytes.toString());if(hang)return;queueMicrotask(()=>{const res=new EventEmitter();res.statusCode=status;res.resume=()=>{};onResponse(res);if(status===200){res.emit('data',Buffer.from(JSON.stringify({choices:[{message:{content:'{"ok":true}'}}]})));res.emit('end');}});};return req;
  });
  const config={address:'https://api.example.com/v1',model:'protocol-test',apiKey:'unit-secret'},options={allowedHosts:['api.example.com'],timeoutMs:10};
  assert.deepEqual(await modelRequest(config,[{role:'user',content:'test'}],options),{ok:true});assert.equal(captured.url,'https://api.example.com/v1/chat/completions');assert.equal(captured.payload.stream,false);assert.equal(captured.options.headers.Authorization,'Bearer unit-secret');
  captured.options.lookup('api.example.com',{},(_error,address,family)=>{assert.equal(address,'8.8.8.8');assert.equal(family,4);});
  status=302;await assert.rejects(()=>modelRequest(config,[],options),e=>e.safeMessage.includes('302'));hang=true;await assert.rejects(()=>modelRequest(config,[],options),e=>e.safeMessage.includes('超时'));t.mock.restoreAll();
});

test('真实HTTP隔离服务验证后端配置、请求链、错误Key、超时及失败保留检索；不代表外部模型验收',async()=>{
  const f=fixture(),dir=await fs.mkdtemp(path.join(root,'tests','.retrieval-'));let server,upstream;let requests=0,mode='success';const received=[];
  try{
    upstream=http.createServer(async(req,res)=>{requests++;const chunks=[];for await(const c of req)chunks.push(c);const input=JSON.parse(Buffer.concat(chunks));received.push(input);if(req.headers.authorization!=='Bearer test-key'){res.writeHead(401);res.end('{}');return;}if(mode==='timeout'){setTimeout(()=>{if(!res.destroyed)res.end('{}');},80);return;}const result=input.messages.at(-1).content==='Connection test.'?{ok:true}:validOutput(JSON.parse(input.messages.at(-1).content));res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));});
    await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
    // Test-only transport uses a real loopback HTTP endpoint. Production always uses validated, pinned HTTPS.
    const transport=async(config,messages)=>{let response;try{response=await fetch(`http://127.0.0.1:${upstream.address().port}/v1/chat/completions`,{method:'POST',headers:{Authorization:'Bearer '+config.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:config.model,messages}),signal:AbortSignal.timeout(35)});}catch{throw Object.assign(Error(),{safeMessage:'请求超时。'});}if(!response.ok)throw Object.assign(Error(),{safeMessage:`HTTP ${response.status}`});return JSON.parse((await response.json()).choices[0].message.content);};
    const dataFile=path.join(dir,'db.json');await fs.writeFile(dataFile,JSON.stringify({db:f.db,passwords:{}}));
    // Set a real hash for the existing fixture identity without persisting a plaintext password.
    const {passwordHash}=await import('../server/app.mjs');await fs.writeFile(dataFile,JSON.stringify({db:f.db,passwords:{u1:passwordHash('GeoDemo!2026'),u2:passwordHash('GeoDemo!2026')}}));
    const modelOptions={transport,endpointValidator:async()=>({})};server=await createApp({root,dataFile,modelOptions});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${server.address().port}`;
    let auth={};async function call(endpoint,body){const response=await fetch(base+'/api'+endpoint,{method:body===undefined?'GET':'POST',headers:{...auth,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});const data=await response.json();return {status:response.status,data,cookie:response.headers.get('set-cookie')?.split(';')[0]};}
    const login=await call('/auth/login',{account:'admin',password:'GeoDemo!2026'});auth={Cookie:login.cookie,'X-CSRF-Token':login.data.csrf};
    const available=(await call('/retrieval/status?projectId=p1')).data;assert.equal(available.coverage.published.nodeCount,8);assert.equal(available.coverage.published.wells.find(w=>w.id==='w3').nodeCount,0);assert.equal(requests,0);
    let r=(await call('/retrieval/search',f.q)).data;assert.equal(requests,0);assert.equal(r.comparisons[0].difference,2);
    const analyze=()=>call('/retrieval/analyze',{queryId:r.queryId,question:f.q.question,confirmed:true});assert.equal((await analyze()).data.status,'failed');assert.equal(requests,0);
    const settings={address:'https://api.example.com/v1',apiKey:'test-key',model:'isolated-http-test'};const saved=(await call('/retrieval/model/save',settings)).data;assert.equal(saved.configured,true);assert.ok(!JSON.stringify(saved).includes('test-key'));assert.equal(saved.mask,'••••••••');
    assert.equal((await call('/retrieval/model/test',{})).data.status,'connected');const analysis=(await analyze()).data;assert.equal(analysis.status,'succeeded');assert.equal(requests,2);const input=JSON.parse(received.at(-1).messages.at(-1).content);assert.equal(input.queryId,r.queryId);assert.equal(input.computed[0].difference,2);assert.deepEqual(analysis.sections.facts[0].nodeIds,input.computed[0].nodeIds);
    const record=(await call('/retrieval/record',{queryId:r.queryId})).data;assert.equal(record.computed[0].difference,2);assert.ok(!JSON.stringify(record).includes('test-key'));assert.ok(!JSON.stringify(record).includes('JH-01'));assert.ok(record.analysisReferences.facts[0].nodeIds.every(id=>record.computed[0].nodeIds.includes(id)));
    if(process.env.KG_RETRIEVAL_RECORD_FILE)await fs.writeFile(process.env.KG_RETRIEVAL_RECORD_FILE,JSON.stringify({validationKind:'isolated-real-HTTP-test-service',externalModelValidated:false,...record},null,2)+'\n');
    assert.ok(!(await fs.readFile(path.join(dir,'model-private','retrieval-model.enc'),'utf8')).includes('test-key'));
    await call('/retrieval/model/save',{...settings,apiKey:'wrong'});assert.equal((await call('/retrieval/model/test',{})).data.status,'failed');assert.equal((await analyze()).data.status,'failed');assert.equal(r.comparisons[0].difference,2);
    await call('/retrieval/model/save',settings);mode='timeout';assert.match((await analyze()).data.message,/超时/);mode='success';
    const engineer=await call('/auth/login',{account:'engineer',password:'GeoDemo!2026'});auth={Cookie:engineer.cookie,'X-CSRF-Token':engineer.data.csrf};assert.equal((await call('/retrieval/model')).status,403);const again=await call('/auth/login',{account:'admin',password:'GeoDemo!2026'});auth={Cookie:again.cookie,'X-CSRF-Token':again.data.csrf};
    await call('/retrieval/model/clear',{});assert.equal((await call('/retrieval/model')).data.configured,false);
    assert.equal((await call('/retrieval/search',{...f.q,keyword:'无结果'})).data.nodes.length,0);
  }finally{if(server?.listening)await new Promise(resolve=>server.close(resolve));if(upstream?.listening)await new Promise(resolve=>upstream.close(resolve));assert.ok(path.resolve(dir).startsWith(path.join(root,'tests')+path.sep));await fs.rm(dir,{recursive:true,force:true});}
});

test('各图谱业务操作使用自身条件生成局部图谱及程序结果，而非追加通用查询',()=>{
  const {db,admin,q}=fixture(),view=gmDashboard(db,admin,'p1'),from=view.nodes.find(n=>n.typeId==='stratum'),to=view.nodes.find(n=>n.wellId===from.wellId&&n.typeId==='well');
  const paths=retrieve(db,admin,{...q,objectTypes:[],hops:0,operation:{action:'paths',input:{start:from.id,end:to.id,maxHops:3,directed:false,relation:'all'}}});
  assert.ok(paths.operationResult.paths.length);assert.ok(paths.nodes.every(n=>paths.operationResult.paths.some(p=>p.nodes.includes(n.id))));assert.ok(paths.edges.every(e=>paths.operationResult.edgeIds.includes(e.id)));
  const similar=retrieve(db,admin,{...q,objectTypes:[],hops:0,operation:{action:'similar',input:{targetWellId:'w1',weights:{layer:.4,curve:.35,engineering:.25}}}});assert.equal(similar.operationResult.rows.length,1);assert.equal(similar.operationResult.rows[0].wellId,'w2');assert.equal(similar.operationResult.rows[0].score,1);assert.ok(similar.operationResult.rows[0].evidenceIds.every(id=>similar.evidence.some(e=>e.id===id)));
  const algorithm=retrieve(db,admin,{...q,objectTypes:[],hops:0,operation:{action:'algorithm',input:{algorithm:'components',relation:'all',iterations:20}}});assert.ok(algorithm.operationResult.rows.length);assert.equal(algorithm.operationResult.rows.reduce((sum,row)=>sum+row.count,0),algorithm.nodes.length);
  assert.throws(()=>retrieve(db,db.users[3],{...q,wellIds:['w1'],objectTypes:[],operation:{action:'algorithm',input:{algorithm:'components'}}}),/无权/);
  const versions=db.graph.versions.filter(v=>v.projectId==='p1');const history=retrieve(db,admin,{projectId:'p1',hops:0,operation:{action:'history',input:{beforeId:versions[0].id,afterId:versions.at(-1).id}}});assert.ok(history.operationResult.rows.length);assert.ok(history.nodes.every(n=>history.operationResult.nodeIds.includes(n.id)));
});

test('地层对比结合真实计算与规则门槛，邻井缺失坐标不冒充距离，超出半径明确排除',()=>{
  const {db,admin,q,a,b}=fixture();let r=retrieve(db,admin,{...q,scenario:'strata',targetWellId:'w1',referenceWellId:'w2'});assert.equal(r.ruleEvaluations[0].status,'no_rule');assert.match(r.ruleEvaluations[0].title,/专家确认/);assert.ok(r.edges.some(e=>e.typeId==='comparable_stratum'&&e.computed));
  db.rule={...db.rule,status:'published',expertApproved:true,source:'隔离专家规则发布记录'};r=retrieve(db,admin,{...q,scenario:'strata',targetWellId:'w1',referenceWellId:'w2'});assert.equal(r.ruleEvaluations[0].difference,2);assert.equal(r.ruleEvaluations[0].status,'not_triggered');
  const neighbor={...q,scenario:'neighbor',targetWellId:'w1',objectTypes:[],operation:{action:'neighbor',input:{targetWellId:'w1',radius:3}}};r=retrieve(db,admin,neighbor);assert.equal(r.operationResult.rows[0].distance,null);assert.equal(r.operationResult.rows[0].withinRange,false);assert.match(r.operationResult.message,/缺少/);
  db.graph.spatial.push({id:'coord1',projectId:'p1',wellId:'w1',assetId:a.assetId,kind:'well',name:'目标坐标',x:0,y:0,crs:'local',frame:'TEST',source:'隔离登记坐标'},{id:'coord2',projectId:'p1',wellId:'w2',assetId:b.assetId,kind:'well',name:'参考坐标',x:1000,y:0,crs:'local',frame:'TEST',source:'隔离登记坐标'});
  r=retrieve(db,admin,neighbor);assert.equal(r.operationResult.rows[0].distance,1);assert.equal(r.operationResult.rows[0].withinRange,true);
  const spatial=retrieve(db,admin,{...q,objectTypes:[],hops:0,operation:{action:'spatial',input:{targetId:'coord1',radius:2000,crs:'local',frame:'TEST'}}});assert.equal(spatial.operationResult.rows[0].distance,1000);assert.ok(spatial.nodes.some(n=>n.wellId==='w2'));
  db.graph.spatial[1].x=4000;r=retrieve(db,admin,neighbor);assert.equal(r.operationResult.rows.length,0);assert.equal(r.operationResult.excluded.length,1);assert.ok(r.nodes.every(n=>n.wellId==='w1'));
});

test('勾选片段由后端生成固定子查询，禁止越界，分析输入仅含所选对象及程序值',async()=>{
  const {db,admin,q}=fixture();const service=createRetrieval({getDb:()=>db,model:{status:()=>({configured:false})}}),r=await route(service,admin,'search',q),ids=r.nodes.filter(n=>n.wellId==='w1').map(n=>n.id);
  const selected=await route(service,admin,'select',{queryId:r.queryId,nodeIds:ids});assert.ok(selected.nodes.every(n=>n.wellId==='w1'));assert.equal(selected.comparisons.length,0);assert.equal(modelInput(selected).nodes.some(n=>n.wellId==='w2'),false);
  await assert.rejects(()=>route(service,admin,'select',{queryId:r.queryId,nodeIds:['made-up']}),/只能选择/);
  const empty=await route(service,admin,'select',{queryId:r.queryId,nodeIds:[]});assert.equal(empty.nodes.length,0);assert.equal(empty.evidence.length,0);
});

test('保留原场景及页签排版，片段选择、引用定位和模型自动／关闭模式共同工作',async()=>{
  const f=fixture(),calls=[],modelInputs=[];let dialog='',scrolls=0,configured=true;
  const service=createRetrieval({getDb:()=>f.db,model:{status:()=>({configured,model:'test-model'}),analyze:async r=>{modelInputs.push(modelInput(r));return {status:'succeeded',model:'test-model',sections:validOutput(r)};}}});
  const api=async(url,body)=>{calls.push(url);if(url.startsWith('/retrieval/status'))return {configured,model:'test-model',canConfigure:true};return route(service,f.admin,url.split('/').at(-1),body);};
  const source=(await fs.readFile(path.join(root,'src/retrieval.js'),'utf8')).replace(/^import .+;\r?\n/gm,'').replace(/^export /gm,'');
  const context=vm.createContext({api,offlineMode:false,gmTypes,URLSearchParams,document:{querySelectorAll:()=>[],getElementById:()=>({scrollIntoView(){scrolls++;}})},console});
  vm.runInContext(source,context);context.q=f.q;context.project='p1';context.capture=x=>{dialog=x;};
  vm.runInContext(`var ui=createRetrievalUI({getContext:()=>({projectId:project}),getQuery:()=>q,repaint(){},toast(){},modal:(title,html)=>capture(title+html),go(){}});`,context);
  await vm.runInContext('ui.load();',context);await vm.runInContext('ui.search("hybrid:strata")',context);assert.equal(modelInputs.length,0);
  let html=vm.runInContext('ui.resultHtml("hybrid:strata")',context);assert.match(html,/选择知识片段/);assert.match(html,/本次检索的关联图/);assert.match(html,/属性对比/);assert.match(html,/原始资料与证据/);assert.ok(!html.includes('id="rt-query"'));
  await vm.runInContext('ui.analyze("hybrid:strata")',context);assert.equal(modelInputs.length,1,vm.runInContext('ui.resultHtml("hybrid:strata")',context));assert.equal(modelInputs[0].computed[0].difference,2);
  context.eid=modelInputs[0].computed[0].evidenceIds[0];await vm.runInContext('ui.click({target:{closest:()=>({dataset:{rt:"cite",key:"hybrid:strata",id:eid}})}})',context);assert.match(dialog,/第 2 行/);assert.match(dialog,/原始证据/);assert.ok(scrolls>0);
  vm.runInContext('ui.input({target:{dataset:{rtField:"mode",key:"hybrid:strata"},value:"graph"}})',context);await vm.runInContext('ui.analyze("hybrid:strata")',context);assert.equal(modelInputs.length,1);assert.match(vm.runInContext('ui.resultHtml("hybrid:strata")',context),/未调用模型/);
  vm.runInContext('ui.input({target:{dataset:{rtGroup:"w2",key:"hybrid:strata"},checked:false}})',context);await vm.runInContext('ui.analyze("hybrid:strata")',context);assert.match(vm.runInContext('ui.resultHtml("hybrid:strata")',context),/已选 1 个片段/);assert.ok(!vm.runInContext('ui.resultHtml("hybrid:strata")',context).includes('绝对差值 2 m'));
  vm.runInContext('ui.input({target:{dataset:{rtField:"question",key:"hybrid:strata"},value:"新问题"}})',context);assert.match(vm.runInContext('ui.resultHtml("hybrid:strata")',context),/条件已更新/);
  context.project='p2';assert.ok(!vm.runInContext('ui.resultHtml("hybrid:strata")',context).includes('绝对差值 2 m'));
  const main=await fs.readFile(path.join(root,'src/main.js'),'utf8');assert.match(main,/if\(page==='graph'\) return graphUI.html\(\)/);assert.match(main,/if\(page==='retrieval'\) return retrievalHtml\(\)/);assert.ok(!main.includes('retrievalUI.html({management:true})+graphUI.html()'));
  context.inputState={scenario:'strata',wellId:'w1',retrievalLayer:'',retrievalTransferred:false};context.pageWells=[{id:'w1',name:'目标井'},{id:'w2',name:'参考井'}];
  html=vm.runInContext('renderHybridRetrieval({state:inputState,wells:pageWells,referenceWellId:"w2",heading:()=>"<h1>资料检索</h1>",scenarioSwitcher:()=>"场景选择",referenceField:()=>"<select id=reference-well></select>",icon:()=>"",ui})',context);assert.match(html,/场景选择/);assert.match(html,/analysis-well/);assert.match(html,/reference-well/);assert.match(html,/analysis-context/);
});

test('图谱页面在原检索页签内绑定结果图及分析，快照页保持原样',async()=>{
  const f=fixture(),requests=[],bindings=[];
  const source=(await fs.readFile(path.join(root,'src/graph.js'),'utf8')).replace(/^import .+;\r?\n/gm,'').replace(/^export /gm,'');
  const context=vm.createContext({api:async(url,body)=>{requests.push(url);if(url.startsWith('/graph?'))return gmDashboard(f.db,f.admin,'p1','published');return url.endsWith('/algorithm')?gmMutation(f.db,f.admin,'algorithm',body):gmQuery(f.db,f.admin,url.split('/').at(-1),body);},offlineMode:false,gmTypes,gmAlgorithms,URLSearchParams,FormData:class{constructor(form){this.values=form.values;}*[Symbol.iterator](){yield* Object.entries(this.values);}},document:{querySelector:()=>null},console});
  context.bind=(key,q)=>{bindings.push({key,q});};vm.runInContext(source,context);
  vm.runInContext(`var graph=createGraphUI({getContext:()=>({projectId:'p1',wellId:'w1',selectedType:'well',canGraph:true}),repaint(){},modal(){},toast(){},go(){},retrieval:{fields:key=>'<div data-test-options="'+key+'"></div>',resultHtml:key=>'<div data-test-result="'+key+'"></div>',search:async(key,q)=>bind(key,q),invalidate(){}}});`,context);
  await vm.runInContext('graph.load()',context);for(const [tab,form]of [['paths','paths'],['spatial','spatial'],['similar','similar'],['algorithms','algorithm'],['history','history']]){context.tab=tab;await vm.runInContext('graph.click({target:{closest:()=>({dataset:{gm:"tab",id:tab}})}})',context);const html=vm.runInContext('graph.html()',context);assert.ok(html.includes('id="gm-'+form+'"'));assert.ok(html.includes('data-test-options="graph:'+tab+'"'));assert.ok(html.includes('data-test-result="graph:'+tab+'"'));assert.ok(html.indexOf('gm-tabs')<html.indexOf('data-test-options'));}
  await vm.runInContext('graph.click({target:{closest:()=>({dataset:{gm:"tab",id:"snapshots"}})}})',context);assert.ok(!vm.runInContext('graph.html()',context).includes('data-test-result'));
  context.values={projectId:'p1',dataset:'published',targetWellId:'w1',layer:'0.4',curve:'0.35',engineering:'0.25'};
  await vm.runInContext('graph.submit({preventDefault(){},target:{id:"gm-similar",values}})',context);assert.equal(bindings.at(-1).key,'graph:similar');assert.deepEqual(JSON.parse(JSON.stringify(bindings.at(-1).q.operation.input.weights)),{layer:.4,curve:.35,engineering:.25});
  context.values={projectId:'p1',dataset:'published',algorithm:'components',relation:'all',wellId:'w1',nodeId:'',iterations:'20'};await vm.runInContext('graph.submit({preventDefault(){},target:{id:"gm-algorithm",values}})',context);assert.equal(bindings.at(-1).key,'graph:algorithms');assert.equal(bindings.at(-1).q.operation.action,'algorithm');assert.ok(requests.includes('/graph/algorithm'));
});
