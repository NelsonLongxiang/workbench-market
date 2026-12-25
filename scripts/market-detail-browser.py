"""单个台的详情（/market/wb/:id）浏览器回归；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
合成实例里登记了两个工作台（读实例真的）；读不到、停用这几种用 page.route 截下的合成应答。
  · 头部：名字、类别、在线状态；「打开」去 /use/<id>；说明：写了显示原文，没写弹 warning Alert 并点名四件事（#1288；
    没写的那一支另建两个台（说明是空串、说明是占位文案）真走一遍，用完解除注册并读回核对——挑出来走的那个台到这一步已经被前面的脚本写上了说明）；
  · 不是管理员：没有「管理」那一栏，写一句由管理员来；
  · 不在了（404、台号不对）/ 没权限（403）/ 读不到（500，能再试一次）各说各的；停用的台对不是管理员的人只说已停用、没有「打开」；
  · 管理员：立即检测发 POST /check；编辑回到管理页那一行（?q=台名，表里只剩这一行）；停用先确认，「再想想」不发请求，确认才发 PUT {enabled:false}。
  · 技能（/market/skill/<标识>，2026-11-14 属主定了删掉上一版的 /skills 总表）：点技能卡片的「查看」进这个技能自己的页面；
    名字、层、现在第几版、说明、历次版本（不兼容的标出来）；标识、摘要、快照路径、像标识的审阅人都不写在页面的字上；没有这个技能说没有；/skills 不再是页面。
    正文：看的是哪份写在地址里；表格排成表格；正文里的脚本、HTML、图片都不执行也不去取；链接只有指得到的才能点；读不到、不是文字、没有这份各有说法。
    「MCP 网关」页建会话时，把讲 REST 接口的那一页的链接和令牌放在一起给。
    合成实例里没有技能：/api/skills 和版本接口用 page.route 截成合成的应答。"""
import json, re, sys, urllib.request
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout
cfg = json.load(open(sys.argv[1]))
M, TOK = cfg['base'], cfg['token']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
with urllib.request.urlopen(urllib.request.Request(M + '/api/workbenches')) as r: wbs = [w for w in json.load(r) if w.get('enabled', True)]
# 编辑按名字筛管理页：挑一个名字不被别的台名包含的（「列表合成台」会把「列表合成台二」也筛出来）
W = next(w for w in wbs if not any(w['name'] in o['name'] for o in wbs if o is not w))

SETTLED = """(sel) => { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect();
  const host = e.closest('.ant-popover, .ant-dropdown'); if (!host || r.width === 0 || r.height === 0) return false;
  return ![...host.classList].some(c => /-(appear|enter|leave)(-|$)/.test(c)) && !host.classList.contains('ant-popover-hidden') && !host.classList.contains('ant-dropdown-hidden'); }"""
def settled(pg, sel, timeout=10000): pg.wait_for_function(SETTLED, arg=sel, timeout=timeout)
def soft(fn):
    """等条件成立；等不到不在这里抛错，照常往下，由后面原来的断言报（带着当时的值）"""
    try: fn()
    except PWTimeout: pass
def until(pg, pred, timeout=10000):
    """等测试这边记下的状态（请求日志）满足 pred：每 20 毫秒看一次，期间照常处理截下的请求；到点就停，不抛错"""
    for _ in range(timeout // 20):
        if pred(): return
        pg.wait_for_timeout(20)
def painted(pg):
    """等页面再画两帧（应答到了以后 React 把它画出来）"""
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
# 用户卡、口令框都收起来了：页面上没有还看得见的弹出层
NO_POPOVER = """() => ![...document.querySelectorAll('.ant-popover')].some(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.classList.contains('ant-popover-hidden'); })"""
def set_token(pg):
    pg.locator('[data-testid=wm-me]').click()
    pg.locator('[data-testid=wm-me][aria-expanded=true]').wait_for(); settled(pg, '.wm-me-pop')
    pg.locator('.wm-me-pop button', has_text='口令').click()
    pg.locator('.ant-popover input[type=password]').last.wait_for(); settled(pg, '.ant-popover input[type=password]')
    pg.locator('.ant-popover input[type=password]').last.fill(TOK)
    pg.locator('.ant-popover button', has_text='保').last.click()
    pg.wait_for_selector('[data-testid=nav-admin]', timeout=10000)
    pg.keyboard.press('Escape'); pg.mouse.click(800, 26)
    soft(lambda: pg.wait_for_function(NO_POPOVER, timeout=10000))
def fake(status, body):
    return lambda r: r.fulfill(status=status, content_type='application/json', body=json.dumps(body))

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
    # 从市场卡片的「详情」入口进
    pg.goto(M + '/market'); pg.wait_for_selector('[data-testid=mkt-detail]')
    cell = pg.locator('.wm-mkt-cell', has=pg.locator(f'[data-testid=mkt-detail][href="/market/wb/{W["id"]}"]')).first
    box = cell.bounding_box(); d = cell.locator('[data-testid=mkt-detail]').bounding_box(); go = cell.locator('.wm-mkt-go').bounding_box()
    check('「详情」在卡片右下角、「打开 →」右边同一行，是两个字的文字链接（右上角是质量评级那一格，不放东西）',
          d['y'] > box['y'] + box['height'] / 2 and d['x'] + d['width'] > box['x'] + box['width'] * 0.8 and d['x'] >= go['x'] + go['width'] and abs((d['y'] + d['height'] / 2) - (go['y'] + go['height'] / 2)) < 6
          and cell.locator('[data-testid=mkt-detail]').inner_text().strip() == '详情', (box, d, go))
    pg.locator(f'[data-testid=mkt-detail][href="/market/wb/{W["id"]}"]').click(); pg.wait_for_selector('[data-testid=wbd-main]')
    check('从卡片右下角的「详情」进来：地址是 /market/wb/<id>，名字对', pg.url.endswith(f'/market/wb/{W["id"]}') and pg.locator('[data-testid=wbd-name]').inner_text().strip() == W['name'], pg.url)
    crumb = pg.locator('.wm-top-crumb').inner_text().replace('\n', ' ')
    check('顶栏「工作台市场 / 台名」', '工作台市场' in crumb and W['name'] in crumb, crumb)
    # #1288：有说明显示原文；缺说明（空串 / 只有空格 / 占位文案「待补说明」）改弹 warning Alert，不再用一段灰字
    desc_now = str(W.get('description') or '').strip()
    desc_missing = not desc_now or desc_now == '待补说明'
    desc_text = pg.locator('[data-testid=wbd-desc]').inner_text().strip()
    if desc_missing:
        check('头部有在线状态；未填说明时弹 warning Alert 并点名四件事',
              pg.locator('[data-testid=wbd-status]').count() == 1
              and pg.locator('[data-testid=wbd-desc].ant-alert-warning').count() == 1
              and all(k in desc_text for k in ('待补说明', '用途', '数据来源', '谁维护', '更新方式')), desc_text)
    else:
        check('头部有在线状态；有说明显示原文', pg.locator('[data-testid=wbd-status]').count() == 1 and desc_text == desc_now, desc_text)
    check('不是管理员：没有「管理」那一栏，写一句由管理员来', pg.locator('[data-testid=wbd-admin]').count() == 0 and pg.locator('[data-testid=wbd-readonly]').count() == 1)
    # 主要内容左边、管理右边，合起来占满；没有管理那一栏时主要内容占满。返回 [左边缩进, 右边空着, 管理和主要内容并排]
    laid = lambda: pg.evaluate("() => { const r = (s) => document.querySelector(s)?.getBoundingClientRect(), b = r('.wm-page-body'), m = r('[data-testid=wbd-main]'), a = r('[data-testid=wbd-admin]'); return [Math.round(m.left - b.left), Math.round(b.right - (a ?? m).right), !!a && a.left > m.right && Math.abs(a.top - m.top) < 1]; }")
    check('不是管理员：内容占满这一页', laid() == [0, 0, False], laid())
    pg.locator('[data-testid=wbd-open]').click(); pg.wait_for_url(re.compile(rf'/use/{W["id"]}$'))
    check('「打开」去 /use/<id>', pg.url.endswith(f'/use/{W["id"]}'))
    # #1289 跟进（评审必改）：上面挑的台走到这里已经被前面的脚本写上了说明，缺说明那一支在 CI 里一次都没真跑过——
    # 当时把 WorkbenchDetail.tsx 的接线改回「看 description 原文」，没有任何在跑的断言会红。
    # 所以另建两个「没写说明」的台（说明是空串；说明是占位文案「待补说明」——needsDescription 把它也算缺说明），真走一遍这一支。
    # 四类落空都判失败，不悄悄跳过：建不成；从清单里取不到样本或说明不符；页面上不是 warning Alert；用完没解除注册（从清单读回核对）。
    def adm(method, path, body=None):
        q = urllib.request.Request(M + path, method=method, headers={'content-type': 'application/json', 'x-admin-token': TOK},
                                   data=None if body is None else json.dumps(body).encode())
        with urllib.request.urlopen(q) as r: return json.load(r)
    def wb_list():
        with urllib.request.urlopen(urllib.request.Request(M + '/api/workbenches')) as r: return json.load(r)
    SAMPLES = (('空串', ''), ('占位文案', '待补说明'))
    md = {}
    try:
        for tag, desc in SAMPLES:
            try:
                # #1287 服务端必填：建台时不能没有说明，空串样本先带占位建成、再用 PUT（partial 不拦）清成空串——测的仍是详情页占位面
                md[tag] = adm('POST', '/api/workbenches', {'name': '缺说明详情合成台-' + tag, 'url': M + '/api/health?md=' + str(len(md) + 1),
                                                           'type': 'web', 'category': '合成', 'description': desc or '待补说明'})
                if desc == '':
                    adm('PUT', '/api/workbenches/' + str(md[tag]['id']), {'description': ''})
            except Exception as e:
                check('另建一个没写说明的台（' + tag + '）', False, str(e)[:200])
        for tag, desc in SAMPLES:
            if tag not in md: continue
            # 样本从页面读的那份清单里取（同详情页用的接口），不看建的时候回的那一行；说明要恰好是这一种
            md_row = next((w for w in wb_list() if w['id'] == md[tag]['id']), {})
            check('没写说明的台（' + tag + '）：另建的台说明恰好是' + ('空串' if desc == '' else '占位文案「待补说明」') + '（取不到或不符都算失败）',
                  md_row.get('id') == md[tag]['id'] and str(md_row.get('description') or '') == desc, md_row.get('description'))
            pg.goto(M + f'/market/wb/{md[tag]["id"]}'); pg.wait_for_selector('[data-testid=wbd-main]')
            md_desc = pg.locator('[data-testid=wbd-desc]').inner_text().strip()
            check('没写说明的台（' + tag + '）：说明处弹 warning Alert（不是一段灰字），点名四件事',
                  pg.locator('[data-testid=wbd-desc].ant-alert-warning').count() == 1
                  and pg.locator('.wm-wbd-desc[data-testid=wbd-desc]').count() == 0
                  and all(k in md_desc for k in ('待补说明', '用途', '数据来源', '谁维护', '更新方式')), md_desc)
            check('没写说明的台（' + tag + '）：头部照常有在线状态，「打开」还在',
                  pg.locator('[data-testid=wbd-status]').count() == 1 and pg.locator('[data-testid=wbd-open]').count() == 1)
    finally:
        for tag in md:
            try: adm('DELETE', f'/api/workbenches/{md[tag]["id"]}')
            except Exception as e: check('没写说明的台（' + tag + '）：解除注册的请求没成功', False, str(e)[:200])
        if md:
            ids = [md[t]['id'] for t in md]
            try:
                left = [str(w['id']) for w in wb_list() if w['id'] in ids]
                check('另建的台用完都解除了注册（从清单读回核对）', not left, ','.join(left))
            except Exception as e:
                check('另建的台用完都解除了注册（从清单读回核对）', False, str(e)[:200])

    # 这个台的数据视图（#674）：数据视图的台清单里有 workbench_id 正好是这个台号的，就列它的视图名；别的情况整块不出现
    BV = re.compile(r'/api/bench-views$'); DOC = re.compile(r'/api/bench-views/syn-bench/view$')
    def bench_list(match):
        return lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'benches': [{'slug': 'syn-bench', 'title': '合成台', 'workbench_id': W['id'] if match else 99999}, {'slug': 'syn-other', 'title': W['name'], 'workbench_id': None}]}))
    # 视图文档的请求与应答都记下来（任何台的，不只 syn-bench）：页面是先取清单、对上了台才取视图文档，再画这一块
    ANY_DOC = re.compile(r'/api/bench-views/[^/]+/view$'); doc_req, doc_resp = [], []
    pg.on('request', lambda r: doc_req.append(r.url) if ANY_DOC.search(r.url) else None)
    pg.on('response', lambda r: doc_resp.append(r.url) if ANY_DOC.search(r.url) else None)
    pg.route(DOC, fake(200, {'view': {'content': {'views': [{'key': 'board', 'title': '合成看板'}, {'key': 'rows', 'title': '合成明细'}]}}}))
    pg.route(BV, bench_list(True)); pg.goto(M + f'/market/wb/{W["id"]}'); pg.wait_for_selector('[data-testid=wbd-views]')
    check('有对应的数据视图台：列视图的名字（只读），说在驾驶舱里怎么挂', [t.strip() for t in pg.locator('[data-testid=wbd-view]').all_inner_texts()] == ['合成看板', '合成明细'] and '驾驶舱' in pg.locator('[data-testid=wbd-views]').inner_text())
    for label, handler in (('没有 workbench_id 对上的（同名的台不算）', bench_list(False)), ('清单 403（没权限）', fake(403, {'error': 'bench_views_forbidden'})), ('数据视图没开（404）', fake(404, {'error': 'bench_views_off'}))):
        pg.unroute(BV); pg.route(BV, handler)
        # 证明「没有」：先等清单那次应答到了、页面画完。这几种情况页面本不该再去取视图文档——
        # 断言没发出过；要是发出了（回归），就等它的应答回来、页面画完，再看块在不在
        doc_req.clear(); doc_resp.clear()
        def load():
            with pg.expect_response(BV, timeout=10000): pg.goto(M + f'/market/wb/{W["id"]}')
        soft(load); pg.wait_for_selector('[data-testid=wbd-main]'); painted(pg)
        if doc_req: until(pg, lambda: len(doc_resp) >= len(doc_req)); painted(pg)
        check(f'{label}：不去取视图文档，整块不出现，不报错', not doc_req and pg.locator('[data-testid=wbd-views]').count() == 0 and pg.locator('.ant-alert-error').count() == 0, doc_req)
    pg.unroute(BV); pg.route(BV, bench_list(True)); pg.unroute(DOC); pg.route(DOC, fake(403, {'error': 'forbidden'}))
    # 证明「没有」：先等视图那次（403）的应答到了、页面画完
    def load_doc():
        with pg.expect_response(DOC, timeout=10000): pg.goto(M + f'/market/wb/{W["id"]}')
    soft(load_doc); pg.wait_for_selector('[data-testid=wbd-main]'); painted(pg)
    check('对上了但视图读不到（403）：整块不出现', pg.locator('[data-testid=wbd-views]').count() == 0)
    pg.unroute(BV); pg.unroute(DOC)

    # 读不到的几种
    for path, want in [('/market/wb/abc', 'gone'), ('/market/wb/999999', 'gone')]:
        pg.goto(M + path); pg.wait_for_selector('[data-testid=wbd-problem]')
        check(f'{path}：说这个台不在了，有回市场的链接', pg.locator('[data-testid=wbd-problem]').get_attribute('data-kind') == want and '不在了' in pg.locator('[data-testid=wbd-problem]').inner_text())
    ONE = re.compile(rf'/api/workbenches/{W["id"]}$')
    pg.route(ONE, fake(403, {'error': 'forbidden'})); pg.goto(M + f'/market/wb/{W["id"]}'); pg.wait_for_selector('[data-testid=wbd-problem]')
    check('403：说你的账号现在不能查看，不弹口令', '不能查看这个台' in pg.locator('[data-testid=wbd-problem]').inner_text() and pg.locator('.ant-modal').count() == 0)
    pg.unroute(ONE); pg.route(ONE, fake(500, {'error': 'x'})); pg.goto(M + f'/market/wb/{W["id"]}'); pg.wait_for_selector('[data-testid=wbd-problem]')
    retry = pg.get_by_role('button', name='再试一次')
    check('500：说读不到、能再试一次', '读不到这个台' in pg.locator('[data-testid=wbd-problem]').inner_text() and retry.count() == 1)
    pg.unroute(ONE); retry.click(); pg.wait_for_selector('[data-testid=wbd-main]')
    check('再试一次：读到了就显示', pg.locator('[data-testid=wbd-name]').inner_text().strip() == W['name'])
    pg.route(ONE, fake(200, dict(W, enabled=False))); pg.goto(M + f'/market/wb/{W["id"]}'); pg.wait_for_selector('[data-testid=wbd-disabled]')
    check('停用的台，不是管理员：只说已停用，没有「打开」', pg.locator('[data-testid=wbd-open]').count() == 0 and '已经停用' in pg.locator('[data-testid=wbd-disabled]').inner_text())
    pg.unroute(ONE)

    # 管理员
    pg.goto(M + f'/market/wb/{W["id"]}'); pg.wait_for_selector('[data-testid=wbd-main]')
    set_token(pg); pg.wait_for_selector('[data-testid=wbd-admin]')
    check('管理员：管理在右边一栏，和主要内容并排占满这一页', laid() == [0, 0, True], laid())
    writes = []
    def on_check(r): writes.append(('check', r.request.method)); r.fulfill(status=200, content_type='application/json', body=json.dumps(dict(W, last_status='up', last_checked_at='2026-11-12 09:00:00')))
    def on_put(r):
        if r.request.method == 'PUT': writes.append(('put', r.request.post_data)); r.fulfill(status=200, content_type='application/json', body=json.dumps(dict(W, enabled=False)))
        else: r.continue_()
    pg.route(re.compile(rf'/api/workbenches/{W["id"]}/check$'), on_check); pg.route(ONE, on_put)
    pg.locator('[data-testid=wbd-check]').click()
    until(pg, lambda: writes); painted(pg)  # 等截下 POST /check，再等页面把新状态画上
    check('管理员「立即检测」：发 POST /check，状态跟着变', writes == [('check', 'POST')] and pg.locator('[data-testid=wbd-status]').inner_text().strip() != '', writes)
    modal = pg.get_by_role('dialog').filter(has=pg.get_by_test_id('wbd-disable-submit'))
    pg.get_by_test_id('wbd-disable').click(); modal.wait_for()
    modal.get_by_role('button', name='再想想').click()
    # 证明「没有」：先等对话框收起来（点了「再想想」一定会发生），再看没发 PUT
    soft(lambda: modal.wait_for(state='hidden', timeout=10000)); painted(pg)
    check('停用先确认：「再想想」不发请求', [w for w in writes if w[0] == 'put'] == [], writes)
    pg.get_by_test_id('wbd-disable').click(); modal.wait_for()
    modal.get_by_test_id('wbd-disable-submit').click(); pg.wait_for_selector('[data-testid=wbd-enable]')
    modal.wait_for(state='hidden')
    puts = [json.loads(w[1] or '{}') for w in writes if w[0] == 'put']
    check('确认停用：发 PUT {enabled:false}，页面标「已停用」、换成「启用」', puts == [{'enabled': False}] and pg.locator('[data-testid=wbd-off]').count() == 1, puts)
    pg.unroute(ONE); pg.goto(M + f'/market/wb/{W["id"]}'); pg.wait_for_selector('[data-testid=wbd-main]')
    set_token(pg); pg.wait_for_selector('[data-testid=wbd-admin]')  # 口令离开页面就清（#292），再设一次
    pg.locator('[data-testid=wbd-edit]').click(); pg.wait_for_selector('.ant-table-row')
    # 等地址带上 ?q=、表按台名筛到只剩一行
    soft(lambda: pg.wait_for_function("() => location.search.includes('q=') && document.querySelectorAll('.ant-table-row').length === 1", timeout=10000))
    rows = pg.locator('.ant-table-row')
    check('「编辑」回到管理页那一行：地址带 ?q=台名，表里只剩这一行', '/market/manage?q=' in pg.url and rows.count() == 1 and W['name'] in rows.first.inner_text(), (pg.url, rows.count()))
    pg.close()

    # #1086：登记同源卡片，两次点击都走真实的 POST /check。
    req = urllib.request.Request(M + '/api/workbenches', method='POST',
                                 headers={'Content-Type': 'application/json', 'X-Admin-Token': TOK},
                                 data=json.dumps({'name': '待对应合成卡片', 'url': M + '/use/pending-fixture', 'type': 'web', 'description': '用途·待对应合成卡片'}).encode())
    with urllib.request.urlopen(req) as r:
        pending_id = json.load(r)['id']
    pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
    pg.goto(M + f'/market/wb/{pending_id}'); pg.wait_for_selector('[data-testid=wbd-main]')
    set_token(pg)
    endpoint = M + f'/api/workbenches/{pending_id}/check'
    notices = pg.locator('.ant-message-notice:visible')
    with pg.expect_response(lambda r: r.url == endpoint and r.request.method == 'POST') as detected:
        pg.locator('[data-testid=wbd-check]').click()
    result = detected.value.json()
    soft(lambda: notices.first.wait_for())
    text = ' '.join(notices.all_inner_texts())
    check('详情立即检测：徽标和操作反馈都是待对应', detected.value.ok and result.get('last_status') == 'unknown'
          and result.get('last_error', '').startswith('待对应：') and pg.locator('[data-testid=wbd-status]').inner_text().strip() == '待对应'
          and '检测完了：待对应' in text and '离线' not in text and '还没检查过' not in text, text)
    pg.locator('[data-testid=wbd-edit]').click()
    soft(lambda: notices.first.wait_for(state='hidden'))
    row = pg.get_by_role('row', name=re.compile('待对应合成卡片'))
    row.get_by_role('button', name='更多操作').click()
    with pg.expect_response(lambda r: r.url == endpoint and r.request.method == 'POST') as detected:
        pg.locator('.ant-dropdown:visible [role=menuitem]', has_text=re.compile(r'^检测$')).click()
    result = detected.value.json()
    soft(lambda: notices.first.wait_for())
    text = ' '.join(notices.all_inner_texts())
    check('管理列表检测：徽标和操作反馈都是待对应', detected.value.ok and result.get('last_status') == 'unknown'
          and result.get('last_error', '').startswith('待对应：') and '待对应' in row.inner_text()
          and '待对应合成卡片 待对应' in text and '离线' not in text and '还没检查过' not in text, text)
    pg.close()

    # 技能自己的页面
    SK = [{'slug': 'dsh:syn-skill-a', 'name': '合成技能甲', 'layer': 2, 'layer_name': '开发运维', 'family_parent': '合成族', 'description': '把合成数据整理成表。', 'legacy': False, 'versions': 2, 'active_version': 2},
          {'slug': 'dsh:syn-skill-b', 'name': '合成技能乙', 'layer': 1, 'layer_name': '业务角色', 'family_parent': '', 'description': '', 'legacy': True, 'versions': 1, 'active_version': 1}]
    VS = {'slug': 'dsh:syn-skill-a', 'active_version': 2, 'versions': [
        {'version': 1, 'changelog': '首版', 'breaking': 0, 'active': False, 'file_count': 3, 'total_bytes': 2048, 'reviewed_by': '合成审阅人', 'created_at': '2026-11-10 08:00:00', 'tree_digest': 'sha256:feedfacecafe', 'snapshot_path': 'skill-snapshots/dsh%3Asyn-skill-a/v1'},
        {'version': 2, 'changelog': '改了表头', 'breaking': 1, 'active': True, 'file_count': 4, 'total_bytes': 4096, 'reviewed_by': 'user:syn-reviewer', 'created_at': '2026-11-12 08:00:00', 'tree_digest': 'sha256:0badf00d', 'snapshot_path': 'skill-snapshots/dsh%3Asyn-skill-a/v2'}]}
    pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
    pg.route(re.compile(r'/api/skills(\?.*)?$'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(SK)))
    pg.route(re.compile(r'/api/skills/[^/]+/versions'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(VS)) if 'syn-skill-a' in r.request.url else r.fulfill(status=404, content_type='application/json', body='{"error":"not_found"}'))
    pg.goto(M + '/market?k=技能'); pg.wait_for_selector('[data-testid=mkt-card][data-kind=技能]')
    card = pg.locator('[data-testid=mkt-card][data-kind=技能]', has_text='合成技能甲').first
    check('技能卡片的「查看」去这个技能自己的页面（不是上一版的技能市场总表）', card.get_attribute('href') == '/market/skill/dsh%3Asyn-skill-a', card.get_attribute('href'))
    card.click(); pg.wait_for_selector('[data-testid=skd-main]'); pg.wait_for_selector('[data-testid=skd-version]')
    top = pg.locator('.wm-top').first.inner_text() if pg.locator('.wm-top').count() else ''
    check('技能页的外壳：顶栏是「工作台市场」接技能名（替原来 /skills 页的外壳那条）', '工作台市场' in top and '合成技能甲' in top and pg.locator('[data-testid=wm-side]').count() == 1, top)
    main = pg.locator('[data-testid=skd-main]').inner_text()
    check('技能页：名字、层、现在第几版、说明、族', pg.locator('[data-testid=skd-name]').inner_text() == '合成技能甲' and '开发运维' in main and '现在是第 2 版' in main and '把合成数据整理成表' in main and '合成族' in main, main)
    vers = pg.locator('[data-testid=skd-version]').all_inner_texts()
    check('历次版本：新的在前；现在用的、不兼容的标出来；改了什么、几个文件', len(vers) == 2 and vers[0].startswith('第 2 版') and '现在用的' in vers[0] and '和上一版不兼容' in vers[0] and '改了表头' in vers[0] and '首版' in vers[1] and '3 个文件' in vers[1], vers)
    check('审阅人写名字；像标识的（user:…）不写', '合成审阅人 审过' in vers[1] and 'syn-reviewer' not in vers[0])
    text = pg.locator('main').inner_text()
    check('技能的标识、摘要、快照路径不写在页面的字上', not any(x in text for x in ('dsh:', 'syn-skill-a', 'sha256', 'feedface', 'skill-snapshots')), text[:120])
    pg.close()

    # 技能的正文
    TEXTS = {
        'SKILL.md': '---\nname: syn-skill-a\ndescription: 给程序读的一句\n---\n\n# 合成标题\n\n看[细则](references/more.md)、[脚本](run.py)、[旁边的技能](../syn-skill-b/SKILL.md)、[外面](https://outside.example.invalid/doc)、'
                    '[指不到的](references/none.md)、[坏链接](javascript:window.__bad=1)、[锚点](#合成标题)。\n\n<script>window.__bad=1</script>\n\n<img src="https://outside.example.invalid/a.png" onerror="window.__bad=1">\n\n![合成图](https://outside.example.invalid/b.png)\n\n'
                    '| 列一 | 列二 |\n|---|---|\n| 甲 | 乙 |\n' + '\n| 宽一 | 宽二 | 宽三 |\n|---|---|---|\n| ' + ' | '.join(['`' + 'w' * 40 + '`'] * 3) + ' |\n\n```\n' + 'long ' * 60 + '\n```\n' + '\n一段合成的文字。\n' * 60 + '\n再看一次[细则](references/more.md)。\n',
        'references/more.md': '# 细则\n\n第二份的正文。回到[说明](../SKILL.md)。\n' + '\n又一段合成的文字。\n' * 60,
        'run.py': 'print("合成 | 脚本")\n# 不是标题\n'}
    FILES = [{'path': x, 'size': 1} for x in ['SKILL.md', 'logo.png', 'references/more.md', 'run.py']]
    asked, broken, hold, held = [], [], [], []
    def skfile(r):
        q = parse_qs(urlparse(r.request.url).query).get('path', ['SKILL.md'])[0]
        asked.append(q)
        if broken: broken.pop(); return r.fulfill(status=503, content_type='application/json', body='{"error":"x"}')
        if q in hold: hold.remove(q); held.append(r); return
        base = {'slug': 'dsh:syn-skill-a', 'short_name': 'syn-skill-a', 'version': 2, 'path': q, 'files': FILES}
        if q in TEXTS: return r.fulfill(status=200, content_type='application/json', body=json.dumps({**base, 'content': TEXTS[q]}))
        if q == 'logo.png': return r.fulfill(status=200, content_type='application/json', body=json.dumps({**base, 'binary': True, 'note': 'x'}))
        r.fulfill(status=404, content_type='application/json', body='{"error":"x"}')
    pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
    outside = []; pg.on('request', lambda r: outside.append(r.url) if 'outside.example' in r.url else None)
    pg.route(re.compile(r'/api/skills(\?.*)?$'), fake(200, SK + [{**SK[1], 'slug': 'dsh:syn-skill-c', 'name': '合成技能丙', 'versions': 0, 'active_version': None}]))
    pg.route(re.compile(r'/api/skills/[^/]+/versions'), fake(200, VS))
    pg.route(re.compile(r'/api/skills/[^/]+/file'), skfile)
    HOME = M + '/market/skill/dsh%3Asyn-skill-a'
    pg.goto(HOME); body = pg.locator('[data-testid=skd-body]'); body.wait_for()
    painted(pg); heads = [pg.locator(f'[data-testid={x}]').bounding_box()['y'] for x in ('skd-main', 'skd-text', 'skd-versions')]
    check('正文：缺省看说明文件；开头给程序读的那段不显示；排在名字下面、历次版本上面；刚打开停在页面最上面', body.locator('h1').inner_text() == '合成标题' and '给程序读的一句' not in body.inner_text()
          and heads == sorted(heads) and heads[0] >= 0, (heads, body.inner_text()[:80]))
    check('正文：表格排成表格', body.locator('table').first.locator('th').all_inner_texts() == ['列一', '列二'] and body.locator('table').first.locator('td').all_inner_texts() == ['甲', '乙'], body.locator('table').count())
    check('正文里的脚本、HTML 当字显示，图片只写名字：不执行、不去外面取', body.locator('script, img').count() == 0 and pg.evaluate('window.__bad === undefined') and '（图：合成图）' in body.inner_text() and outside == [], outside)
    links = {a.inner_text(): (a.get_attribute('href'), a.get_attribute('target'), a.get_attribute('rel')) for a in body.locator('a').all()}
    check('正文里的链接：同一个技能的、旁边技能的、外面的（开新页）能点；指不到的、坏的、锚点只是字', links == {'细则': ('/market/skill/dsh%3Asyn-skill-a?file=references%2Fmore.md', None, None), '脚本': ('/market/skill/dsh%3Asyn-skill-a?file=run.py', None, None),
          '旁边的技能': ('/market/skill/dsh%3Asyn-skill-b', None, None), '外面': ('https://outside.example.invalid/doc', '_blank', 'noopener noreferrer')} and '指不到的' in body.inner_text() and '坏链接' in body.inner_text(), links)
    body.locator('a', has_text='细则').last.click(); soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=skd-body] h1')?.textContent === '细则'")); painted(pg)
    head = pg.locator('[data-testid=skd-text]').bounding_box()
    check('点正文末尾的链接：换成那一份，地址带上是哪份，选择框跟着变，回到正文开头', urlparse(pg.url).query == 'file=references%2Fmore.md' and 'references/more.md' in pg.locator('[data-testid=skd-files]').inner_text() and -1 <= head['y'] < 450, (pg.url, head))
    pg.reload(); soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=skd-body] h1')?.textContent === '细则'"))
    check('刷新、把地址发给别人：还是这一份', '第二份的正文' in body.inner_text())
    pg.go_back(); soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=skd-body] h1')?.textContent === '合成标题'"))
    check('后退：回到上一份', urlparse(pg.url).query == '', pg.url)
    pg.locator('[data-testid=skd-files]').click(); pg.locator('.ant-select-item-option', has_text='run.py').click(); soft(body.locator('pre', has_text='合成 | 脚本').wait_for)
    check('在选择框里换：脚本照原样显示，不当 markdown 排', body.locator('pre').first.inner_text().rstrip('\n') == TEXTS['run.py'].rstrip('\n') and body.locator('h1, table').count() == 0, body.inner_text())
    problem = pg.locator('[data-testid=skd-text-problem]')
    pg.goto(HOME + '?file=logo.png'); problem.wait_for()
    check('不是文字的文件：说清楚，不出一堆乱码', '不是文字' in problem.inner_text() and body.count() == 0, problem.inner_text())
    pg.goto(HOME + '?file=gone.md'); problem.wait_for(); said = problem.inner_text()
    problem.get_by_role('button', name='看技能的说明').click(); body.wait_for()
    check('没有这一份（换版以后没了）：说没有，能回到说明', '没有这份文件' in said and body.locator('h1').inner_text() == '合成标题' and urlparse(pg.url).query == '', (said, pg.url))
    broken.append(1); pg.goto(HOME); problem.wait_for(); said = problem.inner_text(); others = pg.locator('[data-testid=skd-version]').count()
    problem.get_by_role('button', name='再试一次').click(); body.wait_for()
    check('正文读不到：只有这一块说读不到、能再试，名字和历次版本照常', '读不到正文' in said and others == 2 and body.locator('h1').inner_text() == '合成标题', (said, others))
    # 先选的那份压着不回，后选的显示出来以后再放它回来
    hold.append('run.py'); pg.locator('[data-testid=skd-files]').click(); pg.locator('.ant-select-item-option', has_text='run.py').click(); until(pg, lambda: len(held) == 1)
    pg.locator('[data-testid=skd-files]').click(); pg.locator('.ant-select-item-option', has_text='references/more.md').click()
    soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=skd-body] h1')?.textContent === '细则'"))
    with pg.expect_response(lambda r: 'run.py' in r.url): held.pop().fulfill(status=200, content_type='application/json', body=json.dumps({'slug': 'dsh:syn-skill-a', 'path': 'run.py', 'files': FILES, 'content': TEXTS['run.py']}))
    painted(pg); pg.wait_for_timeout(200)
    check('连着换两份、前一份后回来：显示的还是后选的那份', body.locator('h1').count() == 1 and body.locator('h1').inner_text() == '细则' and '合成 | 脚本' not in body.inner_text(), body.inner_text()[:60])
    n = len(asked); pg.goto(M + '/market/skill/dsh%3Asyn-skill-c'); pg.wait_for_selector('[data-testid=skd-version]'); painted(pg)
    check('还没有版本的技能：没有正文这一块，也不去取', pg.locator('[data-testid=skd-text]').count() == 0 and len(asked) == n, asked[n:])
    pg.set_viewport_size({'width': 390, 'height': 844}); pg.goto(HOME); body.wait_for(); painted(pg)
    wide = pg.evaluate("() => [document.documentElement.scrollWidth - innerWidth, Math.max(...[...document.querySelectorAll('[data-testid=skd-body] table, [data-testid=skd-body] pre, [data-testid=skd-files]')].map(e => e.getBoundingClientRect().right)) - document.querySelector('[data-testid=skd-text]').getBoundingClientRect().right]")
    check('窄屏：宽表格、长命令在自己那一块里左右滚，选择框不出卡片，页面不横着滚', wide[0] <= 0 and wide[1] <= 0, wide)
    pg.close()

    # 「MCP 网关」建会话：令牌和「怎么调」的那一页一起给
    for has in (True, False):
        pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
        pg.route(re.compile(r'/api/skills/wm-capability-access/file'), fake(200, {'slug': 'syn:wm-capability-access', 'path': 'references/rest.md', 'content': 'x', 'files': []}) if has else fake(404, {'error': 'x'}))
        pg.goto(M + '/mcp-gateways'); set_token(pg)
        pg.get_by_test_id('mcp-session-new').click(); pg.get_by_test_id('mcp-session-name').fill('syn-rest-guide-' + ('a' if has else 'b')); pg.get_by_test_id('mcp-session-create').click()
        box = pg.locator('.ant-modal-confirm'); box.wait_for(); guide = box.locator('[data-testid=mcp-rest-guide] a')
        if has:
            guide.wait_for()
            check('建会话：令牌旁边有「REST 接口说明」，指到技能的那一页，开新页（只显示一次的令牌还在）', guide.get_attribute('href') == '/market/skill/syn%3Awm-capability-access?file=references%2Frest.md' and guide.get_attribute('target') == '_blank' and '令牌仅此一次显示' in box.inner_text(), guide.get_attribute('href'))
        else:
            painted(pg); check('库里没有那个技能：照常给令牌，不留打不开的链接', guide.count() == 0 and '令牌仅此一次显示' in box.inner_text(), box.inner_text()[:80])
        pg.close()
    pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
    pg.route(re.compile(r'/api/skills(\?.*)?$'), fake(200, SK))
    pg.goto(M + '/market/skill/dsh%3Anope'); pg.wait_for_selector('[data-testid=skd-problem]')
    check('没有这个技能：说没有，给回市场的链接', '没有这个技能' in pg.locator('[data-testid=skd-problem]').inner_text() and pg.locator('[data-testid=skd-problem] a', has_text='回到工作台市场').count() == 1)
    for old in ('/skills', '/skills?layer=2'):
        pg.goto(M + old); pg.wait_for_function("() => location.pathname === '/market'"); pg.wait_for_selector('[data-testid=mkt-card][data-kind=技能]')
        check(f'旧链接 {old}：不落到首页、不白屏，跳到市场的「技能」分类（地址带 k=技能），不出上一版那张按层分类的总表',
              parse_qs(urlparse(pg.url).query).get('k') == ['技能'] and pg.locator('.ant-pro-table').count() == 0 and '五层治理' not in pg.locator('body').inner_text(), pg.url)
    pg.close()

    # #1229: use only synthetic directory and sidebar responses.
    pg = b.new_page(viewport={'width': 1440, 'height': 900})
    pg.set_default_timeout(10000)
    pg.route(re.compile(r'/api/sops$'), fake(200, [
        {'slug': 'syn-formal', 'title': '合成正式流程', 'description': '合成说明', 'status': 'published'},
        {'slug': 'syn-test', 'title': '合成探测流程', 'description': '一次性探测合成输入，勿使用', 'status': 'published'},
        {'slug': 'syn-demo', 'title': '合成流程（演示）', 'description': '合成说明', 'status': 'published'},
        {'slug': 'syn-missing', 'title': '合成流程待维护', 'description': '待补说明', 'status': 'published'},
    ]))
    pg.route(re.compile(r'/api/cockpits$'), fake(200, [
        {'id': 101, 'name': '合成空驾驶舱', 'description': '', 'panels': []},
        {'id': 102, 'name': '合成驾驶舱（演示）', 'description': '', 'panels': [{'kind': 'tasks'}]},
        {'id': 103, 'name': '合成产线驾驶舱', 'description': '', 'panels': [{'kind': 'tasks'}]},
    ]))
    pg.goto(M + '/market?k=流程')
    cards = pg.get_by_test_id('mkt-card')
    cards.filter(has_text='合成正式流程').wait_for()
    nav = pg.get_by_role('navigation', name='我的驾驶舱')
    nav.get_by_role('link', name='合成产线驾驶舱', exact=True).wait_for()
    check('#1229 默认目录和侧栏隐藏测试和演示；空的驾驶舱也不占菜单',
          cards.count() == 2 and nav.get_by_role('link').all_inner_texts() == ['合成产线驾驶舱'], nav.inner_text())
    pg.locator('main').get_by_role('checkbox', name='显示测试与演示').check()
    cards.filter(has_text='合成探测流程').wait_for()
    check('#1229 打开开关可找回演示和测试；侧栏里没有另一个开关',
          cards.count() == 4 and nav.get_by_role('checkbox').count() == 0)
    pg.get_by_role('checkbox', name='只看待补说明').check()
    check('#1229 说明筛选只保留待补卡片',
          cards.count() == 1 and '合成流程待维护' in cards.first.inner_text())
    b.close()

print(f'market-detail-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
