"""#318 SOP 交付空间浏览器回归；由 scripts/sop-space-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
业务面（无读授权）：交付空间执行记录只给元数据（复用 #309 assert_metadata_history）、定义不带步骤正文、交付物与单次记录不出现私有值和附件名、
单次记录不请求附件接口、详情与单次记录刷新不丢；控制面（管理员口令）：填写值按文本显示（不解释 HTML）、未填步骤标「未填写」、附件可下载。
给智能体用：给谁从名册里选，不用手打、不另填口令；句柄不写在页面上；收回先确认。不是管理员的看到要谁来办，没有能点的。
作废：只有管理员有按钮，原因必填，作废后内容还在、写明谁和为什么；没作废成留在窗里、原因不丢；「等你拍板」里的执行点得进记录页。"""
import json, os, re, sys
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
sys.path.insert(0, str(Path(__file__).parent))
from sop_history_assertions import assert_metadata_history

cfg = json.load(open(sys.argv[1]))
M, C, SLUG, RID, PRIV = cfg['base'], cfg['control'], cfg['slug'], cfg['run'], cfg['private']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def crumbs(pg):
    # 新外壳（#571）：顶栏「页面名 / 详情名 / …」，没有分组那一级
    t = pg.locator('.wm-top-crumb').first
    return [x.strip() for x in t.inner_text().replace('\n', '').split('/')] if t.count() else []
def no_private(text):
    return [v for v in PRIV if v in text]

def escape_dialog(pg):
    # 弹窗进场结束时组件才接管键盘。等焦点真正进入，再验证 Esc 及关闭。
    pg.wait_for_selector('[role=dialog]:focus-within')
    pg.keyboard.press('Escape')
    pg.get_by_role('dialog').wait_for(state='hidden')

with sync_playwright() as p:
    b = p.chromium.launch()
    # ── 业务面：无读授权 ──
    pg = b.new_page(viewport={'width': 1280, 'height': 800}); pg.set_default_timeout(10000)
    reqs = []; pg.on('request', lambda r: reqs.append(r.url))
    with pg.expect_response(lambda r: '/api/sop/runs?' in r.url and f'slug={SLUG}' in r.url) as resp:
        pg.goto(M + f'/sops/{SLUG}')
    history_rows = resp.value.json()
    pg.wait_for_selector('.wm-sop-runs .ant-table-row')
    check('交付空间顶栏 = SOP 交付空间 / SOP 名', crumbs(pg) == ['SOP 交付空间', '机柜验收'], crumbs(pg))
    btn = pg.locator('.wm-top-actions a.ant-btn-primary', has_text=re.compile(r'开始执行'))
    check('头部主操作「开始执行」指向 Runner', btn.count() == 1 and (btn.get_attribute('href') or '').endswith(f'/sop/{SLUG}/'))
    try:
        assert_metadata_history(pg.locator('.wm-sop-runs'), '合成·张工', 2, reqs, history_rows, tuple(PRIV))
        check('执行记录只给元数据（#309 断言：步骤数=2、无展开、无私有值、不请求单 run）', True)
    except AssertionError as e:
        check('执行记录只给元数据（#309 断言）', False, str(e))
    # 只通过市场的查阅入口进入双层图，不打开执行页。知识树独立加载。
    reqs.clear()
    writes = []
    pg.on('request', lambda r: writes.append(r.url) if '/api/sop' in r.url and r.method != 'GET' else None)
    tree_url = M + '/api/knowledge-tree/tree*'
    domain = dict(id=27, parent_id=0, meta_domain_id='meta-ontology', name='流程', knowledge=[
        dict(id=31, domain_id=27, term='业务流程', definition='业务侧验收标准', version=3),
        dict(id=32, domain_id=27, term='工作流程', definition='已撤回版本', status='withdrawn'),
        dict(id=39, domain_id=27, term='工作流程', definition='核对工作结果', version=2),
    ])
    source = dict(id=33, parent_id=0, meta_domain_id='meta-methodology', name='核对办法', knowledge=[
        dict(id=55, domain_id=33, term='读数 <b>按原件</b>', definition='逐项对照原始记录', version=4),
        dict(id=56, domain_id=33, term='分项核对', definition='依次核对各项要求，并保存核对记录。', version=2),
    ])
    tree = dict(meta_domains=[dict(id='meta-ontology', name='概念与本体', status='active'),
                              dict(id='meta-methodology', name='方法论', status='active')], domains=[source,
        dict(domain, parent_id=12, id=29, knowledge=[dict(id=40, domain_id=29, term='业务流程', definition='同名子领域')]), domain])
    pg.route(tree_url, lambda r: r.fulfill(json=tree))
    combined = b.new_page(viewport={'width': 1366, 'height': 768})
    combined.set_default_timeout(10000)
    combined.goto(M + '/market')
    combined.locator('.wm-mkt-paired').first.wait_for()
    combined.locator('.wm-mkt-loading').wait_for(state='hidden')
    paired = combined.locator('.wm-mkt-cell', has_text='机柜验收')
    expect(paired).to_have_count(1)
    expect(paired.get_by_test_id('mkt-card')).to_have_attribute('href', f'/sops/{SLUG}?tab=process')
    expect(paired.get_by_test_id('mkt-detail')).to_have_text('工作台详情')
    for width, height in [(1366, 768), (1093, 614)]:
        combined.set_viewport_size({'width': width, 'height': height})
        check(f'{width} 合并后看图和工作台详情都可点到', paired.evaluate("""el => {
          const detail = el.querySelector('.wm-mkt-detail'), a = detail.getBoundingClientRect();
          const b = el.querySelector('.wm-mkt-go').getBoundingClientRect();
          return a.width>=32 && a.height>=32 && b.right<a.left && document.documentElement.scrollWidth <= innerWidth+1
            && detail.contains(document.elementFromPoint(a.left+a.width/2, a.top+a.height/2));
        }"""))
        if os.environ.get('WM_SHOT'):
            combined.screenshot(animations='disabled', path=os.environ['WM_SHOT'] + f'/combined-{width}.png')
    combined.close()
    for width, height in [(1366, 768), (1093, 614)]:
        pg.set_viewport_size({'width': width, 'height': height})
        pg.goto(M + '/market?k=流程')
        directory = pg.get_by_test_id('flow-directory')
        cell = directory.locator('.wm-dir-card', has_text='机柜验收')
        process = cell.get_by_test_id('mkt-card')
        expect(process).to_contain_text('设备交付与接收')
        expect(process).to_contain_text('交付凭据')
        expect(cell.get_by_test_id('flow-peer')).to_contain_text('机柜验收')
        expect(pg.get_by_test_id('flow-view-business')).to_have_attribute('aria-pressed', 'true')
        check(f'{width} 业务目录按完整流程计数，展示支撑工作及未关联的工作数',
              directory.get_by_test_id('mkt-card').count() == 1 and '1 项工作流程暂未关联业务' in directory.inner_text())
        if os.environ.get('WM_SHOT'):
            pg.screenshot(animations='disabled', path=os.environ['WM_SHOT'] + f'/catalog-{width}.png')
        cell.get_by_test_id('flow-delivery').click()
        sheet = pg.get_by_test_id('delivery-sheet')
        expect(sheet).to_contain_text('待确认 2 项')
        check(f'{width} 交付说明分清输入、结果和验收规则，待确认事项可追溯',
              all(s in sheet.inner_text() for s in ['使用方提交', '安装班组', '自检记录', '签收凭据', '使用方核对', '检查单采用哪个版本'])
              and sheet.evaluate('e => e.scrollWidth <= e.clientWidth + 1') and not no_private(sheet.inner_text()))
        if os.environ.get('WM_SHOT'):
            pg.screenshot(animations='disabled', path=os.environ['WM_SHOT'] + f'/delivery-{width}.png')
        sheet.locator('.wm-delivery-questions button', has_text='通电自检').click()
        expect(pg.locator('[data-flow-id="work.selftest"]')).to_have_attribute('aria-pressed', 'true')
        pg.get_by_test_id('sop-process').get_by_test_id('flow-delivery').click()
        sheet.locator('.wm-delivery-questions button', has_text='接收确认').click()
        expect(pg.locator('[data-flow-id="business.accept"]')).to_have_attribute('aria-pressed', 'true')
        pg.get_by_text('返回流程目录', exact=True).click()
        directory.get_by_test_id('flow-view-pending').click()
        issues = directory.get_by_test_id('flow-questions').get_by_role('link')
        expect(issues).to_have_count(2)
        if os.environ.get('WM_SHOT'):
            pg.screenshot(animations='disabled', path=os.environ['WM_SHOT'] + f'/questions-{width}.png')
        issues.filter(has_text='接收人待确认').click()
        expect(pg.locator('[data-flow-id="business.accept"]')).to_have_attribute('aria-pressed', 'true')
        pg.get_by_text('返回流程目录', exact=True).click()
        expect(directory.get_by_test_id('flow-view-pending')).to_have_attribute('aria-pressed', 'true')
        check(f'{width} 两处交付说明、待确认列表都能定位并返回', issues.count() == 2)
        pg.get_by_test_id('flow-view-work').click()
        expect(directory.get_by_test_id('mkt-card')).to_have_count(2)
        expect(cell.get_by_test_id('flow-peer')).to_contain_text('设备交付与接收')
        expect(directory.locator('.wm-dir-card', has_text='线缆盘点').get_by_test_id('mkt-process')).to_have_text('看步骤')
        check(f'{width} 目录无横向溢出、无执行或私有记录，鼠标可以点到每个流程',
              pg.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
              and not pg.locator('[data-testid=mkt-run], a[href^="/sop/"]').count() and not no_private(directory.inner_text())
              and directory.locator('a').evaluate_all('els => els.length >= 3 && els.every(e => e.offsetWidth >= 32 && e.offsetHeight >= 32)'))
        if os.environ.get('WM_SHOT'):
            pg.screenshot(animations='disabled', path=os.environ['WM_SHOT'] + f'/work-{width}.png')
        pg.get_by_test_id('flow-view-business').click()
        if width == 1366:
            check('查市场时不预取词条', not any('/knowledge-tree/tree' in u for u in reqs))
            pg.route(tree_url, lambda r: r.fulfill(status=503, json={'error': '暂时无法读取'}), times=1)
            pg.get_by_test_id('process-terms').click()
            dialog = pg.get_by_role('dialog')
            expect(dialog).to_contain_text('知识树暂时无法读取')
            dialog.get_by_role('button', name='重新读取').click()
            expect(dialog).to_contain_text('业务侧验收标准')
            check('说明按需重试，只显示知识树有效词条', '核对工作结果' in dialog.inner_text()
                  and '第 3 版' in dialog.inner_text() and '已撤回版本' not in dialog.inner_text() and '同名子领域' not in dialog.inner_text())
            escape_dialog(pg)
        check(f'{width} 业务和工作入口分别定位本版节点', 'node=business.mount' in process.get_attribute('href')
              and 'node=work.pos' in cell.get_by_test_id('flow-peer').get_attribute('href'))
        process.click()
        flow = pg.get_by_test_id('sop-process')
        flow.wait_for()
        expect(flow.locator('.wm-proc-summary')).to_contain_text('设备交付与接收')
        check(f'{width} 图上没有执行按钮，保留返回目录入口', not btn.count() and not pg.locator('a[href^="/sop/"]').count()
              and pg.get_by_text('返回流程目录', exact=True).is_visible())
        node = lambda name: flow.locator(f'[data-flow-id="{name}"]')
        expect(node('business.mount')).to_have_attribute('aria-pressed', 'true')
        if os.environ.get('WM_SHOT'):
            pg.screenshot(animations='disabled', path=os.environ['WM_SHOT'] + f'/diagram-{width}.png')
        check(f'{width} 并行分支共用序号，汇合后继续', 'B2a' in node('business.mount').inner_text()
              and 'B2b' in node('business.power').inner_text() and 'B3' in node('business.accept').inner_text())
        expect(flow.locator('[data-flow-link=peer]')).to_have_count(2)
        check(f'{width} 前置、分支、汇合和跨列依赖按声明连线', flow.locator('[data-flow-link=dependency]').count() == 7)
        check(f'{width} 两层对应，查阅页不露出执行值、附件名和步骤正文',
              flow.locator('[data-related=true]').count() == 2 and not no_private(flow.inner_text()) and cfg['step_body'] not in pg.content())
        check(f'{width} 双层图和卡片不挤出整页，所有图节点点按区域足够',
              pg.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
              and flow.locator('button').evaluate_all('els => els.every(e => e.offsetWidth>=32 && e.offsetHeight>=32)'))
        flow.get_by_role('button', name='W2 扭矩复核', exact=True).last.click()
        expect(node('work.torque')).to_have_attribute('aria-pressed', 'true')
        check('方法依据始终按文字显示', '<b>按原件</b>' in flow.inner_text() and not flow.locator('.wm-proc-meta b').count())
        if width == 1366:
            flow.get_by_test_id('process-method').click()
            expect(dialog).to_contain_text('逐项对照原始记录')
            check('点击方法名才读有效解释，带来源和词条版本', '方法论 / 核对办法' in dialog.inner_text()
                  and '词条第 4 版' in dialog.inner_text() and '<b>按原件</b>' in dialog.inner_text())
            escape_dialog(pg)
            duplicate = dict(source, id=34, name='另一个领域', knowledge=[dict(source['knowledge'][0], domain_id=34, id=57)])
            pg.route(tree_url, lambda r: r.fulfill(json=dict(tree, domains=[source, duplicate])), times=1)
            flow.get_by_test_id('process-method').click()
            expect(dialog).to_contain_text('未找到唯一有效的词条')
            check('方法名有歧义时保留规程原文，不擅自引用', '逐项对照原始记录' not in dialog.inner_text()
                  and '<b>按原件</b>' in dialog.inner_text())
            escape_dialog(pg)
        pg.reload()
        expect(node('work.torque')).to_have_attribute('aria-pressed', 'true')
        expect(node('business.mount')).to_have_attribute('data-related', 'true')
        node('work.pos').click()
        flow.get_by_role('button', name='演示此步未通过').click()
        expect(flow.locator('[data-state="暂缓"]')).to_have_count(2)
        flow.get_by_role('button', name='退出演示').click()
        expect(flow.locator('[data-state="暂缓"]')).to_have_count(0)
        node('business.accept').click()
        check('待确认不当成已验收，不虚构支撑步骤', '接收人待确认' in flow.inner_text() and '本版未关联工作步骤' in flow.inner_text())
        pg.go_back()
        process.wait_for()
        check('后退仍在市场流程分类', pg.locator('.wm-mkt-tab.on').inner_text().strip() == '流程')
    box = pg.get_by_test_id('mkt-search')
    pg.get_by_test_id('flow-view-work').click()
    box.fill('扭矩复核')
    expect(directory.get_by_test_id('mkt-card')).to_have_count(1)
    expect(process).to_contain_text('匹配步骤')
    process.click()
    expect(node('work.torque')).to_have_attribute('aria-pressed', 'true')
    expect(node('business.mount')).to_have_attribute('data-related', 'true')
    pg.get_by_text('返回流程目录', exact=True).click()
    expect(box).to_have_value('扭矩复核')
    expect(pg.get_by_test_id('flow-view-work')).to_have_attribute('aria-pressed', 'true')
    check('步骤搜索定位，返回保留关键词与视角', directory.get_by_test_id('mkt-card').count() == 1)
    box.fill('交付凭据')
    expect(directory.get_by_test_id('mkt-card')).to_have_count(1)
    check('搜索业务交付物可以反查工作流程', '机柜验收' in directory.inner_text())
    box.fill('通电自检')
    expect(directory.get_by_test_id('flow-peer')).to_have_attribute('href', re.compile(r'node=business\.power&v=1'))
    check('从步骤跳到关联业务时定位对应环节', '匹配步骤' in process.inner_text())
    before_menu = sum('/knowledge-tree/tree' in u for u in reqs)
    directory.get_by_test_id('flow-method-menu').click()
    pg.get_by_role('menuitem', name='分项核对').click()
    expect(box).to_have_value('分项核对')
    expect(directory.get_by_test_id('flow-hits').get_by_role('link')).to_have_count(2)
    check('鼠标点选本版方法，无须额外读取知识树', before_menu == sum('/knowledge-tree/tree' in u for u in reqs))
    for term, key in [('安装班组', 'work.pos'), ('自检结果并归档', 'work.selftest'), ('设备主管', 'business.scope'),
                      ('检查单采用', 'work.selftest'), ('分项核对', 'business.mount')]:
        box.fill(term)
        expect(directory.locator(f'.wm-dir-hits a[href*="node={key}&"]')).to_have_count(1)
    check('输入、规则、角色、待确认、方法都能搜索，一个流程列出两层命中',
          directory.get_by_test_id('flow-hits').get_by_role('link').count() == 2 and directory.get_by_test_id('mkt-card').count() == 1)
    # 词条前还有其他词，直达时应滚到要核对的那一条。关闭和反查都不需要写权限。
    state = json.loads(Path(sys.argv[1]).with_name('tree-state.json').read_text(encoding='utf-8'))
    pg.route(M + '/api/knowledge-tree/state', lambda r: r.fulfill(json=state))
    pg.route(M + '/api/knowledge-tree/rings', lambda r: r.fulfill(json=dict(events=[], contributors=[])))
    words = [dict(id=i, term=t, domain_id=33, definition=d, version=1) for i, t, d in [
        (51, '交叉检查', '由另一位检查员复核记录。'), (52, '取样检查', '按计划从每批选取样本。'), (53, '交接记录', '留下交接时间与对应的清单。')]]
    words.append(source['knowledge'][1])
    topic = dict(source, depth=1, knowledge_count=4, created_by_name='设备组', created_at=1735000000000,
                 knowledge=[dict(k, created_by_name='设备组') for k in words])
    full_tree = dict(max_depth=1, meta_domains=[dict(tree['meta_domains'][1], meta_term='检查方法', meta_def='检查时采用的办法。')],
                     domains=[topic], matched_ids=None)
    def tree_page(r):
        r.fulfill(json=full_tree)
    pg.route(tree_url, tree_page)
    pg.add_init_script('window.__WM_KT_FORCE_NO_WEBGL__ = true')
    assets = pg.get_by_test_id('asset-results')
    assets_writes = []
    delayed = []
    pg.route('**/assets/AssetResults-*.js', lambda route: delayed.append(route), times=1)
    # 看过哪一片词条记一行流水，不算业务写
    looked = []
    pg.on('request', lambda r: (looked.append(r.post_data_json) if r.url.endswith('/api/knowledge-tree/trail') else assets_writes.append(r.method)) if r.method != 'GET' and '/api/' in r.url else None)
    def show_assets(trigger, rows, scene):
        trigger.click()
        expect(assets.get_by_test_id('asset-row')).to_have_count(rows)
        expect(assets).to_contain_text('业务流程')
        expect(assets).to_contain_text('设备交付与接收')
        expect(assets).to_contain_text('工作流程')
        check(f'{width} {scene}关联可读可点、没有执行入口',
              assets.evaluate("""el => el.scrollWidth <= el.clientWidth + 1
                && [...el.querySelectorAll('a')].every(a => a.offsetHeight >= 32 && a.offsetWidth >= 32)
                && !el.querySelector('a[href^="/sop/"], a[href^="/use/"]')""")
              and not no_private(assets.inner_text()) and '开始执行' not in assets.inner_text())
        if os.environ.get('WM_SHOT'):
            pg.screenshot(animations='disabled', path=os.environ['WM_SHOT'] + f'/assets-{scene}-{width}.png')
    for width, height in [(1366, 768), (1093, 614)]:
        pg.set_viewport_size({'width': width, 'height': height})
        pg.goto(M + '/market?k=流程&q=分项核对')
        hits = directory.get_by_test_id('flow-hits').get_by_role('link')
        expect(hits).to_have_count(2)
        if width == 1366:
            check('只浏览目录时不下载关联面板', not delayed)
            with pg.expect_request('**/assets/AssetResults-*.js'):
                cell.get_by_test_id('asset-links-flow').click()
            loading = pg.get_by_test_id('asset-loading')
            expect(loading).to_be_visible()
            pg.locator('.ant-modal-close:visible').click()
            expect(loading).to_have_count(0)
            delayed[0].continue_()
            pg.wait_for_load_state('networkidle')
            check('慢加载可以取消，脚本抵达后不会自行打开', not assets.count())
        show_assets(cell.get_by_test_id('asset-links-flow'), 4, 'catalog')
        expect(assets.get_by_test_id('asset-registered')).to_have_text('机柜验收')
        expect(assets.get_by_test_id('asset-workbench')).to_have_text('现场验收台')
        expect(assets.get_by_test_id('asset-knowledge')).to_have_attribute('href', '/knowledge-tree?entry=56')
        escape_dialog(pg)
        if width == 1366:
            pg.route(M + '/api/workbenches', lambda r: r.fulfill(status=503, json={}), times=1)
            cell.get_by_test_id('asset-links-flow').click()
            expect(assets).to_contain_text('工作台清单暂时无法读取')
            check('工作台出错不借上次台名，仍能查词条', '现场验收台' not in assets.inner_text()
                  and assets.get_by_test_id('asset-knowledge').count() == 1)
            assets.get_by_role('button', name='重新读取').click()
            expect(assets.get_by_test_id('asset-workbench')).to_have_text('现场验收台')
            escape_dialog(pg)
        cell.get_by_test_id('asset-links-flow').click()
        assets.get_by_test_id('asset-registered').click()
        show_assets(pg.get_by_test_id('asset-links-bench'), 7, 'registered')
        check(f'{width} 登记台能看整份规程，不冒充节点指定台',
              assets.get_by_test_id('asset-registered').count() == 0
              and assets.get_by_test_id('asset-workbench').count() == 2)
        escape_dialog(pg)
        pg.get_by_role('button', name='返回', exact=True).click()
        expect(hits).to_have_count(2)
        check(f'{width} 工作台详情返回原流程目录及筛选', 'q=' in pg.url)
        hits.filter(has_text='检查安装').click()
        expect(node('business.mount')).to_have_attribute('aria-pressed', 'true')
        flow.get_by_test_id('process-method').click()
        expect(dialog).to_contain_text('依次核对各项要求')
        check(f'{width} 点方法名看了解释，流水里记的是那一片', looked[-1:] == [{'knowledge_id': 56}])
        dialog.get_by_role('link', name='打开知识树').click()
        target = pg.get_by_test_id('kt-flow-56')
        expect(target).to_be_in_viewport()
        expect(pg.locator('.wm-kt-linked')).to_contain_text('分项核对')
        check(f'{width} 从方法直达对应词条，不改变知识树', 'entry=56' in pg.url and not pg.locator('.wm-kt-linked button').count())
        if os.environ.get('WM_SHOT'):
            pg.screenshot(animations='disabled', path=os.environ['WM_SHOT'] + f'/entry-{width}.png')
        # 两条相反路径，真实打开三处详情，每次都回到具体的那个节点。
        term_assets = pg.locator('.wm-kt-linked').get_by_test_id('asset-links-term')
        bench_assets = pg.get_by_test_id('asset-links-bench')
        node_assets = flow.get_by_test_id('asset-links-flow')
        show_assets(term_assets, 2, 'term')
        expect(assets.get_by_test_id('asset-registered')).to_have_text('机柜验收')
        assets.get_by_test_id('asset-workbench').first.click()
        expect(pg.get_by_test_id('wbd-name')).to_have_text('现场验收台')
        show_assets(bench_assets, 2, 'bench')
        expect(assets).not_to_contain_text('扭矩复核')
        assets.get_by_test_id('asset-node').filter(has_text='机位确认').click()
        expect(node('work.pos')).to_have_attribute('aria-pressed', 'true')
        show_assets(node_assets, 1, 'node')
        assets.get_by_test_id('asset-knowledge').click()
        expect(target).to_be_in_viewport()
        show_assets(term_assets, 2, 'reverse')
        assets.get_by_test_id('asset-node').filter(has_text='检查安装').click()
        expect(node('business.mount')).to_have_attribute('aria-pressed', 'true')
        node_assets.click()
        assets.get_by_test_id('asset-workbench').click()
        bench_assets.click()
        assets.get_by_test_id('asset-knowledge').first.click()
        expect(target).to_be_in_viewport()
        check(f'{width} 词条、台与流程正反向查阅无业务写请求', not assets_writes and 'entry=56' in pg.url)
        target.click()
        expect(pg.get_by_test_id('method-filter')).to_contain_text('分项核对')
        expect(hits).to_have_count(2)
        check(f'{width} 从词条只查精确方法引用，目录不溢出，两层各一处',
              'method=56' in pg.url and pg.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
              and hits.evaluate_all('els => els.every(e=>e.offsetHeight >= 32 && e.offsetWidth >= 32)'))
        if os.environ.get('WM_SHOT'):
            pg.screenshot(animations='disabled', path=os.environ['WM_SHOT'] + f'/references-{width}.png')
        hits.filter(has_text='机位确认').click()
        expect(node('work.pos')).to_have_attribute('aria-pressed', 'true')
        pg.get_by_text('返回流程目录', exact=True).click()
        expect(hits).to_have_count(2)
        expect(pg.get_by_test_id('method-filter')).to_contain_text('分项核对')
    pg.route(tree_url, lambda r: r.fulfill(json=dict(full_tree, domains=[topic, dict(topic, id=45,
             knowledge=[dict(words[-1], id=72, domain_id=45)])])), times=1)
    pg.reload()
    expect(pg.get_by_text('未找到唯一有效的词条', exact=False)).to_be_visible()
    check('重名时反查不显示错误的全量结果', not directory.count())
    pg.get_by_role('button', name='重新读取').click()
    expect(hits).to_have_count(2)
    pg.unroute(tree_url, tree_page)
    pg.get_by_role('button', name='清除条件').click()
    expect(pg.get_by_test_id('method-filter')).to_have_count(0)
    check('清除反查条件回到普通目录', 'method=' not in pg.url)
    box.fill('')
    pg.get_by_test_id('flow-view-business').click()
    expect(process).to_contain_text('设备交付与接收')
    check('看目录、图和推演没有写入，不拉执行记录、附件或时间线', not writes
          and not any(re.search(r'/sop/runs(?:\?|/)|/sop/rack-check/|/sops/rack-check/timeline', u) for u in reqs))
    pg.route(M + f'/api/sops/{SLUG}/definition?version=1&process=1',
             lambda r: r.fulfill(status=503, json={'error': '临时不可用'}), times=1)
    pg.goto(M + '/market?k=流程')
    expect(directory).to_contain_text('1 项流程的定义或关联暂不可用')
    expect(directory).to_contain_text('线缆盘点')
    directory.get_by_role('button', name='重新读取').click()
    expect(process).to_contain_text('设备交付与接收')
    check('单项定义不可用时其余规程能读，重试恢复业务关联', '关联暂不可用' not in directory.inner_text())
    # 清单与定义分开返回，刷新期间任一边切版均不应展示上一版的图。
    definition_url = M + f'/api/sops/{SLUG}/definition?process=1'
    original = pg.request.get(definition_url).json()
    pg.route(definition_url, lambda r: r.fulfill(json=dict(original, version=original['version'] + 1)), times=1)
    process.click()
    pg.get_by_text('流程版本已变化', exact=False).wait_for()
    check('切版时不混用图和步骤', not pg.get_by_test_id('sop-process').count())
    pg.get_by_role('button', name='重新读取').click()
    flow.wait_for()
    pg.route(tree_url, lambda r: r.fulfill(json=dict(tree, domains=[])), times=1)
    flow.get_by_test_id('process-terms').click()
    expect(dialog).to_contain_text('未找到唯一有效的词条')
    escape_dialog(pg)
    check('版本重试恢复，缺词条不影响流程图', node('business.mount').is_visible())
    pg.unroute(tree_url)
    pg.go_back()
    pg.get_by_test_id('flow-view-work').click()
    box.fill('清点')
    directory.locator('.wm-dir-card', has_text='线缆盘点').get_by_test_id('mkt-process').click()
    expect(pg.locator('.ant-tabs-tabpane-active .ant-table-row').first).to_contain_text('清点')
    check('无图卡片直达匹配步骤，查定义无执行入口', 'tab=definition' in pg.url and 'step=count' in pg.url
          and pg.get_by_text('匹配步骤', exact=True).is_visible() and not btn.count() and not pg.locator('a[href^="/sop/"]').count())
    pg.goto(M + f'/sops/{SLUG}?tab=process&v=999&node=business.mount')
    pg.get_by_text('流程版本已变化', exact=False).wait_for()
    check('过期目录书签不在新版套用旧定位', not flow.count())
    pg.get_by_role('button', name='重新读取').click()
    flow.wait_for()
    check('重新读取当前图会清除旧版本和节点', 'node=' not in pg.url and 'v=999' not in pg.url)
    pg.route(M + '/api/sops', lambda r: r.fulfill(status=503, json={'error': '暂时不可用'}), times=1)
    pg.goto(M + f'/sops/{SLUG}?tab=process')
    pg.get_by_text('未能读取流程清单').wait_for()
    pg.get_by_role('button', name='重新读取').click()
    flow.wait_for()
    check('清单临时不可用时可以重新读取流程图', node('business.scope').is_visible())
    # 长链只在图中滚动。直接定位末端后，通过支撑关系能回到另一层。
    chain = [dict(original['process_map']['business'][0], key=f'n{i}', title=f'节点{i}', after=[f'n{i - 1}'] if i > 1 else [])
             for i in range(1, 49)]
    linked = [dict(original['process_map']['work'][0], business=['n1', 'n48'])]
    long_map = dict(original, process_map=dict(original['process_map'], business=chain, work=linked))
    pg.route(definition_url, lambda r: r.fulfill(json=long_map), times=1)
    pg.goto(M + f'/sops/{SLUG}?tab=process&node=business.n48')
    expect(node('business.n48')).to_have_attribute('aria-pressed', 'true')
    expect(flow.locator('.wm-proc-guide')).to_contain_text('左右滚动')
    canvas = flow.locator('.wm-proc-scroll')
    check('长图可直达末端，整页不横滚', canvas.evaluate('el => el.scrollLeft > 0 && document.documentElement.scrollWidth <= innerWidth + 1')
          and flow.locator('[data-flow-link=dependency]').count() == 47)
    flow.locator('.wm-proc-pairs button').first.click()
    expect(node('work.pos')).to_have_attribute('aria-pressed', 'true')
    flow.locator('.wm-proc-pairs button').first.click()
    expect(node('business.n1')).to_have_attribute('aria-pressed', 'true')
    check('从跨层对应项回到图首，所选节点可见', node('business.n1').evaluate("""el => {
      const r = el.getBoundingClientRect(), s = el.closest('.wm-proc-scroll').getBoundingClientRect();
      return r.left >= s.left && r.right <= s.right;
    }"""))
    pg.goto(M + '/sops/cable-check?tab=process')
    pg.get_by_text('本版仅提供步骤', exact=False).wait_for()
    pg.get_by_role('link', name='查看原定义').click()
    expect(pg.locator('.ant-tabs-tabpane-active .ant-table-row').first).to_contain_text('清点')
    pg.set_viewport_size({'width': 1280, 'height': 800})
    pg.goto(M + f'/sops/{SLUG}?tab=definition')
    pg.wait_for_selector('.ant-tabs-tabpane-active .ant-table-row')
    txt = pg.locator('.ant-tabs-tabpane-active').first.inner_text()
    check('刷新后仍停在「定义」标签（?tab=definition）', pg.locator('.ant-tabs-tab-active').first.inner_text().strip() == '定义')
    check('定义列出 3 个步骤且不含步骤正文 HTML', all(t in txt for t in ['机位确认', '扭矩复核', '通电自检']) and cfg['step_body'] not in pg.content(), txt[:200])
    pg.locator('.ant-tabs-tab', has_text='交付物').click()
    pg.wait_for_selector('.ant-tabs-tabpane-active .ant-table-row')
    txt = pg.locator('.ant-tabs-tabpane-active').first.inner_text()
    check('交付物：无读授权只显示「需要读授权」，不出现附件名', '需要读授权' in txt and not no_private(txt), txt[:200])
    reqs.clear()
    pg.locator('.ant-tabs-tab', has_text=re.compile('执行记录')).click()
    pg.locator('.wm-sop-runs .ant-table-row').first.click()
    pg.wait_for_url(M + f'/sops/{SLUG}/runs/{RID}')
    pg.wait_for_selector('.wm-run-private')
    body = pg.locator('body').inner_text()
    check('点行进入单次记录，顶栏带 SOP 名与记录号', crumbs(pg) == ['SOP 交付空间', '机柜验收', f'记录 #{RID}'], crumbs(pg))
    check('单次记录（无读授权）只显示元数据与提示，不出现任何私有值/附件名', not no_private(body) and '需要读授权' in body, no_private(body))
    check('单次记录（无读授权）不请求附件接口、不渲染步骤', not any(re.search(rf'/api/sop/runs/{RID}/files', u) for u in reqs) and pg.locator('.wm-run-body, .ant-steps').count() == 0)
    pg.reload(); pg.wait_for_selector('.wm-run-private')
    check('单次记录刷新不丢（可分享链接）', pg.evaluate('location.pathname') == f'/sops/{SLUG}/runs/{RID}' and f'记录 #{RID}' in pg.locator('.wm-top-crumb').inner_text())
    pg.goto(M + f'/sops/{SLUG}/runs/99999'); pg.wait_for_selector('.ant-result-404')
    check('不存在的记录 → 404 结果页', pg.locator('.ant-result-404').count() == 1)
    pg.goto(M + '/sops/no-such-sop'); pg.wait_for_selector('.ant-result-404')
    check('不存在的 SOP → 404 结果页', '没有这个 SOP' in pg.locator('body').inner_text())
    pg.goto(M + '/sops'); pg.wait_for_selector('.ant-table-row')
    check('列表页不再有执行记录抽屉', pg.locator('.ant-drawer').count() == 0)
    pg.locator('.ant-table-row', has_text='机柜验收').get_by_role('button', name=re.compile(r'记\s*录')).click()
    pg.wait_for_url(M + f'/sops/{SLUG}')
    check('列表「记录」按钮进入交付空间', True)
    def share(page, title):
        page.locator('.ant-table-row', has_text=title).get_by_role('button', name='更多操作').click()
        page.get_by_role('menuitem', name='给智能体用', exact=True).click()
        box = page.locator('.ant-drawer-content'); box.wait_for(); return box
    pg.goto(M + '/sops'); pg.wait_for_selector('.ant-table-row')
    check('SOP 列表：表格放得下，不用横着滚；一行里没有主色按钮', pg.evaluate("() => { const e = document.querySelector('.ant-table-content, .ant-table-body'); return e.scrollWidth <= e.clientWidth + 1; }") and pg.locator('.ant-table-tbody .ant-btn-primary').count() == 0)
    check('没有派下来等验收的：「待验收任务」整块不出', pg.get_by_test_id('sop-pending').count() == (1 if pg.evaluate("() => fetch('/api/sop/runs?dispatched=1').then(r => r.json()).then(l => l.length > 0)") else 0))
    box = share(pg, '机柜验收'); pg.get_by_test_id('sop-binding-err').wait_for()
    check('给智能体用·不是管理员：写明要管理员，没有能加、能收回的', '管理员' in box.inner_text() and pg.get_by_test_id('sop-binding-add').count() == 0 and pg.get_by_test_id('sop-binding-revoke-open').count() == 0, box.inner_text()[:200])
    V = cfg['cable']; VOID = f"/sops/{V['slug']}/runs/"
    pg.goto(M + VOID + str(V['stuck'])); pg.wait_for_selector('.wm-run-private')
    check('不是管理员：进行中的记录有「继续执行」，没有「作废」', pg.get_by_role('link', name=re.compile('继续执行')).count() == 1 and pg.get_by_test_id('sop-run-void').count() == 0)
    # ── 控制面：管理员口令（输入后只走前端路由，刷新会按 #292 M4 抹口令）──
    cp = b.new_page(viewport={'width': 1280, 'height': 800}, accept_downloads=True); cp.set_default_timeout(10000)
    cp.goto(C + '/sops'); cp.wait_for_selector('[data-testid=wm-side]')
    cp.locator('[data-testid=wm-me]').click()  # 新外壳：口令在用户卡弹出层里
    cp.locator('[data-testid=wm-me][aria-expanded=true]').wait_for()
    cp.locator('.wm-me-pop button', has_text='口令').click()
    cp.locator('.ant-popover input[type=password]').last.fill(cfg['token'])
    cp.locator('.ant-popover button', has_text='保').last.click()
    cp.wait_for_selector('[data-testid=nav-admin]', timeout=10000)  # 口令核对过、存好了，侧栏才出现「设置 / 管理」
    cp.evaluate(f"history.pushState({{}}, '', '/sops/{SLUG}/runs/{RID}'); dispatchEvent(new PopStateEvent('popstate'))")
    cp.wait_for_selector('.wm-run-body .ant-steps')
    body = cp.locator('.wm-run-body').inner_text()
    check('控制面持口令：显示步骤填写值', 'A-12' in body and 'PRIVATE-TORQUE-42' in body, body[:300])
    check('填写值按文本显示（<b> 不被解释成元素）', '<b>SECRET-POS</b>' in body and cp.locator('.wm-run-body b').count() == 0)
    check('未填写的步骤标「未填写」', '通电自检' in body and '未填写' in body)
    cp.wait_for_selector('.wm-run-body .ant-table-row')
    with cp.expect_download() as dl:
        cp.locator('.wm-run-body .ant-table-row', has_text='report-private.txt').get_by_role('button', name=re.compile('下载')).click()
    d = dl.value; path = Path(cfg['downloads']) / d.suggested_filename; d.save_as(path)
    check('附件带口令下载成功（内容一致）', d.suggested_filename == 'report-private.txt' and path.read_text() == 'synthetic deliverable')
    cp.evaluate(f"history.pushState({{}}, '', '/sops/{SLUG}?tab=deliverables'); dispatchEvent(new PopStateEvent('popstate'))")
    cp.wait_for_selector('.ant-tabs-tabpane-active .ant-table-row')
    check('控制面交付物列出附件', 'report-private.txt' in cp.locator('.ant-tabs-tabpane-active').first.inner_text())
    # ── 给智能体用（A2A 绑定）：名册是合成的，绑定走实例里真的接口 ──
    cp.route('**/api/a2a/teams', lambda r: r.fulfill(json={'teams': [{'team': 'dsh/canvas/合成对账队', 'name': '合成对账队', 'seats': [{'seat': 'dsh/0123void', 'name': '合成盘点员'}, {'seat': 'dsh/0456pair', 'name': '合成对账员'}]}]}))
    cp.evaluate("history.pushState({}, '', '/sops'); dispatchEvent(new PopStateEvent('popstate'))")
    cp.locator('.ant-table-row', has_text='线缆盘点').wait_for()
    box = share(cp, '线缆盘点'); rows = box.locator('.ant-table-row')
    rows.first.wait_for(); expect(rows.first).to_contain_text('合成盘点员')
    check('已经给的写着名字和能做到哪一步，不露句柄、不要再填口令', '能执行' in rows.first.inner_text() and '有效' in rows.first.inner_text() and 'dsh/' not in box.inner_text() and box.locator('input[type=password]').count() == 0, box.inner_text())
    add = cp.get_by_test_id('sop-binding-add')
    check('没选给谁：「给它用」点不了', add.is_disabled())
    cp.get_by_test_id('sop-binding-node').click(); cp.wait_for_timeout(400)
    names = [x.strip() for x in cp.locator('.ant-select-dropdown:visible .ant-select-item-option').all_inner_texts()]
    check('给谁从名册里选：团队、智能体两组；已经给过的不再列', names == ['合成对账队', '合成对账员（合成对账队）'], names)
    cp.locator('.ant-select-dropdown:visible .ant-select-item-option', has_text='合成对账员').click()
    add.click(); expect(rows).to_have_count(2)
    saved = [x for x in cp.request.get(M + f"/api/bindings?type=sop&slug={V['slug']}", headers={'x-admin-token': cfg['token']}).json() if x['agent_node'] == 'dsh/0456pair']
    check('选一个、点一下就给上了：缺省只能看，照「它能把这条流程叫起来」存', len(saved) == 1 and saved[0]['mode'] == 'read' and saved[0]['direction'] == 'admits' and not saved[0]['revoked_at'] and '只能看' in rows.filter(has_text='合成对账员').inner_text(), saved)
    rows.filter(has_text='合成对账员').get_by_test_id('sop-binding-revoke-open').click()
    ask = cp.get_by_role('dialog', name='不给合成对账员用了？'); ask.wait_for()
    ask.get_by_test_id('sop-binding-revoke-confirm').click(); ask.wait_for(state='hidden')
    expect(rows.filter(has_text='合成对账员')).to_contain_text('已收回')
    check('收回：先确认，写的是名字；收回以后标「已收回」，没有按钮了', rows.filter(has_text='合成对账员').locator('button').count() == 0 and rows.filter(has_text='合成盘点员').locator('button').count() == 1, rows.all_inner_texts())
    cp.locator('.ant-drawer-close').click(); box.wait_for(state='hidden')
    # ── 作废 ──
    def go(path): cp.evaluate('p => { history.pushState({}, "", p); dispatchEvent(new PopStateEvent("popstate")); }', path)
    go('/attention?view=cards')
    card = lambda text: cp.get_by_test_id('decision-card').filter(has_text=text)
    card(f"线缆盘点 #{V['sent']}").wait_for()
    sent, own = card(f"线缆盘点 #{V['sent']}"), card(f"run#{V['stuck']} ")
    href = lambda c: c.locator('a.wm-decision-more').get_attribute('href')
    check('「等你拍板」：别处派来的能当场验收，也能进记录页；人开的进记录页去办', sent.get_by_role('button', name='验收通过').count() == 1 and href(sent) == VOID + str(V['sent']) and href(own) == VOID + str(V['stuck']))
    go(VOID + str(V['stuck']))
    cp.get_by_test_id('sop-run-void').click()
    dialog, submit, why = cp.get_by_role('dialog'), cp.get_by_test_id('sop-run-void-submit'), cp.get_by_test_id('sop-run-void-reason')
    dialog.wait_for()
    check('作废要先写原因：没写、只有空白都点不了', f"作废执行记录 #{V['stuck']}？" in dialog.inner_text() and submit.is_disabled() and (why.fill('   ') or submit.is_disabled()))
    why.fill('重复开的，用另一条')
    submit.click(); dialog.wait_for(state='hidden')
    line = cp.get_by_test_id('sop-run-closure'); line.wait_for()
    check('作废之后：标「已作废」，写明谁、为什么，按钮都收起，填过的内容还在', '管理口令' in line.inner_text() and '重复开的，用另一条' in line.inner_text() and cp.locator('.ant-tag', has_text='已作废').count() == 1
          and cp.get_by_test_id('sop-run-void').count() == 0 and cp.get_by_role('link', name=re.compile('继续执行')).count() == 0 and '还剩 3 根' in cp.locator('.wm-run-body').inner_text(), line.inner_text())
    go(VOID + str(V['taken']))
    cp.get_by_test_id('sop-run-void').click(); why.fill('这句不能丢')
    cp.request.post(M + f"/api/sop/runs/{V['taken']}/finish", headers={'x-admin-token': cfg['token']})
    submit.click(); cp.get_by_test_id('sop-run-void-error').wait_for()
    check('弹窗开着时别人先完成了：写明没作废成，原因还在', '只能作废进行中的' in cp.get_by_test_id('sop-run-void-error').inner_text() and why.input_value() == '这句不能丢', cp.get_by_test_id('sop-run-void-error').inner_text())
    dialog.get_by_role('button', name=re.compile(r'取\s*消')).click(); dialog.wait_for(state='hidden')
    go(f"/sops/{V['slug']}")
    log = cp.locator('section[aria-label=作废记录]'); log.wait_for()
    check('SOP 页的动态里写着作废了哪一条，点编号回到那条记录', f"#{V['stuck']}" in log.inner_text() and '重复开的，用另一条' in log.inner_text() and log.locator('a').get_attribute('href') == VOID + str(V['stuck']), log.inner_text())
    # 在隔离实例的另一份浏览器存储里，从执行记录新开一条，核对没有接管原来的记录。
    fresh = b.new_page()
    fresh.set_default_timeout(10000)
    def statuses():
        return {r['id']: r['status'] for r in fresh.request.get(M + f"/api/sop/runs?slug={V['slug']}").json()}
    original_states = statuses()
    fresh.goto(M + f"/sops/{V['slug']}")
    with fresh.expect_popup() as opened:
        fresh.get_by_role('link', name=re.compile('开始执行')).click()
    runner = opened.value
    with runner.expect_response(lambda r: r.url.endswith('/finish') and r.request.method == 'POST', timeout=10000) as finished:
        runner.get_by_role('button', name='完成执行', exact=True).click(timeout=10000)
    new_id = finished.value.json().get('id')
    check('执行记录仍能单独新开并办完，原在途记录保持原状', finished.value.ok and new_id and new_id not in original_states
          and original_states.get(V['sent']) == 'running' and statuses() == {**original_states, new_id: 'finished'})
    b.close()
print(f'sop-space-browser: {ok} passed / {fail} failed'); sys.exit(1 if fail else 0)
