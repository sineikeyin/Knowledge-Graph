from pathlib import Path
import hashlib,json,re,shutil,subprocess,zipfile
from docx import Document
from pypdf import PdfReader
from PIL import Image
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'output/test-report-v2-20261202'
result=json.loads((OUT/'results.json').read_text(encoding='utf-8'))
captures=json.loads((OUT/'screenshots/capture-manifest.json').read_text(encoding='utf-8'))
assert result['total']==result['passed']==45 and result['failed']==0
assert [g['count']for g in result['groups']]==[10,8,10,6,6,5]
assert len(captures)==45 and len({c['id']for c in captures})==45 and len({c['sha256']for c in captures})==45
assert {c['id']for c in captures}=={c['id']for c in result['cases']}
for c in captures:
    p=OUT/c['screenshot'];assert p.is_file()
    assert hashlib.sha256(p.read_bytes()).hexdigest()==c['sha256']
    assert Image.open(p).size==(1440,850) and not c['pageErrors']
for c in result['cases']:
    inp=json.loads((OUT/c['dataFile']).read_text(encoding='utf-8'));actual=json.loads((OUT/c['evidenceFile']).read_text(encoding='utf-8'))
    assert inp['id']==actual['id']==c['id']and inp['expected']==c['expected']and actual['pass']
    assert actual['actual']==c['actual']
doc=OUT/'智能地质导向知识图谱功能测试报告_修订版V2.docx'
d=Document(doc);assert len(d.inline_shapes)==45
with zipfile.ZipFile(doc)as z:
    assert len([n for n in z.namelist()if n.startswith('word/media/')])==45
text='\n'.join(c.text for t in d.tables for r in t.rows for c in r.cells)
assert all(c['id']in text for c in result['cases'])
pdf=PdfReader(OUT/'work/report-v2-delivery.pdf');assert len(pdf.pages)==25
assert sum(len(p.images)for p in pdf.pages)==45
assert all(len(p.extract_text())>100 for p in pdf.pages)
logbytes=(OUT/'regression-139.log').read_bytes()
log=logbytes.decode('utf-16'if logbytes.startswith((b'\xff\xfe',b'\xfe\xff'))else'utf-8-sig')
assert re.search(r'pass\s+139',log)and re.search(r'fail\s+0',log)
(OUT/'regression-139.log').write_text(log,encoding='utf-8')
(OUT/'scripts').mkdir(exist_ok=True)
for name in ['report-validation.mjs','capture-report-tests.mjs','build-test-report-v2.py','package-test-report-v2.py']:shutil.copy2(ROOT/'scripts'/name,OUT/'scripts'/name)
tracked=['src/construction-core.js','src/construction-model.js','src/main.js','tests/construction.test.mjs','tests/run.mjs','首页预览.html']
patch=subprocess.run(['git','diff','--',*tracked],cwd=ROOT,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True).stdout
test='tests/relation-association.test.mjs';lines=(ROOT/test).read_text(encoding='utf-8').splitlines()
patch+=(f'diff --git a/{test} b/{test}\nnew file mode 100644\n--- /dev/null\n+++ b/{test}\n@@ -0,0 +1,{len(lines)} @@\n'+''.join('+'+line+'\n'for line in lines)).encode('utf-8')
(OUT/'program-fixes.patch').write_bytes(patch)
for name in tracked+[test]:
    dest=OUT/'program-files'/name;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(ROOT/name,dest)
shutil.copy2(OUT/'screenshots/capture-manifest.json',OUT/'capture-manifest.json')
(OUT/'数据与复现说明.txt').write_text('''修订版V2：2026-12-02。6项45组，每组一条输入，全部通过。\n三项关系缺陷已在实际程序中修复，并补充错井、越界、基准缺失或冲突、歧义井段及七阶段跨资料发布回归。另修复整改回归页重新聚焦后加载状态不恢复的问题。139项程序回归全部通过。\n45张截图均在本次隔离环境中采集：37张平台业务页面，8张实际关系引擎结果检查页；图首包含组号。JSON输入、预期、实际输出和截图按同编号一一对应。\n模型/指令端点对为合成对象；联合分析为本地或示例模式，目标软件为模拟回执。校核与关闭使用测试账号，不代表现场专家签认。\n在项目根目录依次执行：\nnode scripts/report-validation.mjs\nnode scripts/capture-report-tests.mjs\n文档Python运行 scripts/build-test-report-v2.py\n文档Python运行 scripts/package-test-report-v2.py\n浏览器脚本使用独立无头Chrome与本机5191端口，不读取个人浏览器配置；GEOKG_NODE_MODULES可指定Playwright模块目录。脚本依赖项目原有src/server等目录，请放在原项目scripts目录执行。\nprogram-fixes.patch为本次相关源文件差异，program-files为修复后文件副本；当前项目工作区已应用修复。模板和日常运行数据库未被替换。\n''',encoding='utf-8')
files=[]
for folder in ['data','evidence','screenshots','scripts','program-files']:files.extend(p for p in sorted((OUT/folder).rglob('*'))if p.is_file())
files.extend([OUT/'results.json',OUT/'regression-139.log',OUT/'capture-manifest.json',OUT/'program-fixes.patch',OUT/'数据与复现说明.txt'])
manifest={p.relative_to(OUT).as_posix():{'sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'bytes':p.stat().st_size}for p in files}
(OUT/'sha256-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8');files.append(OUT/'sha256-manifest.json')
bundle=ROOT/'output/test-report-data-v2.zip'
with zipfile.ZipFile(bundle,'w',zipfile.ZIP_DEFLATED)as z:
    for p in files:z.write(p,p.relative_to(OUT))
with zipfile.ZipFile(bundle)as z:assert z.testzip()is None
qa={'pages':25,'pagesVisuallyInspected':25,'cases':45,'passed':45,'failed':0,'regressionPassed':139,'embeddedScreenshots':45,'distinctScreenshots':45,'businessPages':37,'relationResultPages':8,'docxSha256':hashlib.sha256(doc.read_bytes()).hexdigest(),'zipSha256':hashlib.sha256(bundle.read_bytes()).hexdigest(),'zipFiles':len(files)}
(OUT/'work/final-qa-v2.json').write_text(json.dumps(qa,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'report':str(doc),'bundle':str(bundle),'qa':qa},ensure_ascii=False,indent=2))
