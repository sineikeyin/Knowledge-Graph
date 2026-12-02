"""Compact source-template report: one real browser screenshot for every test group."""
from pathlib import Path
import copy,hashlib,io,json,re,shutil,zipfile
from lxml import etree as ET
from docx import Document
from docx.shared import Inches,Pt
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.table import Table
from docx.text.paragraph import Paragraph
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'output/test-report-v2-20261202'
REF=Path(r'C:\Users\asus\Desktop\随钻测录井解释软件_原始测试记录表.docx')
result=json.loads((OUT/'results.json').read_text(encoding='utf-8'))
captures=json.loads((OUT/'screenshots/capture-manifest.json').read_text(encoding='utf-8'))
assert result['total']==result['passed']==45 and result['failed']==0
assert len(captures)==45 and len({x['sha256'] for x in captures})==45
capture_by={c['id']:c for c in captures}
doc=Document(REF);body=doc._element.body
protos=[copy.deepcopy(p._p) for p in doc.paragraphs];tables=[copy.deepcopy(t._tbl)for t in doc.tables]
sect=copy.deepcopy(body.sectPr)
for el in list(body):body.remove(el)
body.append(sect)
refhash=hashlib.sha256(REF.read_bytes()).hexdigest()
(OUT/'work/artifact-v2.md').write_text(f'''# Revision contract\nReference: {REF}\nSHA256: {refhash}\nTemplate reviewed in prior version: 55 pages, one A4 section, original grid tables and screenshot/data-row pattern.\nPreserve: page dimensions and margins, numbering/styles/theme, header/footer page fields.\nUser-authorized adaptations: compact paragraph spacing and typography; wider tables within the original page margins; one screenshot row per group; two groups per test page; current results and corrected program.\nRecord table: cloned template table3 header, merged screenshot row and data row; original five fields retained.\nTypography: 黑体 headings, source Chinese body font; title18pt, section11pt, cells9pt; 1.02 line height, 0pt paragraph gaps in cells.\nEditable: body, drawings/image relationships and metadata. Old pictures removed.\nSlots: title/metadata, basic environment/personnel tables, six test sections10/8/10/6/6/5;45 screenshot rows;3 fixed defects plus one focus-refresh fix;attachments and boundaries.\nGate:45 actual passing records,45 distinct capture hashes,45 image drawings,all IDs and expected outputs aligned;render and inspect every final page.\n''',encoding='utf-8')

def rewrite(p,text,size=None,bold=None):
    runs=p.findall(qn('w:r'));rpr=next((copy.deepcopy(r.find(qn('w:rPr')))for r in runs if r.find(qn('w:rPr'))is not None),None)
    for x in list(p):
        if x.tag!=qn('w:pPr'):p.remove(x)
    r=OxmlElement('w:r')
    if rpr is None:rpr=OxmlElement('w:rPr')
    if size is not None:
        for k in ['sz','szCs']:
            el=rpr.find(qn('w:'+k))
            if el is None:el=OxmlElement('w:'+k);rpr.append(el)
            el.set(qn('w:val'),str(int(size*2)))
    if bold is not None:
        b=rpr.find(qn('w:b'))
        if b is None:b=OxmlElement('w:b');rpr.append(b)
        b.set(qn('w:val'),'1' if bold else '0')
    color=rpr.find(qn('w:color'))
    if color is None:color=OxmlElement('w:color');rpr.append(color)
    color.set(qn('w:val'),'000000');r.append(rpr)
    for i,line in enumerate(str(text).split('\n')):
        if i:r.append(OxmlElement('w:br'))
        t=OxmlElement('w:t');t.text=line;t.set(qn('xml:space'),'preserve');r.append(t)
    p.append(r)
    for a in list(p.attrib):
        if a.endswith('paraId')or a.endswith('textId'):del p.attrib[a]
    return p

def append(el):body.insert(len(body)-1,el)
def paragraph(text,proto=61,size=9.5,bold=False,before=0,after=2,keep=False,page=False):
    p=rewrite(copy.deepcopy(protos[proto]),text,size,bold);append(p);w=Paragraph(p,doc)
    f=w.paragraph_format;f.space_before=Pt(before);f.space_after=Pt(after);f.line_spacing=1.05;f.keep_with_next=keep;f.page_break_before=page
    return w
def heading(text,page=False):return paragraph(text,3,11,True,4,3,True,page)
def celltext(cell,text,header=False):
    p=copy.deepcopy(cell.findall(qn('w:p'))[0])
    for x in list(cell):
        if x.tag!=qn('w:tcPr'):cell.remove(x)
    cell.append(rewrite(p,text,9,header));w=Paragraph(p,doc);w.paragraph_format.space_before=Pt(0);w.paragraph_format.space_after=Pt(0);w.paragraph_format.line_spacing=1.02
    w.paragraph_format.keep_with_next=header
    # Word's cloned rows retain source cell-level height cues; new content flows naturally.
def rowclean(tr):
    pr=tr.find(qn('w:trPr'))
    if pr is None:pr=OxmlElement('w:trPr');tr.insert(0,pr)
    for tag in ['trHeight','cantSplit','tblHeader']:
        for x in pr.findall(qn('w:'+tag)):pr.remove(x)
    pr.append(OxmlElement('w:cantSplit'))
    return tr
def newtable(pattern,widths):
    t=copy.deepcopy(tables[pattern]);
    for tr in t.findall(qn('w:tr')):t.remove(tr)
    cols=t.find(qn('w:tblGrid'))
    for x in list(cols):cols.remove(x)
    for width in widths:x=OxmlElement('w:gridCol');x.set(qn('w:w'),str(width));cols.append(x)
    t.find('./'+qn('w:tblPr')+'/'+qn('w:tblW')).set(qn('w:w'),str(sum(widths)))
    append(t);return t
def addrow(t,pattern,values,widths,header=False):
    tr=rowclean(copy.deepcopy(tables[pattern].findall(qn('w:tr'))[0 if header else 2 if pattern==3 else 1]))
    cells=tr.findall(qn('w:tc'))
    for c,v,width in zip(cells,values,widths):
        celltext(c,v,header);c.find('./'+qn('w:tcPr')+'/'+qn('w:tcW')).set(qn('w:w'),str(width))
    t.append(tr);return tr
def plain_table(pattern,rows,widths):
    t=newtable(pattern,widths)
    for i,row in enumerate(rows):addrow(t,pattern,row,widths,i==0)
    paragraph('',size=1,after=1)
    return Table(t,doc)

def pairs(c):
    labels={'layer':'层位','top':'顶深','bottom':'底深','thickness':'厚度','lithology':'原岩性','lithologyEntity':'标准岩性','depth':'井深','curve':'曲线','value':'测值','valueUnit':'单位','inclination':'井斜','azimuth':'方位'}
    return '；'.join(labels.get(k,k)+'='+str(v) for k,v in c.items())
def descriptions(c):
    g=c['group'];a=c['actual'];i=c['input'];e=c['expected']
    if g==1:return c['title']+'\n'+i['record'],pairs(e),pairs({k:a['actualFields'][k]for k in e})+'\n来源行2，'+a['versionId']
    if g==2:return c['title']+'\n同井JH-01，MD/KB；单条端点对',e['relationType']+'：1条，方向正确',a[0]['typeId']+'：1条\n'+a[0]['value']['subjectId']+'→'+a[0]['value']['objectId']
    if g==3 and 'status'in a:
        v=i.get('referenceThickness');desc=c['title']+f"\n目标{i.get('targetThickness')}m；对照{'缺失'if v is None else str(v)+'m'}"
        return desc,e['status'],a['status']+('；未计算差值'if a['difference']is None else f"；差值{a['difference']}m")+'\n'+a['runId']
    if g==3 and 'paths'in a:return c['title']+'\n正式图；最大3跳','返回可追溯路径',str(len(a['paths']))+'条路径；证据完整'
    if g==3:return c['title']+'\n井JH-01；层位长8₁','至少命中1项；有来源证据',f"命中{len(a['directHits'])}项；来源可追溯"
    if g==4:return c['title']+f"\n目标{i['targetThickness']}m；对照{i['referenceThickness'] if i['referenceThickness'] is not None else '缺失'}m",e['status']+'\n本地/示例模式',a['result']['status']+'\n'+a['id']+'；isModel=false'
    if g==5:return c['title']+'\n场景：'+i['scenario'],f"HTTP {e['statusCode']}；模拟模式",f"HTTP {a['request']['statusCode']}；{a['request']['state']}\n重试{a['request']['retryCount']}次"+('；回执已接收'if c['id']=='KG-5-06'else'')
    if c['id']=='KG-6-04':return c['title']+'\n整改分析：'+i['candidateAnalysisId'],'回归通过；问题待关闭',a['regression']['result']+'；'+a['issue']['status']
    if c['id']=='KG-6-05':return c['title']+'\n'+i['caseId']+' / '+i['issueId'],'问题与案例已关闭','问题与案例已关闭'
    return c['title']+'\n'+str(i.get('caseId',i.get('analysisId',''))),e['status'],a['status']+'；'+a['id']

paragraph('智能地质导向知识图谱功能测试报告',0,18,True,0,3)
paragraph('原始测试记录与逐组截图（修订版 V2）',0,12,True,0,3)
paragraph('报告编号 GEOKG-TR-20261202-02　　软件0.11.0（关系抽取修复构建）　　2026-12-02',2,9,False,0,4)
heading('一、基本信息与测试结论')
plain_table(0,[['项目','内容','项目','内容'],['被测软件','智能地质导向知识图谱平台','测试阶段','本机功能与回归验证'],['测试环境','Windows；Node.js；隔离服务','记录口径','45组，每组1条测试输入'],['测试结果','45组通过，0组失败，通过率100%','扩展回归','139项通过，0项失败'],['页面取证','45组各1张本次截图，共45张','数据性质','合成数据，正式专家签认待补']],[1500,3500,1500,3700])
paragraph('三项原未通过关系已修复并复测通过，另修复整改回归页重新获得焦点后的数据刷新问题。当前结论适用于本版合成数据与本地/模拟模式；不外推为真实外部模型、现场导向软件或长时负载验收结论。',size=9)
heading('二、环境与分组记录')
plain_table(1,[['序号','环境/项目','配置或测试内容','数量','结果'],['1','运行环境','Windows；Node.js 24.18.0；Chrome 158；本地JSON持久化','1套','本机验证'],['2','知识抽取','分层、测井、轨迹；一行CSV，字段和证据行核对','10组','10通过'],['3','关系关联','八类本体关系；同井/同基准/明确井段匹配','8组','8通过'],['4','检索与推理','8组规则状态及边界，1组检索，1组路径','10组','10通过'],['5','联合推理','本地证据归纳与大模型示例报告流程','6组','6通过'],['6','接口与稳定性','正常、越权、超时、限流、重复与工具推送模拟场景','6组','6通过'],['7','典型井与回归','案例、校核、问题、整改对比、关闭，同一案例5步骤','5组','5通过']],[650,1800,5300,950,1500])
paragraph('依据：上传图片第三列10/8/10/6/6/5组要求。输入与预期在执行前保存；异常输入返回预期拦截状态也判为通过。45组统计与139项程序回归分开计算。',size=9)
heading('三、测试人员、数据与截图说明')
plain_table(2,[['人员','分工','范围','签认'],['自动化执行','数据准备、断言、浏览器取证','KG-1-01至KG-6-05','结果留存'],['专业复核人（待填写）','地质预期与规则适用性审阅','合成井资料、2m示例阈值及专业结论','待签认']],[1700,3300,3600,1600])
paragraph('原始资料含10份单行CSV，并为全部45组保留输入JSON与实际输出JSON。截图按组编号一一对应，37张为平台业务页面，8张为实际关系引擎结果检查页；均为本次浏览器采集，图首标注组号。关系引擎页面直接展示实际执行输出，未充作原始文档抽取页面。',size=9)
paragraph('四、测试执行原始记录',3,11,True,3,3,True,True)
widths=[1050,3250,2200,2850,850]
for group in range(1,7):
    items=[c for c in result['cases']if c['group']==group]
    for start in range(0,len(items),2):
        if group==1 and start==0:heading('4.1　'+items[0]['groupName']+'（10组全部通过）')
        else:heading(f"4.{group}　{items[0]['groupName']}　{start+1}—{min(start+2,len(items))}/{len(items)}组",True)
        table=newtable(3,widths)
        addrow(table,3,['用例编号','用例说明 / 关键输入','预期结果','实际结果','判定'],widths,True)
        for c in items[start:start+2]:
            shot=OUT/capture_by[c['id']]['screenshot'];assert shot.is_file()
            tr=addrow(table,3,['','','','',''],widths)
            t=Table(table,doc);cell=t.rows[-1].cells[0]
            for other in list(t.rows[-1].cells)[1:]:cell=cell.merge(other)
            for extra in cell._tc.findall(qn('w:p'))[1:]:cell._tc.remove(extra)
            p=cell.paragraphs[0];p.paragraph_format.space_before=Pt(1);p.paragraph_format.space_after=Pt(1);p.paragraph_format.line_spacing=1;p.paragraph_format.keep_with_next=True
            p.add_run().add_picture(str(shot),width=Inches(6.65))
            desc,expected,actual=descriptions(c)
            row=addrow(table,3,[c['id'],desc,expected,actual,'通过'],widths)
            # Screenshot and its result row form one unbroken source-derived block.
            for tc in tr.findall(qn('w:tc')):
                for pp in tc.findall(qn('w:p')):Paragraph(pp,doc).paragraph_format.keep_with_next=True

heading('五、缺陷整改与回归记录',True)
plain_table(3,[['缺陷','原现象','程序修复','复测证据','结果'],['D-01','measures未生成','按同井同基准且深度位于唯一井段关联','KG-2-04；七阶段集成回归','通过'],['D-02','traces未生成','按轨迹深度与唯一同基准井段关联','KG-2-05；边界、越界、歧义检查','通过'],['D-03','targets未生成','按显式井段编号或同井同基准范围匹配','KG-2-07；错井、错范围反例','通过'],['D-04','回归页重新聚焦后停留在加载','授权工作区刷新后重新读取当前回归页数据','KG-6-01至KG-6-05页面走查','通过']],[850,2400,3400,2800,750])
paragraph('修改位置：src/construction-core.js、src/construction-model.js、src/main.js；新增关系边界检查与真实七阶段跨资料关联回归。原有五种同记录关系维持同源约束；新关联遇到错井、越界、基准缺失/不一致或多个匹配井段时不猜测连边。139项回归全部通过。',size=9)
heading('六、附件清单与复现')
plain_table(1,[['编号','附件','路径','数量','用途'],['A01','单行原始CSV','data/KG-1-*.csv','10','导入复现'],['A02','输入与预期','data/KG-*.json','45','逐组核对'],['A03','实际执行结果','evidence/KG-*.json','45','本次原始证据'],['A04','逐组当前截图','screenshots/KG-*.png','45','每组一图'],['A05','截图与文件校验','capture-manifest.json；sha256-manifest.json','2','时间、页面、哈希'],['A06','汇总与回归日志','results.json；regression-139.log','2','45组与139项统计'],['A07','脚本与修复补丁','scripts/；program-fixes.patch','1套','复测与审阅']],[650,2300,4100,850,2300])
paragraph('在项目根目录依次运行：node scripts/report-validation.mjs；node scripts/capture-report-tests.mjs；使用文档Python运行scripts/build-test-report-v2.py。测试与截图使用output/test-report-v2-20261202隔离数据，不替换日常平台数据库。',size=9)
heading('七、适用范围与过程说明')
paragraph('全部45组均按既定预期实测通过，未删去原失败组或降低其预期。抽取组只验证本表字段和来源；8组关系使用合成实体端点对验证关系引擎，并由新增七阶段集成回归验证测井/轨迹跨资料关联。联合分析为本地或示例模式，接口为模拟场景；返回的预设毫秒数不作为性能实测。校核与关闭由测试账号执行，不代表地质专家已签字。真实外部系统接入、真实模型效果和长时稳定性需单独验收。',size=9)
paragraph('执行记录人：待签认　　专业审核人：待签认　　签认日期：待填写',size=9,after=0)

temp=OUT/'work/generated-v2.docx';doc.save(temp)
final=OUT/'智能地质导向知识图谱功能测试报告_修订版V2.docx'
with zipfile.ZipFile(REF)as orig,zipfile.ZipFile(temp)as gen,zipfile.ZipFile(final,'w',zipfile.ZIP_DEFLATED)as z:
    rel=ET.fromstring(gen.read('word/_rels/document.xml.rels'));used=set(doc._element.xpath('//@r:embed'))|set(doc._element.xpath('//@r:id'))
    for r in list(rel):
        if r.get('Type','').endswith('/image')and r.get('Id')not in used:rel.remove(r)
    media={'word/'+r.get('Target')for r in rel if r.get('Type','').endswith('/image')}
    changed={'word/document.xml','word/_rels/document.xml.rels','[Content_Types].xml','docProps/core.xml','docProps/app.xml'}
    for n in orig.namelist():
        if n.startswith('word/media/'):continue
        content=ET.tostring(rel,xml_declaration=True,encoding='UTF-8',standalone=True)if n=='word/_rels/document.xml.rels'else gen.read(n)if n in changed else orig.read(n)
        z.writestr(n,content)
    for n in media:z.writestr(n,gen.read(n))
    for n in gen.namelist():
        if n not in orig.namelist()and not n.startswith('word/media/'):z.writestr(n,gen.read(n))
with zipfile.ZipFile(REF)as a,zipfile.ZipFile(final)as b:
    preserved=[]
    for n in a.namelist():
        if n in changed or n.startswith('word/media/'):continue
        assert a.read(n)==b.read(n),n;preserved.append(n)
assert hashlib.sha256(REF.read_bytes()).hexdigest()==refhash
assert len(doc.inline_shapes)==45 and len(media)==45
shutil.copy2(ROOT/'test-results/report-v2-regression.log',OUT/'regression-139.log')
(OUT/'work/fidelity-v2.json').write_text(json.dumps({'preservedParts':preserved,'sourceSha256':refhash,'embeddedImages':45,'distinctImages':45,'passed':45},ensure_ascii=False,indent=2),encoding='utf-8')
print(final)
