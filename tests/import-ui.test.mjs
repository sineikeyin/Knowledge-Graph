import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import * as ingestionCore from '../src/ingestion-core.js';
import {objectTypes} from '../src/data.js';

async function importUI(offlineMode=false){
  const calls=[],dialogs=[],messages=[];
  const model={wells:[{id:'w1',name:'JH-01',short:'JH-01'}],jobs:[],aliases:[],capabilities:{editWells:['w1']}};
  const sandbox=vm.createContext({...ingestionCore,objectTypes,offlineMode,URLSearchParams,TextDecoder,clearTimeout,
    api:async path=>{calls.push(path);return model;},
    uploadAsset:()=>{throw new Error('页面预览不应上传文件');},
  });
  const source=await fs.readFile(new URL('../src/ingestion.js',import.meta.url),'utf8');
  vm.runInContext(source.replace(/^import .+;\r?\n/gm,'').replace(/^export /gm,''),sandbox);
  const ui=sandbox.createIngestionUI({getContext:()=>({projectId:'p1',wellId:'w1',canData:true,canImport:true,route:'data'}),
    repaint(){},refresh:async()=>{},modal:(title,html)=>dialogs.push({title,html}),toast:message=>messages.push(message),go(){}});
  await ui.load();await ui.import();
  return {ui,calls,dialogs,messages};
}

test('导入来源切换不丢失文件和链接，外部链接禁止提交，本地 CSV 仍能进入映射',async()=>{
  const {ui,calls,dialogs,messages}=await importUI();
  assert.match(dialogs.at(-1).html,/<option value="url">外部链接<\/option>/);
  assert.match(dialogs.at(-1).html,/<fieldset[^>]*id="ing-upload-url"[^>]*hidden disabled/);
  const file={name:'strata.csv',size:64,arrayBuffer:async()=>new TextEncoder().encode('well,top,bottom\nJH-01,100,110').buffer};
  const local={hidden:false,disabled:false},external={hidden:true,disabled:true},next={disabled:false};
  const fields={'#ing-upload-local':local,'#ing-upload-url':external,'#ing-upload-next':next};
  const form={id:'ing-upload-start',querySelector:selector=>selector==='[type="submit"]'?next:fields[selector],
    elements:{source:{value:'local'},sourceUrl:{value:'https://example.com/data.csv'},file:{files:[file]},
      wellId:{value:'w1'},objectType:{value:'stratum'},encoding:{value:'utf-8'}}};
  form.elements.source.value='url';
  ui.change({target:{id:'ing-upload-source',value:'url',form}});
  assert.equal(local.hidden,true);assert.equal(local.disabled,true);
  assert.equal(external.hidden,false);assert.equal(external.disabled,false);assert.equal(next.disabled,true);
  await ui.submit({target:form,preventDefault(){}});
  assert.equal(calls.length,1);assert.equal(dialogs.length,1);
  assert.match(messages.at(-1),/暂未开放/);assert.equal(next.disabled,true);
  form.elements.source.value='local';
  ui.change({target:{id:'ing-upload-source',value:'local',form}});
  assert.equal(local.hidden,false);assert.equal(local.disabled,false);
  assert.equal(external.hidden,true);assert.equal(external.disabled,true);assert.equal(next.disabled,false);
  assert.equal(form.elements.file.files[0],file);assert.equal(form.elements.sourceUrl.value,'https://example.com/data.csv');
  await ui.submit({target:form,preventDefault(){}});
  assert.match(dialogs.at(-1).title,/字段映射/);assert.match(dialogs.at(-1).html,/strata.csv/);
  assert.equal(calls.length,1);
});

test('离线预览提供外部链接展示，切回本地仍保留样例导入入口',async()=>{
  const {ui,calls,dialogs}=await importUI(true);
  assert.match(dialogs.at(-1).html,/<option value="url">外部链接<\/option>/);
  assert.match(dialogs.at(-1).html,/data-ing="sample"/);
  const local={},external={},next={};
  const form={querySelector:selector=>({'#ing-upload-local':local,'#ing-upload-url':external,'#ing-upload-next':next})[selector]};
  ui.change({target:{id:'ing-upload-source',value:'url',form}});assert.equal(next.disabled,true);
  ui.change({target:{id:'ing-upload-source',value:'local',form}});assert.equal(next.disabled,false);assert.equal(next.textContent,'导入样例');
  assert.equal(calls.length,1);
});
