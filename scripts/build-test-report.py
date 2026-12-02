"""Populate the supplied native Word table patterns; retain template page/style/footer parts."""
import copy, hashlib, io, json, os, platform, shutil, zipfile
from pathlib import Path
from lxml import etree as ET
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt
from docx.table import Table
from docx.text.paragraph import Paragraph

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'output/test-report-20261202'
REF=Path(r'C:\Users\asus\Desktop\随钻测录井解释软件_原始测试记录表.docx')
data=json.loads((OUT/'results.json').read_text(encoding='utf-8'))
doc=Document(REF); body=doc._element.body
paras=[copy.deepcopy(p._p) for p in doc.paragraphs]
tables=[copy.deepcopy(t._tbl) for t in doc.tables]
sect=copy.deepcopy(body.sectPr)
for e in list(body): body.remove(e)
body.append(sect)

def replace(p,text):
    # Clone paragraph/run formatting, replace only content-bearing spans.
    run=next((r for r in p.findall(qn('w:r')) if r.find(qn('w:rPr')) is not None),None)
    rp=copy.deepcopy(run.find(qn('w:rPr'))) if run is not None else None
    for e in list(p):
        if e.tag!=qn('w:pPr'): p.remove(e)
    r=OxmlElement('w:r')
    if rp is not None:r.append(rp)
    for i,line in enumerate(str(text).split('\n')):
        if i:r.append(OxmlElement('w:br'))
        t=OxmlElement('w:t');t.text=line;t.set(qn('xml:space'),'preserve');r.append(t)
    p.append(r)
    # IDs must be unique across cloned patterns.
    for a in list(p.attrib):
        if a.endswith('paraId') or a.endswith('textId'):del p.attrib[a]
    return p

def para(text,idx=61,break_before=False):
    p=replace(copy.deepcopy(paras[idx]),text)
    if break_before:
        pp=p.find(qn('w:pPr'))
        if pp is None:pp=OxmlElement('w:pPr');p.insert(0,pp)
        pp.append(OxmlElement('w:pageBreakBefore'))
    body.insert(len(body)-1,p);return Paragraph(p,doc)

def fill_cell(cell,text):
    ps=cell.findall(qn('w:p'));p=copy.deepcopy(ps[0]) if ps else OxmlElement('w:p')
    for e in list(cell):
        if e.tag!=qn('w:tcPr'):cell.remove(e)
    replace(p,text);cell.append(p)
    for r in p.findall(qn('w:r')):
        rp=r.find(qn('w:rPr'))
        if rp is None:rp=OxmlElement('w:rPr');r.insert(0,rp)
        sz=rp.find(qn('w:sz'))
        if sz is None:sz=OxmlElement('w:sz');rp.append(sz)
        sz.set(qn('w:val'),'20')

def table(pattern,rows):
    tbl=copy.deepcopy(tables[pattern]);trs=tbl.findall(qn('w:tr'))
    header=copy.deepcopy(trs[0]);row_pattern=copy.deepcopy(trs[2] if pattern==3 else trs[1])
    for tr in trs:tbl.remove(tr)
    for i,values in enumerate(rows):
        tr=copy.deepcopy(header if i==0 else row_pattern)
        # Fixed row heights and pagination from source must not truncate new content.
        pr=tr.find(qn('w:trPr'))
        if pr is None:pr=OxmlElement('w:trPr');tr.insert(0,pr)
        for tag in ['trHeight','cantSplit','tblHeader']:
            for h in pr.findall(qn('w:'+tag)):pr.remove(h)
        pr.append(OxmlElement('w:cantSplit'))
        if i==0 and pattern!=3:pr.append(OxmlElement('w:tblHeader'))
        cells=tr.findall(qn('w:tc'))
        for c,t in zip(cells,values):fill_cell(c,t)
        tbl.append(tr)
    if pattern==3:
        widths=[1000,2600,1700,2750,900]
        for col,w in zip(tbl.findall('./'+qn('w:tblGrid')+'/'+qn('w:gridCol')),widths):col.set(qn('w:w'),str(w))
        for tr in tbl.findall(qn('w:tr')):
            for tc,w in zip(tr.findall(qn('w:tc')),widths):tc.find('./'+qn('w:tcPr')+'/'+qn('w:tcW')).set(qn('w:w'),str(w))
    body.insert(len(body)-1,tbl)
    return Table(tbl,doc)

def js(x):return json.dumps(x,ensure_ascii=False,separators=(',',':'))
def status(c):return '通过' if c['pass'] else '不通过'
def actual(c):
    a=c['actual']
    if not c['pass']:return '实际生成 0 条关系；预期 1 条。\n'+c['error'].split('\n')[0]
    if c['group']==1:return '字段对照通过；'+js({k:a['actualFields'][k] for k in c['expected']})+'\n证据行 2；版本 '+a['versionId']
    if c['group']==2:return '生成 1 条 '+a[0]['typeId']+' 关系；方向符合预期。'
    if c['group']==3:
        if 'status' in a:return 'status='+a['status']+'；'+('厚度差未计算' if a.get('difference') is None else 'difference='+str(a['difference'])+' m')
        if 'paths' in a:return '返回 '+str(len(a['paths']))+' 条路径，端点及关系证据存在。'
        return '检索命中 '+str(len(a['directHits']))+' 条，证据版本可追溯。'
    if c['group']==4:return a['id']+'；status='+a['result']['status']+'；isModel=false；'+a['result']['conclusion']['title']
    if c['group']==5:return '模拟状态码 '+str(a['request']['statusCode'])+'；'+a['request']['state']+'；重试 '+str(a['request']['retryCount'])+' 次。'+(' 回执：'+a['receipt']['status'] if a.get('receipt') and c['id']=='KG-5-06' else '')
    if c['id']=='KG-6-04':return '回归：'+a['regression']['result']+'；问题：'+a['issue']['status']
    if c['id']=='KG-6-05':return '问题及案例：已关闭。'
    return '状态：'+a['status']+'；记录 '+a['id']

para('智能地质导向知识图谱平台',0)
para('功能测试报告与原始记录（第一版）',0)
para('Software Test Report and Raw Record',1)
para('报告编号：GEOKG-TR-20261202-01　　软件版本：0.11.0',2)
para('一、基本信息',3)
table(0,[['项目','内容','项目','内容'],['需测软件名称','智能地质导向知识图谱平台','版本号/构建号','0.11.0（当前工作区）'],['测试类别','功能、规则、接口及稳定性场景','测试阶段','开发验证，第一版'],['测试执行日期','2026年12月2日；各组UTC时间见原始JSON','测试地点','Windows本机隔离环境'],['委托方','待填写','记录人','自动化执行；正式签名待补']])
para('本次结论：45组、每组1条测试输入，42组通过，3组不通过，组通过率93.33%。另运行原有134项自动化检查，全部通过；两组统计独立，不合并计算。当前证据不足以作出全部六项正式验收通过结论。',61)
para('未通过项为三种关系自动抽取缺失。真实大模型、真实目标导向软件、长时稳定性及专家签认尚未验证。报告附项目已有页面截图作为功能位置参考，本次执行依据为逐组JSON输出，截图不作为本次运行的取证。',61)
para('测试要求与分组口径',7)
table(3,[['项目','测试内容','图片要求','本版组数','结果'],*[[str(i+1),g['name'],f"不少于{g['count']}组",str(g['count']),f"{g['passed']}/{g['count']}通过"] for i,g in enumerate(data['groups'])]])
para('依据：用户提供的《测试内容.png》第三列；依次为10、8、10、6、6、5组，共45组，并要求测试报告1份。图片中的2026/12/10为计划信息，不作为本次执行日期。',61)
para('二、测试环境记录',4,True)
table(1,[['序号','环境项','配置/版本','数量','确认时间'],['1','被测环境','Windows本机；当前项目工作区；隔离服务127.0.0.1:5190','1','2026-12-02'],['2','运行库','Node.js '+os.environ.get('REPORT_NODE_VERSION','24.18.0'),'1','2026-12-02'],['3','数据持久化','本地JSON状态；隔离目录work/instance；未替换日常使用数据','1','2026-12-02'],['4','测试工具','Node assert；实际导入/治理/抽取/图谱/规则/联调/回归模块','1','2026-12-02'],['5','资料范围','10份单行CSV；45份分组输入JSON；全部合成测试数据','45组','2026-12-02'],['6','外部服务','大模型与目标软件连接未用于本次真实外部联调','0','2026-12-02'],['7','页面图像','项目docs目录既有截图；非本次运行截图','6张','来源见附件']])
para('三、测试人员与分工',5)
table(2,[['姓名','角色/分工','负责模块或用例编号','备注'],['待签认','测试执行与结果归档','KG-1-01至KG-6-05','本次由自动化脚本执行'],['待签认','地质专业复核','抽取预期、关系与规则适用性','需对合成数据及阈值签认'],['待签认','软件接口与现场联调','真实模型、智能体与导向软件','需要现场系统及回执补测']])
para('数据补充与修正规则',7)
para('新增10份每份仅一条记录的原始CSV，覆盖分层、GR/RT/AC测井、轨迹，补齐井号、单位、MD/TVD及KB基准；分层补充小数厚度、缺失厚度推导和英尺换算。新增8组实体关系端点、10组检索规则输入、6组联合分析输入、6组联调场景、5步单案例整改链，共45组输入JSON。没有删除现有用户资料。',61)
para('数据中的JH-01/JH-02及模型、指令均为合成对象，不表示真实井。关系组中的模型和指令以单条端点对输入关系函数，尚未证明原始文档导入能力。规则厚度对属于同一组对照输入；整改各步骤复用同一案例，计数为5个测试组，不能解释成5口现场井。',61)
para('判定口径',7)
para('每组预期在执行前写入独立输入文件；异常场景按预期拦截或返回状态即判通过。抽取组只核对本表列出的预期字段及来源行，不将10条合成记录的通过率表述为生产资料整体准确率。截图仅说明页面位置；每组实际值、任务/版本标识及错误信息以evidence目录原始输出为准。',61)
para('四、测试执行原始记录',6,True)
screens=['验收-知识构建.png','验收-图谱管理.png','验收-检索推理.png','09大模型示例结果.png','11稳定性.png','验收-整改回归.png']
for group in range(1,7):
    items=[c for c in data['cases'] if c['group']==group]
    if group>1:para(f'4.{group}　{items[0]["groupName"]}',7,True)
    else:para('4.1　'+items[0]['groupName'],7)
    para(f'本项共{len(items)}组，每组1条输入；通过{sum(c["pass"] for c in items)}组。适用范围：'+('关系抽取函数单记录验证。' if group==2 else items[0]['scope']+'。'),61)
    for item_index,c in enumerate(items):
        caption=para(c['id']+'　'+c['title'],8,break_before=item_index>0 and item_index%2==0)
        caption.paragraph_format.keep_with_next=True
        inp=js(c['input'])
        if group==1:inp=c['input']['record']+'\n原件：'+c['input']['rawFile']
        desc='输入：'+inp+'\n步骤：'+c['steps']
        ct=table(3,[['用例编号','用例说明','预期结果','实际结果','判定'],[c['id'],desc,js(c['expected']),actual(c),status(c)]])
        for tr in ct.rows:
            for tc in tr.cells:
                for p in tc.paragraphs:p.paragraph_format.keep_with_next=True
        para('数据附件：'+c['dataFile']+'；原始输出：'+c['evidenceFile']+'；页面参考：图4-'+str(group)+'（本项共用）。\n边界：'+c['scope'],61)
    figure_title=para('图4-'+str(group)+'　'+items[0]['groupName']+'页面参考',8)
    figure_title.paragraph_format.keep_with_next=True
    img=ROOT/'docs'/screens[group-1];target=OUT/'screenshots'/f'FIG-4-{group}-{screens[group-1]}'
    shutil.copy2(img,target)
    p=para('',61);p.paragraph_format.keep_with_next=True;p.add_run().add_picture(str(img),width=Inches(6.2))
    source_note=para('来源：项目docs/'+screens[group-1]+'，为项目既有功能验收或模块实现资料。此图为历史页面示意，不对应本次KG用例的任务编号、数量或实测状态；本次截图采集因浏览器URL无法可靠确认而停止。',61)
    source_note.paragraph_format.keep_with_next=True
    para('本项证据定位：'+('；'.join(c['id'] for c in items))+'。每组输入、预期和实际结果均可在同编号JSON中核查。',61)
para('五、异常与缺陷原始记录',62,True)
table(3,[['缺陷编号','触发用例及现象','预期行为','处理建议','状态'],['D-01','KG-2-04：measures实际0条','测井记录关联所属井段，1条','补充深度与井段范围匹配；不能仅凭同一井号自动连边','待整改'],['D-02','KG-2-05：traces实际0条','轨迹点关联对应井段，1条','补充轨迹深度与井段关联及基准一致校验','待整改'],['D-03','KG-2-07：targets实际0条','导向指令关联目标井段，1条','明确interval标识映射，增加指令目标关系抽取','待整改']])
para('三个缺陷由同一实现边界触发：src/construction-core.js中的kcRelations只支持belongs、intersects、has_lithology、issued_for、applies五种关系。其余三种虽在本体中定义，抽取时被过滤。未通过结果已保留，未为提高通过率删掉对应数据；本次仅补数据与报告，没有改写业务代码。',61)
para('六、附件清单（截图、日志、脚本、数据）',64)
table(1,[['序号','附件类别','位置与内容','数量','用途'],['A01','原始数据','data/KG-1-01.csv至KG-1-10.csv，每份1行','10','导入复现'],['A02','分组测试输入','data/KG-*.json；预期值独立列出','45','分组复测'],['A03','实际执行输出','evidence/KG-*.json；含pass、actual、error、time','45','本次原始证据'],['A04','结果汇总','results.json；源文件与任务、版本信息','1','统计与追溯'],['A05','页面参考图','screenshots/FIG-4-1至FIG-4-6','6','历史页面示意'],['A06','执行脚本','scripts/report-validation.mjs、build-test-report.py','2','重复验证与报告生成'],['A07','基线日志','baseline-134.log','1','134项原有检查'],['A08','数据调整与说明','数据说明.txt、sha256-manifest.json','2','数据规则与文件完整性']])
para('七、过程说明与偏差记录',65,True)
para('1. 本版组数满足图片要求；用例范围按当前已有功能展开。上传模板中的原软件名称、井名、244条记录及原通过结论已替换，不继承其测试结论、人员、地点与时间。',61)
para('2. 所有新增数据为合成测试数据。正确厚度按底深减顶深确定；10ft=3.048m，避免把英尺当米；深度基准不一致和缺失厚度单独作为异常输入保留。抽取测试并未覆盖任意格式文本、扫描文档或真实现场噪声。',61)
para('3. 联合分析以本地证据归纳及大模型示例模式验证流程，isModel=false；真实大模型推理准确性未验证。接口6组验证的是模拟状态与链路记录，预设毫秒数不作为真实性能指标，不能表述为真实目标软件收到了数据。',61)
para('4. 校核与关闭由测试账号按合成预期操作。系统审核留痕存在不等于地质专家已经签认，正式人员及签名留待补充。回归修正仅代表测试输入11m到9m的预设变化，不构成真实现场问题闭环。',61)
para('5. 本次浏览器截图采集受工具限制停止：工具无法可靠确定当前浏览器URL。已附项目历史页面参考图，并对每图标注来源；需补拍45组当前结果页面及必要的滚动区细节，才能作为完整现场取证版。',61)
para('6. 长时运行、连续调用、真实断网恢复、并发负载、外部接口故障注入及真实模型服务响应不在本次45条数据的实测范围内。第5项暂以6个模拟场景满足分组准备要求，正式稳定性结论待补测。',61)
para('7. 复测方法：在项目根目录运行 node scripts/report-validation.mjs；结果写入output/test-report-20261202。加 --serve 可启动127.0.0.1:5190隔离实例查看所测记录；不要与正在运行的同端口测试实例并行。',61)
para('第一版结论与后续条件',7)
para('本版可用于审阅测试范围、数据和缺陷。完成D-01至D-03整改并复测、补拍当前页面截图、接入真实大模型和目标软件完成联调及稳定性测试，并由专业人员审核签认后，再形成正式验收报告。',61)
para('测试执行人：________________　专业审核人：________________\n签认日期：__________________　委托方代表：________________',61)

# Write via the object model, then preserve untouched package parts byte-for-byte.
temp=OUT/'work/generated.docx';doc.save(temp)
final=OUT/'智能地质导向知识图谱功能测试报告_第一版.docx'
with zipfile.ZipFile(REF) as orig,zipfile.ZipFile(temp) as gen,zipfile.ZipFile(final,'w',zipfile.ZIP_DEFLATED) as z:
    relroot=ET.fromstring(gen.read('word/_rels/document.xml.rels'))
    used=set(doc._element.xpath('//@r:embed'))|set(doc._element.xpath('//@r:id'))
    # Remove unused historical image relationships and assets from the unrelated source report.
    for r in list(relroot):
        if r.get('Type','').endswith('/image') and r.get('Id') not in used:relroot.remove(r)
    media=set('word/'+r.get('Target') for r in relroot if r.get('Type','').endswith('/image'))
    changed={'word/document.xml','word/_rels/document.xml.rels','[Content_Types].xml','docProps/core.xml','docProps/app.xml'}
    for name in orig.namelist():
        if name.startswith('word/media/'):continue
        if name in changed:
            content=ET.tostring(relroot,xml_declaration=True,encoding='UTF-8',standalone=True) if name=='word/_rels/document.xml.rels' else gen.read(name)
        else:content=orig.read(name)
        z.writestr(name,content)
    for name in media:z.writestr(name,gen.read(name))
    # Include any non-media additions if generated drawing support adds them.
    for name in gen.namelist():
        if name not in orig.namelist() and not name.startswith('word/media/'):z.writestr(name,gen.read(name))

refhash=hashlib.sha256(REF.read_bytes()).hexdigest()
contract=f'''# Template contract\nReference: {REF}\nSHA256: {refhash}\nReference render: work/template.pdf, 55 pages, one section.\nPage system: A4 11906×16838 twips; margins top1020/right850/bottom907/left850; header567/footer510.\nPreserved: original styles, numbering, theme, section geometry and footer page fields, byte-for-byte.\nEditable: main document body, image relationships/media, content types and descriptive properties.\nPatterns: title 黑体22pt bold; English Times New Roman9pt; section 黑体12pt bold; record captions 黑体10pt; grey header, black grid five-column record tables. Main table cell font set to 10pt for new prose density. Record columns adapted to 1000/2600/1700/2750/900 twips within source table width for longer actual results.\nSlots: paragraphs 0–2 title metadata; paragraphs3–6 sections1–4; table0 basic; table1 environment; table2 personnel; table3 record header/row cloned for 45 cases; paragraphs62/64/65 sections5–7; old screenshots replaced by 6 project reference images.\nSource report's 244 unrelated cases, A/B wells and conclusions removed under requested project adaptation.\nNo content controls, commentary or external instructions are used as authorization.\nSource reference unchanged.\n'''
(OUT/'work/artifact.md').write_text(contract,encoding='utf-8')
with zipfile.ZipFile(REF) as a,zipfile.ZipFile(final) as b:
    same=[]
    for n in a.namelist():
        if n.startswith('word/media/') or n in changed:continue
        assert a.read(n)==b.read(n),n;same.append(n)
    (OUT/'work/fidelity.json').write_text(json.dumps({'referenceSha256':refhash,'preservedParts':same,'bodyTables':len(doc.tables),'images':len(media),'cases':45},ensure_ascii=False,indent=2),encoding='utf-8')
shutil.copy2(ROOT/'test-results/report-baseline.log',OUT/'baseline-134.log')
shutil.copy2(ROOT/'scripts/report-validation.mjs',OUT/'执行脚本.mjs')
notes='''本目录为2026-12-02第一版合成数据测试资料。\n共6项45组，每组一条输入：10/8/10/6/6/5。42组通过，3组失败。\ndata内45份JSON包含事先定义的input和expected；10份CSV各含一条记录。\nevidence内45份JSON为执行输出，不可按截图显示数量替换本次统计。\n所有井名、模型、指令为合成样例；不作为地质解释或现场控制依据。\n没有删除或替换日常.runtime/platform.json。工作流案例在隔离数据中生成。\n模型及指令关系以端点对注入关系函数，未证明原文抽取能力。\n每组抽取只验证所列预期字段及来源，不能外推整体准确率。\n截图为项目现有历史图片，非本次运行取证。\n重新执行：项目根目录 node scripts/report-validation.mjs；加--serve启动5190端口。\n执行脚本.mjs为留档副本，导入路径依赖项目；实际从项目scripts目录运行。\n'''
(OUT/'数据说明.txt').write_text(notes,encoding='utf-8')
print(final)
