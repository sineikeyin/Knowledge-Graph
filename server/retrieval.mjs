import {createHash,randomUUID} from 'node:crypto';
import {modelInput} from './retrieval-model.mjs';
import {activeUser,can,fault,requirePermission} from '../src/access-model.js';
import {gmRetrievalView,gmRetrievalCoverage} from '../src/graph-model.js';
import {normalizeOperation,operationView,runOperation,evaluateRetrievalRules} from './retrieval-operations.mjs';

const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const assert=(ok,message)=>{if(!ok)fault(message);};
const text=(x,max=200)=>{assert(x===undefined||typeof x==='string','查询文本格式无效。');assert((x||'').length<=max,'查询文本过长。');return (x||'').trim();};
const list=x=>{assert(x===undefined||Array.isArray(x)&&x.length<=200&&x.every(v=>typeof v==='string'&&v.length<=200),'查询列表无效。');return [...new Set(x||[])].sort();};
function emptyDiagnosis(q,view,scoped,operation,matches){
  const scope=q.dataset==='demo'?'示例知识':'正式知识';
  const availableWells=view.wells.map(w=>({...w,nodeCount:view.nodes.filter(n=>n.wellId===w.id).length})).filter(w=>w.nodeCount);
  const counts={authorizedProjectNodes:view.nodes.length,selectedWellNodes:scoped.length,businessMatchedNodes:operation?.nodeIds.length??scoped.length,conditionMatches:matches.length};
  let code,message;
  if(!view.nodes.length){code='no-authorized-knowledge';message=`当前账号在本项目没有可访问的${scope}。${q.dataset==='published'?'资料上传、解析或处理完成，不等于知识已审核发布；请检查发布状态和井／资料权限。':'请检查示例数据是否已初始化及当前账号权限。'}`;}
  else if(!scoped.length){code='no-knowledge-in-selected-wells';const names=q.wellIds.map(id=>view.wells.find(w=>w.id===id)?.name||id).join('、');message=`所选井 ${names} 暂无可访问的${scope}。当前可检索井：${availableWells.map(w=>`${w.name}（${w.nodeCount} 个对象）`).join('、')}。`;}
  else if(operation&&!operation.nodeIds.length){code='operation-no-match';message=operation.message||'本页业务条件没有命中对象或关系路径，请检查起终点、关系类型、方向及关联范围。';}
  else if(!matches.length){code='conditions-no-match';message=`所选井有 ${scoped.length} 个可访问对象，但没有同时满足当前类型、层位、关键词、关系和深度条件的对象。请核对下列实际可用的层位和类型，调整后重新检索。`;}
  else {code='no-selected-objects';message='本次没有选中可用知识片段，请勾选片段后再生成分析。';}
  return {code,message,counts,availableWells,availableLayers:[...new Set(scoped.map(n=>n.value?.layer).filter(Boolean))],availableObjectTypes:[...new Set(scoped.map(n=>n.typeId))]};
}
export function normalizeQuery(body){
  const q={projectId:text(body.projectId),dataset:body.dataset||'published',wellIds:list(body.wellIds),objectTypes:list(body.objectTypes),relationTypes:list(body.relationTypes),layer:text(body.layer),keyword:text(body.keyword),question:text(body.question,4000),depthType:text(body.depthType),datum:text(body.datum),hops:Number(body.hops??1),limit:Number(body.limit??50)};
  q.operation=normalizeOperation(body.operation);q.scenario=body.scenario||'';q.targetWellId=text(body.targetWellId);q.referenceWellId=text(body.referenceWellId);q.nodeIds=list(body.nodeIds);q.selectionNodeIds=body.selectionNodeIds==null?null:list(body.selectionNodeIds);
  assert(['','strata','neighbor'].includes(q.scenario),'业务场景无效。');
  assert(q.operation?.action!=='history'||q.dataset==='published','历史差异仅查询正式知识。');
  assert(q.projectId&&['published','demo'].includes(q.dataset),'请选择项目和有效知识范围。');
  assert(Number.isInteger(q.hops)&&q.hops>=0&&q.hops<=3&&Number.isInteger(q.limit)&&q.limit>=1&&q.limit<=200,'扩展层数限 0–3，结果上限限 1–200。');
  q.minDepth=body.minDepth===''||body.minDepth==null?null:Number(body.minDepth);q.maxDepth=body.maxDepth===''||body.maxDepth==null?null:Number(body.maxDepth);
  if(q.minDepth!==null||q.maxDepth!==null){assert(['MD','TVD'].includes(q.depthType)&&['KB','MSL','GL'].includes(q.datum),'井深筛选必须明确 MD/TVD 和 KB/MSL/GL 基准。');assert([q.minDepth,q.maxDepth].every(v=>v===null||Number.isFinite(v)&&v>=0&&v<=1e6)&&(q.minDepth??0)<=(q.maxDepth??1e6),'井深范围无效。');}
  return q;
}
export function retrieve(db,user,body){
  const conditions=normalizeQuery(body),q=conditions;
  const view=operationView(db,user,q,gmRetrievalView(db,user,q.projectId,q.dataset));
  assert(q.wellIds.every(id=>view.wells.some(w=>w.id===id)),'所选井不存在或无权访问。');
  for(const id of [q.targetWellId,q.referenceWellId].filter(Boolean))assert(view.wells.some(w=>w.id===id),'目标井或参考井不可访问。');
  // Authorization precedes all matching, ranking and traversal.
  const scoped=view.nodes.filter(n=>!q.wellIds.length||q.wellIds.includes(n.wellId)),scopedIds=new Set(scoped.map(n=>n.id));
  const operationRelation=['paths','algorithm'].includes(q.operation?.action)?q.operation.input.relation:null;
  const eligibleEdges=view.edges.filter(e=>scopedIds.has(e.subjectId)&&scopedIds.has(e.objectId)&&(!q.relationTypes.length||q.relationTypes.includes(e.typeId))&&(!operationRelation||operationRelation==='all'||e.typeId===operationRelation));
  const operationResult=runOperation(db,user,q,view,scoped,eligibleEdges),operationIds=operationResult?new Set(operationResult.nodeIds):null;
  const matches=[];
  for(const n of scoped){
    const v=n.value||{},reasons=[];
    if(q.nodeIds.length&&!q.nodeIds.includes(n.id)||operationIds&&!operationIds.has(n.id))continue;
    if(q.objectTypes.length&&!q.objectTypes.includes(n.typeId))continue;
    if(q.layer&&String(v.layer||v.standardName||'').toLowerCase()!==q.layer.toLowerCase())continue;
    if(q.keyword&&!`${n.name} ${JSON.stringify(v)}`.toLowerCase().includes(q.keyword.toLowerCase()))continue;
    if(q.relationTypes.length&&!eligibleEdges.some(e=>e.subjectId===n.id||e.objectId===n.id))continue;
    if(q.minDepth!==null||q.maxDepth!==null){const top=v.top??v.depth,bottom=v.bottom??v.depth;if((v.depthType||n.evidence?.depthType)!==q.depthType||(v.datum||n.evidence?.datum)!==q.datum||!Number.isFinite(top)||!Number.isFinite(bottom)||bottom<(q.minDepth??0)||top>(q.maxDepth??1e6))continue;reasons.push('同深度基准范围相交');}
    if(q.keyword)reasons.push('名称／属性关键词匹配');if(q.layer)reasons.push('层位精确匹配');if(q.objectTypes.length)reasons.push('对象类型匹配');if(q.relationTypes.length)reasons.push('具有指定关联');if(q.wellIds.length)reasons.push('所选授权井');
    if(operationResult)reasons.push('本页业务查询命中');
    matches.push({nodeId:n.id,reasons:reasons.length?reasons:['当前授权范围'],score:reasons.length});
  }
  matches.sort((a,b)=>b.score-a.score||a.nodeId.localeCompare(b.nodeId));
  const directHits=matches.slice(0,q.limit),ids=new Set(directHits.map(m=>m.nodeId));let truncated=matches.length>q.limit,frontier=[...ids];
  for(let hop=0;hop<q.hops&&frontier.length;hop++){const next=[];for(const e of eligibleEdges){if(!frontier.includes(e.subjectId)&&!frontier.includes(e.objectId))continue;for(const id of [e.subjectId,e.objectId])if(!ids.has(id)){if(ids.size>=q.limit){truncated=true;continue;}ids.add(id);next.push(id);}}frontier=next;}
  if(q.selectionNodeIds!==null)for(const id of ids)if(!q.selectionNodeIds.includes(id))ids.delete(id);
  const nodes=scoped.filter(n=>ids.has(n.id)).sort((a,b)=>a.id.localeCompare(b.id));
  const allEdges=eligibleEdges.filter(e=>ids.has(e.subjectId)&&ids.has(e.objectId)&&(!operationResult?.edgeIds||operationResult.edgeIds.includes(e.id)));if(allEdges.length>400)truncated=true;const edges=allEdges.slice(0,400);
  const evidence=[...nodes,...edges.filter(e=>!e.computed)].map(n=>({id:`EV:${n.id}`,nodeIds:n.kind==='entity'?[n.id]:[n.subjectId,n.objectId],edgeIds:n.kind==='relation'?[n.id]:[],publicationId:n.publicationId,ontologyVersionId:n.ontologyVersionId,...n.evidence}));
  for(const n of nodes)n.evidenceIds=[`EV:${n.id}`];for(const e of edges)e.evidenceIds=e.computed?e.sourceRefs.map(id=>`EV:${id}`):[`EV:${e.id}`];
  const missing=[],comparisons=[],strata=nodes.filter(n=>n.typeId==='stratum');
  const required={log:['curve','depth','value','valueUnit'],trajectory:['depth','inclination','azimuth'],model:['version','scope','source'],instruction:['interval','time','basis','command']};
  for(const n of nodes){for(const key of required[n.typeId]||[])if(n.value?.[key]===undefined||n.value[key]==='')missing.push(`${n.id} 缺少 ${key}`);for(const key of ['versionId','originalVersionId','raw'])if(!n.evidence?.[key])missing.push(`${n.id} 证据缺少 ${key}`);}
  for(const n of strata)for(const key of ['layer','thickness','depthType','datum'])if((n.value?.[key]??n.evidence?.[key])==null||(n.value?.[key]??n.evidence?.[key])==='')missing.push(`${n.id} 缺少 ${key}`);
  for(let i=0;i<strata.length;i++)for(const b of strata.slice(i+1)){const a=strata[i];if(a.wellId===b.wellId)continue;if(comparisons.length>=200){truncated=true;continue;}const av=a.value,bv=b.value,unit=n=>n.value.unit||n.evidence?.unit;
    const comparable=Boolean(av.layer&&av.layer===bv.layer&&Number.isFinite(av.thickness)&&Number.isFinite(bv.thickness)&&av.thickness>=0&&bv.thickness>=0&&unit(a)==='m'&&unit(b)==='m'&&(av.depthType||a.evidence?.depthType)&&(av.depthType||a.evidence?.depthType)===(bv.depthType||b.evidence?.depthType)&&(av.datum||a.evidence?.datum)&&(av.datum||a.evidence?.datum)===(bv.datum||b.evidence?.datum));
    comparisons.push({nodeIds:[a.id,b.id],evidenceIds:[`EV:${a.id}`,`EV:${b.id}`],values:[av.thickness??null,bv.thickness??null],comparable,unit:'m',...(comparable?{difference:Math.round(Math.abs(av.thickness-bv.thickness)*1e9)/1e9}:{reason:'层位、厚度、单位或深度基准缺失／不一致，无法比较'})});
  }
  if(q.scenario)for(const c of comparisons.filter(c=>c.comparable)){if(edges.length>=400){truncated=true;break;}edges.push({id:`comparison:${c.nodeIds.join(':')}`,kind:'relation',typeId:'comparable_stratum',typeName:'同名层位对比',subjectId:c.nodeIds[0],objectId:c.nodeIds[1],computed:true,reason:'同名层位、单位与深度基准一致的程序对比，非发布关系或因果证据',evidenceIds:c.evidenceIds,sourceRefs:c.nodeIds});}
  const permissionVersion=hash({user,roles:db.roles,members:db.members,grants:db.grants,assets:db.assets.map(a=>[a.id,a.demo,a.projectId,a.wellId]),permissionVersion:db.construction?.permissionVersion});
  const result={conditions,graphVersion:view.version,revision:view.revision,permissionVersion,directHits,nodes,edges,evidence,comparisons,missing,truncated,totalHits:matches.length,method:'关键词／属性／关系检索',summary:nodes.length?`直接命中 ${directHits.length} 个对象，局部图谱 ${nodes.length} 个对象、${edges.length} 条关系；可比厚度 ${comparisons.filter(c=>c.comparable).length} 组。关系路径不代表因果。`:'无检索证据：当前条件下没有可访问的已审核发布知识。',wells:view.wells,canConfigure:can(db,user,'manage')};
  if(!nodes.length){result.diagnostics=emptyDiagnosis(q,view,scoped,operationResult,matches);result.summary='无检索证据：'+result.diagnostics.message;}
  result.directHits=directHits.filter(h=>ids.has(h.nodeId));
  if(operationResult){
    const wells=new Set(nodes.map(n=>n.wellId));
    if(['algorithm','similar'].includes(q.operation.action)||q.selectionNodeIds!==null&&['spatial','neighbor'].includes(q.operation.action))result.operationResult=runOperation(db,user,q,view,nodes,edges);
    else result.operationResult={...operationResult,nodeIds:operationResult.nodeIds.filter(id=>ids.has(id)),...(operationResult.paths?{paths:operationResult.paths.filter(p=>p.nodes.every(id=>ids.has(id)))}:{}),...(operationResult.rows?{rows:operationResult.rows.filter(row=>row.wellId?wells.has(row.wellId):[row.before,row.after].filter(Boolean).some(n=>ids.has(n.id)||ids.has(n.subjectId)&&ids.has(n.objectId))).map(row=>row.nodeIds?{...row,nodeIds:row.nodeIds.filter(id=>ids.has(id)),targetNodeIds:(row.targetNodeIds||[]).filter(id=>ids.has(id))}:row)}:{})};
  }
  result.ruleEvaluations=evaluateRetrievalRules(db,q,result);
  if(q.selectionNodeIds!==null&&q.operation?.action==='history')result.operationResult.rows=result.operationResult.rows.map(row=>{const allowed=n=>n&&(n.kind==='entity'?ids.has(n.id):ids.has(n.subjectId)&&ids.has(n.objectId));return {...row,before:allowed(row.before)?row.before:null,after:allowed(row.after)?row.after:null};});
  if(truncated)result.missing.push('结果或比较已截断；图形、程序汇总和模型分析仅覆盖本次保留对象。');
  result.fingerprint=hash(result);return result;
}

export function createRetrieval({getDb,model}){
  const queries=new Map();let settings=Promise.resolve();
  const configure=fn=>{const next=settings.then(fn);settings=next.catch(()=>{});return next;};
  const current=(user,id)=>{const entry=queries.get(id);if(!entry||entry.userId!==user.id||Date.now()>entry.expires)fault('查询已失效，请重新检索。',409);const db=getDb();const result=retrieve(db,activeUser(db,user.id),entry.result.conditions);if(result.fingerprint!==entry.result.fingerprint)fault('图版本或权限已变化，请重新检索。',409);return entry;};
  return {async handle({req,url,user,body,send}){
    if(!url.pathname.startsWith('/api/retrieval'))return false;
    if(url.pathname==='/api/retrieval/status'&&req.method==='GET'){const projectId=url.searchParams.get('projectId');requirePermission(getDb(),user,'graph',projectId);const s=model.status();send(200,{configured:s.configured,model:s.model,mask:s.mask,canConfigure:can(getDb(),user,'manage'),coverage:gmRetrievalCoverage(getDb(),user,projectId)});return true;}
    if(url.pathname.startsWith('/api/retrieval/model')){
      requirePermission(getDb(),user,'manage');
      if(url.pathname==='/api/retrieval/model'&&req.method==='GET'){send(200,model.status());return true;}
      if(req.method!=='POST')fault('接口不存在。',404);
      if(url.pathname==='/api/retrieval/model/save')send(200,await configure(()=>model.save(body)));
      else if(url.pathname==='/api/retrieval/model/clear')send(200,await configure(()=>model.clear()));
      else if(url.pathname==='/api/retrieval/model/test')send(200,await model.test());
      else fault('接口不存在。',404);return true;
    }
    if(req.method!=='POST')fault('接口不存在。',404);
    if(url.pathname==='/api/retrieval/search'){
      const result=retrieve(getDb(),user,body),queryId=randomUUID();for(const [id,q]of queries)if(q.expires<Date.now())queries.delete(id);if(queries.size>=300)queries.delete(queries.keys().next().value);
      const response={...result,queryId};queries.set(queryId,{userId:user.id,expires:Date.now()+15*60*1000,result:response});send(200,response);return true;
    }
    if(url.pathname==='/api/retrieval/validate'){const entry=current(user,body.queryId);send(200,{valid:true,fingerprint:entry.result.fingerprint});return true;}
    if(url.pathname==='/api/retrieval/select'){
      const entry=current(user,body.queryId),ids=list(body.nodeIds),allowed=new Set(entry.result.nodes.map(n=>n.id));assert(ids.every(id=>allowed.has(id)),'只能选择本次查询中的授权对象。');
      const result=retrieve(getDb(),user,{...entry.result.conditions,selectionNodeIds:ids}),queryId=randomUUID();queries.set(queryId,{userId:user.id,expires:Date.now()+15*60*1000,result:{...result,queryId}});send(200,{...result,queryId});return true;
    }
    if(url.pathname==='/api/retrieval/record'){
      const entry=current(user,body.queryId);assert(entry.analysis?.status==='succeeded','尚无通过引用校验的真实接口分析。');
      const input=modelInput(entry.result),aliases=new Map();let sequence=0;const anonymous=id=>{if(!aliases.has(id))aliases.set(id,`REF-${++sequence}`);return aliases.get(id);};
      send(200,{protocol:'OpenAI-compatible Chat Completions JSON',queryId:input.queryId,graphVersion:input.graphVersion,model:entry.analysis.model,status:entry.analysis.status,inputHash:entry.analysis.inputHash,createdAt:entry.analyzedAt,notice:'脱敏校验记录：移除问题、原文、文件名、井名、密钥和接口地址；引用统一替换，数值保留。引用校验不保证模型结论正确。',nodes:input.nodes.map(n=>({id:anonymous(n.id),typeId:n.typeId,evidenceIds:n.evidenceIds.map(anonymous)})),edges:input.edges.map(e=>({id:anonymous(e.id),subjectId:anonymous(e.subjectId),objectId:anonymous(e.objectId),computed:e.computed,evidenceIds:e.evidenceIds.map(anonymous)})),evidence:input.evidence.map(e=>({id:anonymous(e.id),nodeIds:e.nodeIds.map(anonymous),edgeIds:e.edgeIds.map(anonymous),versionId:anonymous(e.versionId),row:e.row,line:e.line})),computed:input.computed.map(c=>({...c,nodeIds:c.nodeIds.map(anonymous),evidenceIds:c.evidenceIds.map(anonymous)})),analysisReferences:Object.fromEntries(Object.entries(entry.analysis.sections).map(([key,items])=>[key,items.map(i=>({text:'[结论文本已脱敏]',nodeIds:i.nodeIds.map(anonymous),edgeIds:i.edgeIds.map(anonymous),evidenceIds:i.evidenceIds.map(anonymous)}))]))});return true;
    }
    if(url.pathname==='/api/retrieval/suggest'){
      const q=normalizeQuery(body),view=gmRetrievalView(getDb(),user,q.projectId,q.dataset);
      const allowed={wellIds:view.wells.map(w=>w.id),objectTypes:[...new Set(view.nodes.map(n=>n.typeId))],layers:[...new Set(view.nodes.map(n=>n.value?.layer).filter(Boolean))]};
      let suggestion;try{suggestion=await model.suggest(q.question,allowed);}catch(error){fault(error.safeMessage||'条件解析失败，请手动设置。',502);}const clean={wellIds:list(suggestion.wellIds).filter(id=>allowed.wellIds.includes(id)),objectTypes:list(suggestion.objectTypes).filter(id=>allowed.objectTypes.includes(id)),layer:allowed.layers.includes(suggestion.layer)?suggestion.layer:'',keyword:text(suggestion.keyword)};
      send(200,{suggestion:clean,requiresConfirmation:true});return true;
    }
    if(url.pathname==='/api/retrieval/analyze'){
      const entry=current(user,body.queryId),r=entry.result;
      assert(body.confirmed===true,'请先确认实际执行条件。');assert(body.question===r.conditions.question,'问题已变化，请重新检索。');
      if(!r.evidence.length){send(200,{status:'no-evidence',message:'无检索证据，不生成业务分析。'});return true;}
      try{const analysis=await model.analyze(r);current(user,body.queryId);entry.analysis=analysis;entry.analyzedAt=new Date().toISOString();send(200,analysis);}catch(error){if(error.status===409)throw error;send(200,{status:'failed',message:'模型分析失败：'+(error.safeMessage||'模型未配置、超时、响应错误或引用校验未通过。'),model:model.status().model});}return true;
    }
    fault('检索接口不存在。',404);
  }};
}
