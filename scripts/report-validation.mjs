// Reproducible, isolated first-draft acceptance data and evidence. No production data changes.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {makeDatabase,business} from '../src/access-model.js';
import {ingParse} from '../src/ingestion-core.js';
import {ingRecordUpload,ingSetParsed,ingMutation} from '../src/ingestion-model.js';
import {ontoEnsure,ontoMutation} from '../src/ontology-model.js';
import {kcEnsure,kcMutation,kcDetail,kcAdvance} from '../src/construction-model.js';
import {kcRelations,kcMetric} from '../src/construction-core.js';
import {gmEnsure,gmDashboard,gmQuery} from '../src/graph-model.js';
import {ontoTemplate} from '../src/ontology-core.js';
import {evaluateThicknessRule} from '../src/rules.js';
import {defaultRule} from '../src/data.js';
import {igMutation} from '../src/integration-model.js';
import {rgMutation} from '../src/regression-model.js';
import {retrieve} from '../server/retrieval.mjs';
import {passwordHash,createApp} from '../server/app.mjs';

const root=path.resolve(import.meta.dirname,'..');
const out=path.join(root,'output','test-report-v2-20261202');
for(const dir of ['data','evidence','work','screenshots'])await fs.mkdir(path.join(out,dir),{recursive:true});
await fs.mkdir(path.join(out,'work','snapshots'),{recursive:true});
const db=makeDatabase(), admin=db.users[0];ontoEnsure(db);kcEnsure(db);gmEnsure(db);
let ontology=ontoMutation(db,admin,'create',{projectId:'p1',templateId:'geosteering'});
for(const action of ['submit','approve','publish'])ontology=ontoMutation(db,admin,action,{projectId:'p1',versionId:ontology.id,expectedRevision:ontology.revision,note:'自动化测试本体，不代表专家签认',confirmImpact:true});
const groups=['专业资料知识抽取准确性','多类实体关系关联','知识图谱检索、规则关联及推理','联合推理及典型导向场景','接口联调及稳定性','典型井应用、人工校核及整改回归'];
const cases=[];const sources=[];
async function record(group,n,title,input,expected,steps,fn,scope='本地实现'){
 const id=`KG-${group}-${String(n).padStart(2,'0')}`,dataFile=`data/${id}.json`,evidenceFile=`evidence/${id}.json`;
 await fs.writeFile(path.join(out,dataFile),JSON.stringify({id,synthetic:true,input,expected},null,2));
 let actual,pass=true,error='';try{actual=await fn();}catch(e){pass=false;error=e.message;actual=e.actual??null;}
 const item={id,group,groupName:groups[group-1],title,input,expected,steps,scope,pass,error,actual,dataFile,evidenceFile,time:new Date().toISOString()};cases.push(item);
 await fs.writeFile(path.join(out,evidenceFile),JSON.stringify(item,null,2));
 await fs.writeFile(path.join(out,'work','snapshots',id+'.json'),JSON.stringify(db));
 return item;
}
async function publishRaw(id,objectType,text,expected){
 await fs.writeFile(path.join(out,'data',id+'.csv'),'\uFEFF'+text,'utf8');
 const fileId=id+'-raw',upload=ingRecordUpload(db,admin,{projectId:'p1',wellId:'w1',objectType,name:id+'.csv',hash:createHash('sha256').update(text).digest('hex'),fileId,size:Buffer.byteLength(text),encoding:'utf-8'});
 ingSetParsed(db,upload.jobId,ingParse(text,'csv'));const input={assetId:upload.assetId,versionId:upload.versionId};
 assert.equal(ingMutation(db,admin,'validate',input).status,'通过');const handoff=ingMutation(db,admin,'handoff',input);
 let task=kcMutation(db,admin,'create',{projectId:'p1',name:id+' '+objectType,handoffIds:[handoff.id],ontologyVersionId:ontology.id});
 for(let i=0;i<7;i++)kcAdvance(db,admin,task.id);task=kcDetail(db,admin,'p1',task.id);
 // Golden fields come from the authored input, never from an extraction snapshot.
 const extracted=task.candidates.find(c=>c.typeId===objectType);assert.ok(extracted);
 const actualFields={...extracted.value};
 if('lithologyEntity' in expected)actualFields.lithologyEntity=task.candidates.find(c=>c.typeId==='lithology')?.value.name;
 for(const [k,v]of Object.entries(expected))assert.deepEqual(actualFields[k],v);
 assert.equal(extracted.evidence.line,2);assert.equal(extracted.evidence.versionId,upload.versionId);
 const original=structuredClone(task);
 for(const c of task.candidates){kcMutation(db,admin,'review',{projectId:'p1',taskId:task.id,expectedRevision:task.revision,candidateId:c.id,candidateRevision:c.revision,decision:'accept',note:'自动化按合成输入核对，待真实专家复核'});task=kcDetail(db,admin,'p1',task.id);}
 const publication=kcMutation(db,admin,'publish',{projectId:'p1',taskId:task.id,expectedRevision:task.revision});
 sources.push({id,fileId,text,...upload,taskId:task.id});
 return {taskId:task.id,publicationId:publication.id,versionId:upload.versionId,expectedFields:expected,actualFields,entityCount:original.candidates.filter(c=>c.kind==='entity').length,relationCount:original.candidates.filter(c=>c.kind==='relation').length,evidence:extracted.evidence};
}
const strataHeader='井名,层位,顶深,底深,厚度,深度单位,深度类型,参考基准,岩性\n';
const extraction=[
 ['分层基本记录','stratum',strataHeader+'JH-01,长 8₁,3120,3128,8,m,MD,KB,砂岩\n',{layer:'长 8₁',top:3120,bottom:3128,thickness:8}],
 ['分层小数厚度','stratum',strataHeader+'JH-01,长 8₁,3130,3136.5,6.5,m,MD,KB,泥岩\n',{thickness:6.5,lithology:'泥岩'}],
 ['厚度缺省推导','stratum',strataHeader+'JH-01,长 8₁,3140,3149,,m,MD,KB,砂岩\n',{thickness:9}],
 ['英尺转换为米','stratum',strataHeader+'JH-01,长 8₁,10000,10010,10,ft,MD,KB,砂岩\n',{top:3048,bottom:3051.048,thickness:3.048}],
 ['岩性英文同义词','stratum',strataHeader+'JH-01,长 8₁,3160,3168,8,m,MD,KB,sandstone\n',{lithology:'sandstone',lithologyEntity:'砂岩'}],
 ...[['GR',82,'API'],['RT',12.5,'ohm.m'],['AC',268,'us/m']].map(([curve,value,unit])=>[curve+'测井值','log',`井名,井深,曲线名,曲线值,曲线单位,深度单位,深度类型,参考基准\nJH-01,3124,${curve},${value},${unit},m,MD,KB\n`,{depth:3124,curve:curve==='GR'?'自然伽马':curve,value,valueUnit:unit}]),
 ...[[45,120],[90,270]].map(([inclination,azimuth])=>['井轨迹 '+inclination+'°','trajectory',`井名,井深,井斜角,方位角,深度单位,深度类型,参考基准\nJH-01,3124,${inclination},${azimuth},m,MD,KB\n`,{depth:3124,inclination,azimuth}])
];
for(let i=0;i<10;i++){const [title,type,text,expected]=extraction[i];await record(1,i+1,title,{objectType:type,rawFile:`data/KG-1-${String(i+1).padStart(2,'0')}.csv`,record:text.trim().split('\n')[1]},expected,'导入一行原始数据→质量校验→七阶段抽取→按输入字段对照→校核发布',()=>publishRaw(`KG-1-${String(i+1).padStart(2,'0')}`,type,text,expected),'结构化CSV抽取；不外推为任意文档NER精度');}
// Independently authored relation endpoint pairs; all eight ontology relations are tested.
const values={well:{code:'JH-01'},interval:{well:'JH-01',top:3120,bottom:3128,datum:'KB',depthType:'MD'},stratum:{well:'JH-01',layer:'长 8₁',top:3120,bottom:3128,datum:'KB',depthType:'MD'},lithology:{name:'砂岩'},log:{well:'JH-01',depth:3124,curve:'GR',value:82,valueUnit:'API'},trajectory:{well:'JH-01',depth:3124,inclination:90,azimuth:270},model:{name:'测试模型A',version:'1.0',block:'测试区块'},instruction:{well:'JH-01',interval:'3120–3128 m',time:'2026-12-02T01:00:00Z',command:'保持井斜',basis:'合成记录'}};
const schema=ontoTemplate();
for(let i=0;i<schema.relations.length;i++){const r=schema.relations[i];await record(2,i+1,r.name+'（'+r.from+'→'+r.to+'）',{relation:r.id,subject:values[r.from],object:values[r.to]}, {relationType:r.id,count:1},'构造同源单条端点记录→执行实际关系抽取函数→核对关系类型、方向与数量',()=>{const candidates=[r.from,r.to].map((typeId,j)=>({id:'E'+j,kind:'entity',typeId,name:typeId,value:values[typeId],evidence:{versionId:'pair-'+i,row:1,line:2,well:'JH-01',depthType:'MD',datum:'KB'}}));const actual=kcRelations({id:'PAIR-'+i,schema:{...schema,relations:[r]},candidates});assert.equal(actual.length,1,`关系 ${r.id} 未生成预期的唯一关联；实际 ${actual.length} 条`);assert.equal(actual[0].typeId,r.id);return actual;},'关系引擎单记录测试；模型/指令端点为合成对象');}
const ruleInputs=[
 ['厚度差超限',{targetThickness:8,referenceThickness:11},'triggered'],
 ['厚度差未超限',{targetThickness:8,referenceThickness:9},'not_triggered'],
 ['阈值相等边界',{targetThickness:8,referenceThickness:10},'not_triggered'],
 ['参考厚度缺失',{targetThickness:8,referenceThickness:null},'insufficient'],
 ['层位未确认',{targetThickness:8,referenceThickness:11,aligned:false},'no_rule'],
 ['深度基准不一致',{targetThickness:8,referenceThickness:11,sameBasis:false},'insufficient'],
 ['规则冲突',{targetThickness:8,referenceThickness:11,conflict:true},'conflict'],
 ['负厚度防护',{targetThickness:-1,referenceThickness:11},'insufficient']
];
for(let i=0;i<8;i++){const [title,extra,status]=ruleInputs[i],input={scenario:'strata',aligned:true,sameBasis:true,conflict:false,...extra};await record(3,i+1,title,input,{status,threshold:2},'输入一组两井对照值→执行确定性规则→比对状态与阈值边界',()=>{const r=evaluateThicknessRule(input,defaultRule);assert.equal(r.status,status);const run=business(db,admin,'run',{projectId:'p1',wellId:'w1',referenceWellId:'w2',...input});assert.equal(run.result.status,status);return {...r,runId:run.id};});}
await record(3,9,'已发布图谱关键词检索',{projectId:'p1',wellIds:['w1'],objectTypes:['stratum'],keyword:'长 8₁'}, {minHits:1},'已发布资料→按井、类型、关键词查询→核对证据来源',()=>{const r=retrieve(db,admin,{projectId:'p1',dataset:'published',wellIds:['w1'],objectTypes:['stratum'],keyword:'长 8₁',limit:50,hops:1});assert.ok(r.directHits.length>0);assert.ok(r.evidence.every(e=>e.versionId));return r;});
await record(3,10,'地层与井实体路径关联',{startType:'stratum',endType:'well',maxHops:3},{minPaths:1},'从正式图选择同一资料的地层与井→查询三跳内路径→核对结果',()=>{const g=gmDashboard(db,admin,'p1','published');const s=g.nodes.find(n=>n.typeId==='stratum'),e=g.nodes.find(n=>n.typeId==='well'&&n.assetId===s.assetId);const r=gmQuery(db,admin,'paths',{projectId:'p1',dataset:'published',start:s.id,end:e.id,maxHops:3});assert.ok(r.paths.length);return r;});
const analysisIds=[];
for(let i=0;i<6;i++){const [title,extra,status]=ruleInputs[i],input={projectId:'p1',wellId:'w1',referenceWellId:'w2',scenario:'strata',aligned:true,sameBasis:true,conflict:false,...extra};await record(4,i+1,title+'联合分析',input,{status,externalModel:false},'生成规则记录→本地联合分析→核对状态、引用和模型标识',()=>{const run=business(db,admin,'run',input);const a=business(db,admin,'joint-run',{projectId:'p1',wellId:'w1',runId:run.id,mode:i===0?'demo-llm':'local'});assert.equal(a.result.status,status);assert.equal(a.result.provider.isModel,false);analysisIds.push(a.id);return a;},i===0?'大模型示例结构验证；未调用真实大模型':'本地证据归纳；未调用真实大模型');}
const scenarios=[['正常接口请求','normal',200],['无授权场景','unauthorized',401],['超时重试场景','timeout',504],['限流场景','rate-limit',429],['重复请求场景','duplicate',200],['智能体推送目标软件','normal',200]];
for(let i=0;i<6;i++){const [title,scenario,code]=scenarios[i];await record(5,i+1,title,{projectId:'p1',endpointId:'graph-entities',scenario,...(i===5?{toolId:'push_recommendation'}:{})},{statusCode:code,mode:'模拟'},'提交一条场景输入→运行联调模型→核对状态码、重试或回执',()=>{const v=igMutation(db,admin,i===5?'tool-call':'send',{projectId:'p1',endpointId:'graph-entities',toolId:'push_recommendation',scenario});assert.equal(v.requests[0].statusCode,code);assert.equal(v.requests[0].mode,'模拟');if(i===5)assert.equal(v.receipts[0].status,'已接收');return {request:v.requests[0],chain:v.chains[0],receipt:v.receipts[0]};},'模拟联调实测；状态码和耗时为场景预设值，非真实网络故障注入');}
const rgCases=[];let issueId;
await record(6,1,'典型井案例建立',{analysisId:analysisIds[0]},{status:'待校核'},'选择一条分析记录→建立典型井案例→检查初始状态',()=>{const v=rgMutation(db,admin,'create-case',{projectId:'p1',analysisId:analysisIds[0],name:'JH-01 测试厚度差复核',note:'合成测试案例'});rgCases.push(v.cases[0].id);assert.equal(v.cases[0].status,'待校核');return v.cases[0];});
await record(6,2,'校核意见登记',{caseId:rgCases[0],decision:'accepted',note:'测试账号按合成预期核对'},{status:'已校核'},'测试账号提交校核意见→检查状态和审核留痕',()=>{const v=rgMutation(db,admin,'review-case',{projectId:'p1',caseId:rgCases[0],decision:'accepted',note:'测试账号按合成预期核对；非现场专家签认'});assert.equal(v.cases[0].status,'已校核');return v.cases[0];},'人工校核工作流自动化验证；真实人员签字待补');
await record(6,3,'登记整改问题',{caseId:rgCases[0],title:'合成数据分层厚度需复核',expectedStatus:'not_triggered'},{status:'待整改'},'创建一个问题→填写整改期望→检查问题台账',()=>{const v=rgMutation(db,admin,'create-issue',{projectId:'p1',caseId:rgCases[0],title:'合成数据分层厚度需复核',description:'以同层位新对照值9m复测',severity:'中',owner:'测试记录人（待签认）',expectedStatus:'not_triggered'});issueId=v.issues[0].id;assert.equal(v.issues[0].status,'待整改');return v.issues[0];});
await record(6,4,'整改后回归对比',{caseId:rgCases[0],issueId,candidateAnalysisId:analysisIds[1]},{regression:'通过',issueStatus:'待关闭'},'选择一条整改后分析→执行回归→核对预期状态及前后差异',()=>{const v=rgMutation(db,admin,'fix-issue',{projectId:'p1',caseId:rgCases[0],issueId,candidateAnalysisId:analysisIds[1],fixNote:'合成参考厚度由11m更正为9m',affectedCaseIds:[]});assert.equal(v.regressions[0].result,'通过');assert.equal(v.issues[0].status,'待关闭');return {regression:v.regressions[0],issue:v.issues[0]};});
await record(6,5,'复测通过后关闭问题',{caseId:rgCases[0],issueId,note:'自动化确认复测通过'},{status:'已关闭'},'已通过回归的问题→提交关闭意见→核对问题及案例状态',()=>{const v=rgMutation(db,admin,'close-issue',{projectId:'p1',caseId:rgCases[0],issueId,note:'测试账号关闭；正式专家验收签认待补'});assert.equal(v.issues[0].status,'已关闭');assert.equal(v.cases[0].status,'已关闭');return {case:v.cases[0],issue:v.issues[0]};},'自动化工作流验证；正式专家签认待补');
// A restartable isolated instance renders exactly the tested records for screenshots.
const state={db,passwords:Object.fromEntries(db.users.map(u=>[u.id,passwordHash('GeoDemo!2026')]))};
await fs.mkdir(path.join(out,'work','instance'),{recursive:true});
await fs.mkdir(path.join(out,'work','instance','ingestion','files'),{recursive:true});
for(const source of sources)await fs.writeFile(path.join(out,'work','instance','ingestion','files',source.fileId+'.bin'),source.text,'utf8');
await fs.writeFile(path.join(out,'work','instance','platform.json'),JSON.stringify(state,null,2));
const summary={date:'2026-12-02',synthetic:true,version:'0.11.0',total:cases.length,passed:cases.filter(c=>c.pass).length,failed:cases.filter(c=>!c.pass).length,groups:groups.map((name,i)=>({name,count:cases.filter(c=>c.group===i+1).length,passed:cases.filter(c=>c.group===i+1&&c.pass).length})),cases,sources};
await fs.writeFile(path.join(out,'results.json'),JSON.stringify(summary,null,2));
if(summary.failed)throw new Error(`${summary.failed} report cases failed; inspect evidence before producing a passing report.`);
const server=await createApp({root,dataFile:path.join(out,'work','instance','platform.json'),labelBackupRoot:path.join(out,'work','backups')});await new Promise(r=>server.listen(5191,'127.0.0.1',r));
console.log(JSON.stringify({total:summary.total,pass:summary.passed,fail:summary.failed,url:'http://127.0.0.1:5191'}));
if(process.argv.includes('--serve')){process.on('SIGINT',()=>server.close());}else await new Promise(r=>server.close(r));
