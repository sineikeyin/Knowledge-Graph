import {clone,fault,requirePermission} from '../src/access-model.js';
import {gmRetrievalView,gmRetrievalSpatial} from '../src/graph-model.js';
import {gmPaths,gmSimilar,gmSpatial,gmAlgorithm,gmDiff} from '../src/graph-core.js';
import {evaluateThicknessRule,evaluateNeighborRule} from '../src/rules.js';

export function normalizeOperation(value){
  if(value==null)return null;
  if(!value||!['paths','similar','spatial','algorithm','history','neighbor'].includes(value.action)||!value.input||typeof value.input!=='object'||Array.isArray(value.input))fault('检索业务类型或条件无效。');
  const allowed=['start','end','maxHops','directed','relation','targetWellId','weights','targetId','radius','crs','frame','bounds','algorithm','nodeId','iterations','beforeId','afterId','fromTime','toTime','wellId'];
  const input=Object.fromEntries(allowed.filter(k=>value.input[k]!==undefined).map(k=>[k,clone(value.input[k])]));
  if(JSON.stringify(input).length>6000)fault('业务条件过大。');return {action:value.action,input};
}
export function operationView(db,user,q,view){
  if(q.operation?.action!=='history')return view;
  const {beforeId,afterId}=q.operation.input;
  const a=gmRetrievalView(db,user,q.projectId,'published',beforeId),b=gmRetrievalView(db,user,q.projectId,'published',afterId);
  return {...view,nodes:[...new Map([...a.nodes,...b.nodes].map(n=>[n.id,n])).values()],edges:[...new Map([...a.edges,...b.edges].map(n=>[n.id,n])).values()]};
}
export function runOperation(db,user,q,view,nodes,edges){
  const op=q.operation;if(!op)return null;const i=op.input;
  if(op.action==='algorithm')requirePermission(db,user,'run',q.projectId);
  const empty={action:op.action,rows:[],nodeIds:[],message:'当前条件下没有可访问的已发布知识。'};
  if(!nodes.length)return empty;
  if(i.targetWellId&&!view.wells.some(w=>w.id===i.targetWellId))fault('目标井不可访问。',403);
  if(op.action==='paths'){const data=gmPaths(nodes,edges,i);return {action:op.action,...data,nodeIds:[...new Set(data.paths.flatMap(p=>p.nodes))],edgeIds:[...new Set(data.paths.flatMap(p=>p.edges))]};}
  if(op.action==='similar'){
    if(!nodes.some(n=>n.wellId===i.targetWellId))return {...empty,message:'目标井在当前范围内没有已发布知识。'};
    const rows=gmSimilar(nodes,i.targetWellId,i.weights).map(r=>{const ids=nodes.filter(n=>n.wellId===r.wellId||n.wellId===i.targetWellId).map(n=>n.id);return {...r,nodeIds:ids,evidenceIds:ids.map(id=>`EV:${id}`)};}),wells=new Set([i.targetWellId,...rows.filter(r=>r.score!==null).map(r=>r.wellId)]);
    return {action:op.action,rows,nodeIds:nodes.filter(n=>wells.has(n.wellId)).map(n=>n.id),method:'层位／曲线／井斜结构化匹配；缺失因素不计分，非向量检索'};
  }
  if(op.action==='algorithm'){requirePermission(db,user,'run',q.projectId);return {action:op.action,...gmAlgorithm(nodes,edges,i),nodeIds:nodes.map(n=>n.id)};}
  if(op.action==='spatial'||op.action==='neighbor'){
    const records=gmRetrievalSpatial(db,user,q.projectId,q.dataset).filter(r=>nodes.some(n=>n.assetId===r.assetId)&&(!q.wellIds.length||q.wellIds.includes(r.wellId)));
    const target=op.action==='neighbor'?records.find(r=>r.wellId===i.targetWellId&&r.kind==='well'):records.find(r=>r.id===i.targetId);
    if(op.action==='spatial'){
      if(!target)return {...empty,message:'缺少与本次发布资料关联且可访问的目标坐标。'};
      if(i.crs!==target.crs||i.frame!==target.frame)fault('坐标系／基准与目标记录不一致。');
      const data=gmSpatial(records,i),wells=new Set([target.wellId,...data.rows.map(r=>r.wellId)]);
      return {action:op.action,...data,nodeIds:nodes.filter(n=>wells.has(n.wellId)).map(n=>n.id),notice:'距离基于有来源的登记坐标计算，属于计算关联，不是发布关系。'};
    }
    const radius=Number(i.radius);if(!Number.isFinite(radius)||radius<0.1||radius>50)fault('搜索半径须为 0.1–50 km。');
    const strata=nodes.filter(n=>n.typeId==='stratum'&&(!q.layer||n.value.layer===q.layer)),targetNodes=strata.filter(n=>n.wellId===i.targetWellId);
    const spatial=target?gmSpatial(records.filter(r=>r.kind==='well'),{targetId:target.id,radius:radius*1000}):null;
    const rows=[],excluded=[];
    for(const wellId of [...new Set(strata.map(n=>n.wellId))].filter(id=>id!==i.targetWellId)){
      const candidates=strata.filter(n=>n.wellId===wellId),coordinate=records.find(r=>r.wellId===wellId&&r.kind==='well'),match=spatial?.rows.find(r=>r.wellId===wellId);
      const compatible=Boolean(target&&coordinate&&target.crs===coordinate.crs&&target.frame===coordinate.frame);
      if(compatible&&!match){excluded.push({wellId,reason:'超出搜索半径'});continue;}
      rows.push({wellId,name:view.wells.find(w=>w.id===wellId)?.name||wellId,nodeIds:candidates.map(n=>n.id),distance:match?Math.round(match.distance/1000*1e6)/1e6:null,withinRange:Boolean(match),reason:match?'同一坐标基准、位于半径内':'缺少可比坐标，空间条件未确认，待补资料',layers:[...new Set(candidates.map(n=>n.value.layer))],thicknesses:candidates.map(n=>n.value.thickness??null),targetNodeIds:targetNodes.map(n=>n.id)});
    }
    const wells=new Set([i.targetWellId,...rows.map(r=>r.wellId)]);
    return {action:op.action,rows,excluded,radius,nodeIds:nodes.filter(n=>wells.has(n.wellId)).map(n=>n.id),message:!target?'目标井缺少有来源的可比坐标，不能确认邻井距离；以下为待补资料的同层位对象。':''};
  }
  if(op.action==='history'){
    const versions=[i.beforeId,i.afterId].map(id=>db.graph.versions.find(v=>v.id===id&&v.projectId===q.projectId));
    for(const v of versions){if(!v)fault('历史图版本不存在。',404);if(i.fromTime&&(!Number.isFinite(Date.parse(i.fromTime))||Date.parse(v.createdAt)<Date.parse(i.fromTime))||i.toTime&&(!Number.isFinite(Date.parse(i.toTime))||Date.parse(v.createdAt)>Date.parse(i.toTime)))fault('版本不在指定时间范围内。');}
    const ids=new Set(nodes.map(n=>n.id)),select=id=>{const v=gmRetrievalView(db,user,q.projectId,'published',id);return [...v.nodes.filter(n=>ids.has(n.id)),...v.edges.filter(e=>ids.has(e.subjectId)&&ids.has(e.objectId))];};
    const rows=gmDiff(select(i.beforeId),select(i.afterId));return {action:op.action,rows,nodeIds:[...new Set(rows.flatMap(r=>[r.before,r.after].filter(Boolean).flatMap(n=>n.kind==='entity'?[n.id]:[n.subjectId,n.objectId])))],beforeId:i.beforeId,afterId:i.afterId};
  }
}
export function evaluateRetrievalRules(db,q,result){
  if(!q.scenario)return [];
  const rule=q.scenario==='strata'?db.rule:db.neighborRule;
  if(!rule)return [{status:'no_rule',title:'未配置适用规则',reason:'仅展示已检索事实与可比差异。'}];
  const approved=rule.status==='published'&&rule.expertApproved===true;
  if(q.dataset==='published'&&!approved)return [{status:'no_rule',title:'暂无经专家确认发布的适用规则',reason:'当前平台规则为示例／待专家确认，仅展示适用条件，不据此判断专业风险或推荐。',rule:clone(rule)}];
  const strata=result.nodes.filter(n=>n.typeId==='stratum'),target=strata.filter(n=>n.wellId===q.targetWellId),others=strata.filter(n=>n.wellId!==q.targetWellId&&(!q.referenceWellId||n.wellId===q.referenceWellId));
  const evaluations=[];
  for(const a of target)for(const b of others){const c=result.comparisons.find(c=>c.nodeIds.includes(a.id)&&c.nodeIds.includes(b.id)),nodeIds=[a.id,b.id],evidenceIds=nodeIds.map(id=>`EV:${id}`),sameLayer=a.value.layer===b.value.layer;
    const row=result.operationResult?.rows?.find(r=>r.wellId===b.wellId);
    let evaluation;if(!sameLayer||!c?.comparable)evaluation={status:'insufficient',title:'资料不可比，未执行规则',reason:'需要同层位、同单位及同深度基准的有效厚度。'};
    else if(q.scenario==='neighbor'&&row?.distance==null)evaluation={status:'insufficient',title:'距离未确认，不能推荐',reason:'缺少同一坐标框架下有来源的坐标。'};
    else evaluation=q.scenario==='strata'?evaluateThicknessRule({scenario:'strata',targetThickness:a.value.thickness,referenceThickness:b.value.thickness,aligned:true,sameBasis:true,evidenceIds},rule):evaluateNeighborRule({scenario:'neighbor',targetThickness:a.value.thickness,candidateThickness:b.value.thickness,targetLayer:a.value.layer,candidateLayer:b.value.layer,layerMatch:true,withinRange:row.withinRange,dataComplete:true,distance:row.distance,radius:q.operation.input.radius,evidenceIds},rule);
    evaluations.push({...evaluation,rule:clone(rule),nodeIds,evidenceIds,demo:q.dataset==='demo'});
  }
  return evaluations.length?evaluations:[{status:'insufficient',title:'资料不足，暂不执行规则',reason:'需要目标井与参考对象的可比发布资料。',rule:clone(rule)}];
}
