import test from 'node:test';
import assert from 'node:assert/strict';
import {kcRelations} from '../src/construction-core.js';
import {ontoTemplate} from '../src/ontology-core.js';
const schema=ontoTemplate();
const entity=(id,typeId,value,extra={})=>({id,kind:'entity',typeId,name:id,value,evidence:{versionId:id,row:1,line:2,well:'JH-01',depthType:'MD',datum:'KB',...extra}});
const interval=()=>entity('interval','interval',{well:'JH-01',top:3120,bottom:3128,depthType:'MD',datum:'KB'});
const links=candidates=>kcRelations({id:'association',schema,candidates}).filter(r=>['measures','traces','targets'].includes(r.typeId));
test('测井和轨迹依据同井、同基准及深度范围跨资料关联井段，并保留双方证据',()=>{
 const candidates=[interval(),entity('log','log',{well:'JH-01',depth:3124}),entity('trajectory','trajectory',{well:'JH-01',depth:3128})];
 const r=links(candidates);assert.deepEqual(r.map(x=>x.typeId),['measures','traces']);assert.equal(r[0].value.objectId,'interval');assert.equal(r[0].evidence.versionId,'log');assert.equal(r[0].evidence.relatedEvidence[0].versionId,'interval');
});
test('越界点、跨井、基准缺失或不一致以及多个匹配井段均不猜测关联',()=>{
 for(const [value,evidence]of [[{well:'JH-02',depth:3124},{}],[{well:'JH-01',depth:3129},{}],[{well:'JH-01',depth:3124},{depthType:'TVD'}],[{well:'JH-01',depth:3124},{datum:''}]])assert.equal(links([interval(),entity('log','log',value,evidence)]).length,0);
 const b=interval();b.id='overlap';assert.equal(links([interval(),b,entity('log','log',{well:'JH-01',depth:3124})]).length,0);
});
test('导向指令按显式井段编号或同基准井段范围关联，不将相近范围或不同井连边',()=>{
 for(const label of ['3120–3128 m','JH-01 3120-3128','interval'])assert.equal(links([interval(),entity('instruction','instruction',{well:'JH-01',interval:label})])[0]?.typeId,'targets');
 for(const label of ['3121–3128 m','JH-02 3120–3128 m','3120–3128 ft'])assert.equal(links([interval(),entity('instruction','instruction',{well:'JH-01',interval:label})]).length,0);
});
test('本体未启用相应关系时不生成边，记录型关系仍限定在同一原始记录',()=>{
 const candidates=[interval(),entity('log','log',{well:'JH-01',depth:3124})];assert.equal(kcRelations({id:'test',schema:{...schema,relations:[]},candidates}).length,0);
 const well=entity('well','well',{code:'JH-01'});assert.equal(kcRelations({id:'test',schema,candidates:[interval(),well]}).length,0);
});
