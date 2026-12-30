"""#904 台上的 MCP 申请：浏览器这一段；由 scripts/bench-mcp-ui-browser.mjs 起合成实例、经 MCP 提好三条申请后调用，参数为配置 JSON 路径。审批/授予和工具接口不截；仅在读取异常用例替换关注 GET 正文。
  一、看不到的人：只能取数、读视图的 beta，台页面打得开、不出「MCP 授权」，直接打开管理页照服务端说不能管；能看授予、不能批的人看得到申请、没有批准驳回；
  二、找得到：管理层 alpha 在 MCP 网关页「台上的申请」看到三条待批，链到台的授权页；台页面顶栏也有「MCP 授权」；
  三、管理页：一次看一块（待批、当前生效、办过、留痕，选的哪块在地址里）；待批的三条写着编号、会话、工具读写、理由；批准一条（留一句）：状态、谁定的、留的那句、授予标「批准申请 #n」、留痕；
  四、驳回一条：不写理由不能点，写了才驳回；办过的里看得到驳回理由；
  五、对话框开着时这条被别处先批了：照服务端说（409），对话框不关；之后待批清单空了，MCP 网关页那一栏也空了；
  六、调用记录：没办成的按会话、工具、原因归成一行，次数多的在前，页签上写着总数；刷新、换成近 7 天、读不到、一次都没有各是什么样；不是管理员的看不到；
  七、一条条的调用：从会话、从没办成的那一行、从网址都直接到；按会话、工具、时刻、没办成的找，一页一页往前翻；没找到、没找完、读不到、应答晚到各是什么样；从「等你拍板」点过来只列那一条申请；
  八、改授权：同类工具一行，点一下换一挡。存下来的和服务端逐个对：只动点的那一行，管理类要单独给，摆出来的服务端都收，只给到一张台的不会给成所有台；点错了能撤回，没存上说清楚。"""
import json, sys
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout, expect

# 固定等待改成等条件（#954 批 E）：等不到不在等待处抛错，照常往下，由后面原来的断言带着当时的值报
def soft(fn):
    try: fn()
    except PWTimeout: pass
def painted(pg):
    """等页面再画两帧"""
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
cfg = json.load(open(sys.argv[1]))
M, CARD, BENCH, IDS = cfg['base'], cfg['card'], cfg['bench'], cfg['ids']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def row(scope, id): return scope.locator(f'tr[data-row-key="{id}"]')
def see(pg, key): pg.get_by_test_id('bench-mcp-part-' + key).click(); painted(pg)  # 授权页一次看一块
def blocks(pg): return [t.strip() for t in pg.get_by_test_id('bench-mcp-part').locator('button').all_inner_texts()]
NARROWEST = """(box) => { const heads = [...box.querySelectorAll('thead th')].map(e => e.innerText.trim()), cols = ['台', '理由'].map(h => heads.indexOf(h)).filter(i => i >= 0);
  const w = [...box.querySelectorAll('tbody tr[data-row-key]')].flatMap(r => cols.map(i => Math.round(r.children[i].getBoundingClientRect().width))); return w.length ? Math.min(...w) : 0 }"""
def readable(pg, box):
    """窗口收窄到 900，看写字的列（台名、理由）最窄多少；量完还原"""
    pg.set_viewport_size({'width': 900, 'height': 900}); painted(pg); w = box.evaluate(NARROWEST)
    pg.set_viewport_size({'width': 1440, 'height': 900}); painted(pg); return w

with sync_playwright() as p:
    b = p.chromium.launch()
    def ctx_for(session):
        c = b.new_context(viewport={'width': 1440, 'height': 900})
        c.add_cookies([{'name': 'session_id', 'value': session, 'url': M}])
        return c

    print('一、看不到的人')
    ctx = ctx_for(cfg['session_beta']); pg = ctx.new_page(); pg.set_default_timeout(15000)
    # 证明「没有」：台名画出来说明入口应答已经到了（出不出「MCP 授权」也看这份应答），网络静下来、再画两帧再看
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-testid=bench-page-name]'); pg.wait_for_load_state('networkidle'); painted(pg)
    check('只能取数、读视图的人：台页面打得开，没有「管理」，也就没有「MCP 授权」', pg.locator('[data-testid=bar-manage], [data-testid=bench-page-mcp]').count() == 0)
    pg.goto(f'{M}/bench-mcp/{BENCH}'); pg.wait_for_selector('[data-testid=bench-mcp-error]')
    check('直接打开管理页：照服务端说不能管（要有拍板授予），不显示成「没有申请」', '拍板' in pg.locator('[data-testid=bench-mcp-error]').inner_text() and pg.locator('[data-testid=bench-mcp-pending]').count() == 0)
    check('读取失败后有原位重试入口', pg.get_by_test_id('bench-mcp-refresh').count() == 1)
    with pg.expect_response(lambda r: r.url.endswith(f'/api/bench-views/{BENCH}/mcp-grants') and r.status == 403):
        pg.get_by_test_id('bench-mcp-refresh').click()
    pg.get_by_test_id('bench-mcp-error').wait_for()
    check('无权用户重试仍由服务端拒绝，不出现申请或办理按钮', pg.get_by_test_id('bench-mcp-pending').count() == 0 and pg.get_by_test_id('bench-mcp-approve').count() == 0)
    ctx.close()
    ctx = ctx_for(cfg['session_lister']); pg = ctx.new_page(); pg.set_default_timeout(15000)
    pg.goto(f'{M}/bench-mcp/{BENCH}'); pg.wait_for_selector('[data-testid=bench-mcp-pending] tr[data-row-key]')
    check('能看授予、不能批的人：看得到三条待批，但没有批准、驳回，页面说能看不能批',
          pg.locator('[data-testid=bench-mcp-pending] tr[data-row-key]').count() == 3 and pg.locator('[data-testid=bench-mcp-approve]').count() == 0 and pg.locator('[data-testid=bench-mcp-reject]').count() == 0 and '不能批' in pg.locator('[data-testid=bench-mcp-bench]').inner_text())
    ctx.close()

    print('二、找得到')
    ctx = ctx_for(cfg['session_alpha']); pg = ctx.new_page(); pg.set_default_timeout(15000)
    pg.goto(f'{M}/mcp-gateways'); pg.get_by_role('tab', name='台上的申请').click()
    box = pg.locator('[data-testid=mcp-bench-requests]'); box.locator('tr[data-row-key]').first.wait_for()
    keys = [box.locator('tr[data-row-key]').nth(i).get_attribute('data-row-key') for i in range(box.locator('tr[data-row-key]').count())]
    check('MCP 网关页「台上的申请」：三条待批都在，按编号先来先办', keys == [f'{BENCH}:{i}' for i in IDS], keys)
    said = box.locator(f'tr[data-row-key="{BENCH}:{IDS[0]}"]').inner_text()
    check('工具写明是干什么的，代号留在括号里', '看有哪些数据集（dataset_list）' in said and '加行（dataset_append）' in said, said)
    w = readable(pg, box)
    check('窗口窄的时候，台名、理由照样成行，不被工具标签挤成一行一个字', w >= 140, w)
    go = box.locator(f'tr[data-row-key="{BENCH}:{IDS[0]}"] [data-testid=mcp-bench-requests-go]')
    check('每条链到台的授权页', go.get_attribute('href') == f'/bench-mcp/{BENCH}', go.get_attribute('href'))
    discovery = ctx.new_page(); discovery.set_default_timeout(15000)
    discovery.goto(f'{M}/mcp-gateways'); discovery.get_by_role('tab', name='台上的申请').click()
    discovery.locator('[data-testid=mcp-bench-requests] tr[data-row-key]').first.wait_for()
    has_refresh = discovery.get_by_test_id('mcp-bench-requests-refresh').count() == 1
    check('可发现的待批列表有原位刷新入口，无需重载整个网关页', has_refresh)
    pg.goto(f'{M}/use/{CARD}'); pg.locator('[data-testid=bar-manage]').click()
    pg.locator('[data-testid=bench-page-mcp]').click(); pg.wait_for_selector('[data-testid=bench-mcp-pending]')
    check('授权页一次看一块：有待批的先看待批的，别的写着各有几个', blocks(pg) == ['待批的申请 3', '当前生效 0', '办过的申请 0', '留痕'] and pg.get_by_test_id('bench-mcp-part-pending').get_attribute('aria-pressed') == 'true' and pg.locator('.ant-table-wrapper').count() == 1, blocks(pg))
    check('台页面「管理」里的「MCP 授权」：进到这个台的管理页', pg.url.endswith(f'/bench-mcp/{BENCH}') and BENCH in pg.locator('[data-testid=bench-mcp-bench]').inner_text())

    # 浏览器侧暂时离线，不截业务接口或模拟批准/授予应答。
    net = ctx.new_cdp_session(pg)
    net.send('Network.emulateNetworkConditions', {'offline': True, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
    pg.get_by_test_id('bench-mcp-refresh').click()
    pg.get_by_test_id('bench-mcp-error').wait_for()
    check('刷新读取失败显示错误，不把旧列表或空列表当成功', pg.get_by_test_id('bench-mcp-pending').count() == 0 and pg.get_by_test_id('bench-mcp-grants').count() == 0 and ''.join(pg.get_by_test_id('bench-mcp-refresh').inner_text().split()) == '重试')
    net.send('Network.emulateNetworkConditions', {'offline': False, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
    pg.get_by_test_id('bench-mcp-refresh').click()
    pg.locator('[data-testid=bench-mcp-pending] tr[data-row-key]').first.wait_for()
    check('读取恢复后原位重试看见真实三条待批，未把申请当授予', pg.locator('[data-testid=bench-mcp-pending] tr[data-row-key]').count() == 3 and '当前生效 0' in blocks(pg), blocks(pg))

    approve = pg.get_by_test_id('bench-mcp-approve').first
    approve.click()
    decision = pg.get_by_role('dialog').filter(has=pg.get_by_test_id('bench-mcp-dialog'))
    decision.wait_for(state='visible')

    def read_only(route):
        response = route.fetch()
        body = response.json()
        body['can']['decide'] = False
        route.fulfill(response=response, json=body)

    pg.route('**/mcp-grants', read_only)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    pg.get_by_text('你能看、不能批', exact=False).wait_for()
    expect(decision).to_have_count(0)
    expect(approve).to_have_count(0)
    check('同页撤权关闭批准对话框', decision.count() == 0 and approve.count() == 0)
    pg.unroute('**/mcp-grants', read_only)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    approve.wait_for(state='visible')

    print('三、批准')
    pend = pg.locator('[data-testid=bench-mcp-pending]')
    r1 = row(pend, IDS[0]); t1 = r1.inner_text()
    cats = sorted(r1.locator('[data-testid=bench-mcp-tool]').nth(i).get_attribute('data-category') for i in range(r1.locator('[data-testid=bench-mcp-tool]').count()))
    check('待批的一行：编号、会话、工具（一读一写分开标）、理由', f'#{IDS[0]}' in t1 and 'sess-ui' in t1 and '维护巡检记录' in t1 and cats == ['read', 'write'] and pend.locator('tr[data-row-key]').count() == 3, (t1, cats))
    w = readable(pg, pend)
    check('台的授权页也一样：工具写明是干什么的；窗口窄的时候理由照样成行', '加行（dataset_append）' in t1 and w >= 140, (t1, w))
    r1.locator('[data-testid=bench-mcp-approve]').click(); pg.wait_for_selector('[data-testid=bench-mcp-dialog]')
    pg.locator('[data-testid=bench-mcp-note-input]').fill('合成：同意')
    check('批准可以不写理由：「批准」一打开就能点', not pg.locator('[data-testid=bench-mcp-confirm]').is_disabled())
    pg.locator('[data-testid=bench-mcp-confirm]').click()
    pg.wait_for_function(f"() => document.querySelectorAll('[data-testid=bench-mcp-pending] tr[data-row-key]').length === 2")
    check('按钮上的数跟着变', blocks(pg) == ['待批的申请 2', '当前生效 1', '办过的申请 1', '留痕'], blocks(pg))
    see(pg, 'done'); done = pg.locator('[data-testid=bench-mcp-done]'); d1 = row(done, IDS[0]).inner_text()
    actor_el = row(done, IDS[0]).locator('[data-testid=bench-mcp-actor]').first
    check('批准后：从待批里挪到办过的，状态已批准、谁定的显示名字（原始主体放悬停）、留的那句', '已批准' in d1 and 'Synthetic alpha' in d1 and 'user:alpha' not in d1 and actor_el.get_attribute('title') == 'user:alpha' and '合成：同意' in d1, (d1, actor_el.get_attribute('title')))
    see(pg, 'effective'); g = pg.locator('[data-testid=bench-mcp-grant][data-session=sess-ui]'); line = g.inner_text()
    check('当前生效：一个会话一行，写着能用几个只读、几个写的，最近一次是哪条申请给的；选的是哪块在地址里', all(t in line for t in ('sess-ui', '只读 1', '写 1', f'批准申请 #{IDS[0]}')) and pg.url.endswith('?v=effective'), (line, pg.url))
    g.locator('.ant-table-row-expand-icon').click(); g = pg.locator('[data-testid=bench-mcp-effective] .ant-table-expanded-row'); g.wait_for()
    srcs = {g.locator('[data-testid=bench-mcp-grant-tool]').nth(i).get_attribute('data-tool'): g.locator('[data-testid=bench-mcp-grant-tool]').nth(i).inner_text() for i in range(g.locator('[data-testid=bench-mcp-grant-tool]').count())}
    check('现有授予：两个工具都在，写明是干什么的，标着「批准申请 #编号」（和直接授予分得开）', set(srcs) == {'dataset_list', 'dataset_append'} and all(f'批准申请 #{IDS[0]}' in v for v in srcs.values()) and '加行（dataset_append）' in srcs.get('dataset_append', ''), srcs)
    see(pg, 'log'); check('留痕里有这次批准', '批准申请' in pg.locator('[data-testid=bench-mcp-log]').inner_text())
    pg.reload(); pg.wait_for_selector('[data-testid=bench-mcp-log]'); check('刷新：还停在「留痕」', pg.get_by_test_id('bench-mcp-part-log').get_attribute('aria-pressed') == 'true'); see(pg, 'pending')

    if has_refresh:
        with discovery.expect_response(lambda r: r.url.endswith('/api/attention') and r.status == 200):
            discovery.get_by_test_id('mcp-bench-requests-refresh').click()
        discovery.wait_for_function("() => document.querySelectorAll('[data-testid=mcp-bench-requests] tr[data-row-key]').length === 2")
        check('另一页批准后，列表刷新读取真实后端，移除已批准项且保留其余待批', discovery.locator(f'tr[data-row-key="{BENCH}:{IDS[0]}"]').count() == 0
              and discovery.locator('[data-testid=mcp-bench-requests-go]').count() == 2)
        # HTTP 成功不代表正文有效；审批/授予仍用真实隔离后端。
        for label, payload in [('截断JSON', '{"items": ['), ('缺失items', '{"counts":{"total":0}}'), ('items不是数组', '{"items":{}}')]:
            def invalid_attention(route):
                route.fulfill(status=200, content_type='application/json', body=payload)
            discovery.route('**/api/attention', invalid_attention)
            try:
                with discovery.expect_response(lambda r: r.url.endswith('/api/attention') and r.status == 200):
                    discovery.get_by_test_id('mcp-bench-requests-refresh').click()
                discovery.wait_for_function("() => document.querySelector('[data-testid=mcp-bench-requests-error], [data-testid=mcp-bench-requests-empty]') !== null")
                check(f'HTTP200正文无效（{label}）保持读取错误和重试，不显示假空态', discovery.get_by_test_id('mcp-bench-requests-error').count() == 1
                      and discovery.get_by_test_id('mcp-bench-requests-empty').count() == 0
                      and ''.join(discovery.get_by_test_id('mcp-bench-requests-refresh').inner_text().split()) == '重试')
            finally:
                discovery.unroute('**/api/attention', invalid_attention)
            with discovery.expect_response(lambda r: r.url.endswith('/api/attention') and r.status == 200):
                discovery.get_by_test_id('mcp-bench-requests-refresh').click()
            discovery.wait_for_function("() => document.querySelectorAll('[data-testid=mcp-bench-requests] tr[data-row-key]').length === 2")
            check(f'坏正文（{label}）恢复后重试取回两条真实申请', discovery.get_by_test_id('mcp-bench-requests-error').count() == 0)
        list_net = ctx.new_cdp_session(discovery)
        list_net.send('Network.emulateNetworkConditions', {'offline': True, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
        discovery.get_by_test_id('mcp-bench-requests-refresh').click()
        discovery.get_by_test_id('mcp-bench-requests-error').wait_for()
        check('列表刷新断网不伪装空清单或旧成功，有原位重试', discovery.locator('[data-testid=mcp-bench-requests] tr[data-row-key]').count() == 0
              and discovery.get_by_test_id('mcp-bench-requests-empty').count() == 0
              and ''.join(discovery.get_by_test_id('mcp-bench-requests-refresh').inner_text().split()) == '重试')
        list_net.send('Network.emulateNetworkConditions', {'offline': False, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
        with discovery.expect_response(lambda r: r.url.endswith('/api/attention') and r.status == 200):
            discovery.get_by_test_id('mcp-bench-requests-refresh').click()
        discovery.locator('[data-testid=mcp-bench-requests] tr[data-row-key]').first.wait_for()
        check('恢复网络后重试不命中失败缓存，重新显示两条真实待批及办理链接', discovery.locator('[data-testid=mcp-bench-requests] tr[data-row-key]').count() == 2
              and discovery.get_by_test_id('mcp-bench-requests-error').count() == 0)

    print('四、驳回')
    row(pend, IDS[1]).locator('[data-testid=bench-mcp-reject]').click(); pg.wait_for_selector('[data-testid=bench-mcp-dialog]')
    confirm = pg.locator('[data-testid=bench-mcp-confirm]')
    check('驳回不写理由：不能点', confirm.is_disabled())
    pg.locator('[data-testid=bench-mcp-note-input]').fill('合成：这个会话不看页面')
    confirm.click()
    pg.wait_for_function(f"() => document.querySelectorAll('[data-testid=bench-mcp-pending] tr[data-row-key]').length === 1")
    see(pg, 'done'); d2 = row(done, IDS[1]).inner_text()
    check('驳回后：办过的里状态已驳回、驳回理由回读得到', '已驳回' in d2 and '合成：这个会话不看页面' in d2, d2)
    see(pg, 'effective'); pg.locator('[data-testid=bench-mcp-grant] .ant-table-row-expand-icon').click(); g.wait_for()
    check('驳回的工具没进现有授予', g.locator('[data-tool=dataset_list]').count() == 1 and g.locator('[data-tool=view_get]').count() == 0); see(pg, 'pending')

    print('五、别处先批了')
    row(pend, IDS[2]).locator('[data-testid=bench-mcp-approve]').click(); pg.wait_for_selector('[data-testid=bench-mcp-dialog]')
    other = ctx.request.post(f'{M}/api/bench-views/{BENCH}/mcp-requests/{IDS[2]}', data={'approve': True, 'note': '合成：别处先批'}, headers={'origin': M, 'sec-fetch-site': 'same-origin'})
    pg.locator('[data-testid=bench-mcp-confirm]').click(); pg.wait_for_selector('[data-testid=bench-mcp-dialog-msg]')
    check('对话框开着时别处先批了：照服务端说（已经批准过了），对话框不关', other.status == 200 and '批准过' in pg.locator('[data-testid=bench-mcp-dialog-msg]').inner_text() and pg.locator('[data-testid=bench-mcp-dialog]').count() == 1, (other.status, pg.locator('[data-testid=bench-mcp-dialog-msg]').inner_text()))
    pg.get_by_test_id('bench-mcp-refresh-status').click()
    expect(pg.get_by_test_id('bench-mcp-part-pending')).to_have_text('待批的申请 0')
    turned = pg.get_by_test_id('bench-mcp-part-effective').get_attribute('aria-pressed') == 'true'; see(pg, 'done')
    check('待批的办完了：直接看到当前生效的', turned)
    check('冲突后只读最新状态：待批空了，原申请是已批准，对话框关闭', pg.get_by_test_id('bench-mcp-dialog').count() == 0 and '已批准' in row(pg.locator('[data-testid=bench-mcp-done]'), IDS[2]).inner_text())
    pg.goto(f'{M}/mcp-gateways'); pg.get_by_role('tab', name='台上的申请').click(); pg.wait_for_selector('[data-testid=mcp-bench-requests-empty]')
    check('MCP 网关页「台上的申请」也空了，说「没有你能批的」', '没有你能批的' in pg.locator('[data-testid=mcp-bench-requests-empty]').inner_text())
    if has_refresh:
        with discovery.expect_response(lambda r: r.url.endswith('/api/attention') and r.status == 200):
            discovery.get_by_test_id('mcp-bench-requests-refresh').click()
        discovery.get_by_test_id('mcp-bench-requests-empty').wait_for()
        check('批准和驳回全部办完后，原列表刷新为后端确认的空态', discovery.locator('[data-testid=mcp-bench-requests] tr[data-row-key]').count() == 0
              and discovery.get_by_test_id('mcp-bench-requests-error').count() == 0)

    print('六、没办成的调用')
    # alpha 是管理层、不是站内管理员：这一块说要管理员，不一直转圈，也不露一个会话名
    pg.get_by_role('tab', name='调用记录').click(); box = pg.get_by_test_id('mcp-failures'); box.get_by_text('需要管理员').wait_for()
    check('不是管理员：说清要管理员，不转圈，页签上没有数', box.locator('.ant-spin-spinning').count() == 0 and box.locator('tr[data-row-key]').count() == 0 and pg.get_by_role('tab', name='调用记录').inner_text() == '调用记录')
    ctx.close()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page(); pg.set_default_timeout(15000)
    pg.goto(f'{M}/mcp-gateways'); pg.locator('input[type=password]').fill(cfg['admin_token']); pg.get_by_role('button', name='载入').click()
    tab = pg.get_by_role('tab', name='调用记录'); expect(tab).to_contain_text('没办成')
    api = lambda q='': ctx.request.get(f'{M}/api/mcp/failures{q}', headers={'x-admin-token': cfg['admin_token']}).json()
    had = api(); tab.click(); box = pg.get_by_test_id('mcp-failures'); lines = box.locator('tr[data-row-key]'); lines.first.wait_for()
    cells = lambda i: [x.strip() for x in lines.nth(i).locator('td').all_inner_texts()]
    check('页签上不用点开就写着近 24 小时没办成几次', tab.inner_text() == f"调用记录（近 24 小时 {had['total']} 次没办成）", tab.inner_text())
    first = cells(0)
    check('同一个会话、同一个原因归成一行，次数多的在前；没授权写成人话，下面是会话和工具', lines.count() == len(had['groups']) and first[1] == '4' and first[0] == '没有这个台的授权\nsess-ui · dataset_list' and [int(cells(i)[1]) for i in range(lines.count())] == [g['n'] for g in had['groups']], (first, had))
    ctx.request.post(f'{M}/mcp', headers={'authorization': 'Bearer ' + cfg['mcp_token']}, data={'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': 'workbench_register', 'arguments': {}}})
    pg.get_by_test_id('mcp-reload').click(); expect(tab).to_have_text(f"调用记录（近 24 小时 {had['total'] + 1} 次没办成）")
    check('又没办成一次：点页面上的「刷新」，次数跟着变', '2' in [cells(i)[1] for i in range(lines.count())], [cells(i) for i in range(lines.count())])
    with pg.expect_response(lambda r: r.url.endswith('/api/mcp/failures?hours=168') and r.status == 200): box.get_by_text('近 7 天').click()
    expect(tab).to_contain_text('近 7 天')
    check('换成近 7 天：真的按 7 天去取，页签上跟着写', tab.inner_text() == f"调用记录（近 7 天 {api('?hours=168')['total']} 次没办成）", tab.inner_text())
    pg.route('**/api/mcp/failures*', lambda r: r.fulfill(status=503, json={'error': '合成：读不到'})); pg.get_by_test_id('mcp-reload').click()
    pg.get_by_test_id('mcp-failures-error').wait_for()
    check('读不到：照服务端的话说，不拿旧的行当现在的', '合成：读不到' in pg.get_by_test_id('mcp-failures-error').inner_text() and lines.count() == 0)
    pg.unroute('**/api/mcp/failures*'); pg.route('**/api/mcp/failures*', lambda r: r.fulfill(json={'hours': 168, 'since': '2030-01-01 00:00:00', 'total': 0, 'groups': []})); pg.get_by_test_id('mcp-reload').click()
    box.get_by_text('近 7 天的调用都办成了').wait_for()
    check('一次都没有：说都办成了，页签上不挂 0', tab.inner_text() == '调用记录' and pg.get_by_test_id('mcp-failures-error').count() == 0, tab.inner_text())
    ctx.close()

    print('七、一条条的调用')
    ctx = b.new_context(viewport={'width': 1366, 'height': 768}); pg = ctx.new_page(); pg.set_default_timeout(8000); admin = {'x-admin-token': cfg['admin_token']}
    def session(name): return ctx.request.post(f'{M}/api/mcp/sessions', headers=admin, data={'name': name}).json()
    def call(token, name, args={}): return ctx.request.post(f'{M}/mcp', headers={'authorization': 'Bearer ' + token}, data={'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': name, 'arguments': args}})
    busy = session('sess-busy')
    for i in range(56): call(busy['token'], 'access_info')
    for i in range(3): call(busy['token'], 'workbench_register')
    asks = [json.loads(call(busy['token'], 'access_request', {'tools': [t], 'reason': '合成：' + t}).json()['result']['content'][0]['text'])['request']['id'] for t in ('workbench_list', 'workbench_summary')]
    call(session('sess-quiet')['token'], 'access_info'); mixed = session('sess-mixed')['token']
    for args in ({'tools': ['workbench_list']}, {'tools': ['workbench_list']}, {'tools': ['no_such_tool'], 'reason': '合成'}): call(mixed, 'access_request', args)
    log = pg.get_by_test_id('mcp-call-log'); rows = log.locator('tbody tr[data-row-key]'); more = pg.get_by_test_id('mcp-call-more')
    def enter(path):
        pg.goto(M + path); pg.locator('input[type=password]').fill(cfg['admin_token']); pg.get_by_role('button', name='载入').click()
    def wait_rows(n): soft(lambda: pg.wait_for_function('(n) => document.querySelectorAll("[data-testid=mcp-call-log] tbody tr[data-row-key]").length === n && !document.querySelector("[data-testid=mcp-call-log] .ant-spin-spinning")', arg=n))
    def col(i): return sorted(set(' '.join(x.split()) for x in rows.locator(f'td:nth-child({i})').all_inner_texts()))
    def press(loc): soft(lambda: loc.click(timeout=4000))
    def bar(): return pg.url[len(M):]
    def on_tab(): return ' '.join(pg.locator('.ant-tabs-tab-active').first.inner_text().split())
    enter('/mcp-gateways'); press(pg.locator('[data-testid=mcp-see-calls][data-name=sess-busy]').first); wait_rows(50)
    check('会话列表里点「看调用」：到调用记录，只列这个会话的，新的在前，一次 50 条', bar() == '/mcp-gateways?tab=calls&session=sess-busy' and on_tab().startswith('调用记录') and rows.count() == 50 and col(2) == ['sess-busy']
          and rows.locator('td:nth-child(3)').first.inner_text().strip() == 'access_request' and more.inner_text().strip() == '再往前 50 条', (bar(), on_tab(), rows.count(), col(2)))
    press(more.get_by_role('button')); wait_rows(61)
    check('再往前翻：接在后面，不重不漏，翻到头说清就这些', rows.count() == 61 and len(set(rows.evaluate_all('(l) => l.map((e) => e.dataset.rowKey)'))) == 61 and more.inner_text().strip() == '从头到尾就这些', (rows.count(), more.inner_text()))
    pg.go_back(); soft(lambda: pg.wait_for_url('**/mcp-gateways'))
    check('后退：回到会话列表', bar() == '/mcp-gateways' and on_tab() == '会话', (bar(), on_tab()))
    press(pg.get_by_role('tab', name='调用记录')); line = pg.get_by_test_id('mcp-failures').locator('tr[data-row-key]', has_text='sess-busy · workbench_register'); soft(lambda: line.wait_for())
    times = line.locator('td').nth(1).inner_text(); press(line.get_by_text('看这几次')); wait_rows(3)
    check('没办成的那一行点「看这几次」：正好是那几次，每条写着原因；上面那张总表收起来，要看的就在第一屏', 'session=sess-busy&tool=workbench_register&failed=1&error=' in bar() and rows.count() == 3 and times == '3' and pg.get_by_test_id('mcp-failures').count() == 0 and col(2) == ['sess-busy'] and col(3) == ['workbench_register'] and len(col(4)) == 1 and col(4)[0].startswith('失败') and len(col(4)[0]) > 4
          and rows.last.evaluate('(e) => e.getBoundingClientRect().bottom < innerHeight'), (rows.count(), times, col(3), col(4)))
    pg.go_back(); soft(lambda: line.wait_for()); check('后退：回到那张总表', bar() == '/mcp-gateways?tab=calls' and line.count() == 1, bar()); press(line.get_by_text('看这几次')); wait_rows(3)
    enter('/mcp-gateways?tab=calls'); two = pg.get_by_test_id('mcp-failures').locator('tr[data-row-key]', has_text='sess-mixed · access_request'); soft(lambda: two.first.wait_for()); n = two.count(); times = two.first.locator('td').nth(1).inner_text()
    why = two.first.locator('td').first.inner_text().split('\n')[0].strip(); press(two.first.get_by_text('看这几次')); wait_rows(2); reason = pg.get_by_test_id('mcp-call-reason'); chip = reason.inner_text().strip() if reason.count() else ''
    check('同一个工具有两种原因：点哪一行就只列哪一种，和那一行的次数对得上，原因写在条件里', n == 2 and times == '2' and rows.count() == 2 and len(col(4)) == 1 and why in col(4)[0] and chip == '原因：' + why, (n, times, rows.count(), col(4), why, chip))
    press(reason.locator('.ant-tag-close-icon')); wait_rows(3)
    check('叉掉原因：这个工具没办成的都列出来', rows.count() == 3 and len(col(4)) == 2 and 'error=' not in bar() and reason.count() == 0, (rows.count(), col(4), bar()))
    pg.go_back(); soft(lambda: two.first.wait_for()); press(two.first.get_by_text('看这几次')); wait_rows(2); press(log.get_by_label('只看没办成的')); wait_rows(3)
    check('不再只看没办成的：原因也跟着去掉', bar() == '/mcp-gateways?tab=calls&session=sess-mixed&tool=access_request' and rows.count() == 3 and reason.count() == 0, (bar(), rows.count()))
    press(pg.get_by_test_id('mcp-call-clear')); wait_rows(50)
    check('去掉条件：什么会话都有，不带条件的网址', bar() == '/mcp-gateways?tab=calls' and len(col(2)) >= 2 and pg.get_by_test_id('mcp-call-clear').count() == 0, (bar(), col(2)))
    press(rows.locator('a', has_text='sess-quiet').first); wait_rows(1)
    check('点一行里的会话名：只看它的', bar().endswith('session=sess-quiet') and rows.count() == 1 and col(2) == ['sess-quiet'], (bar(), rows.count()))
    enter('/mcp-gateways?tab=calls&session=sess-busy&tool=access_request'); wait_rows(2)
    check('把网址发给别人：打开就是同样的条件，选择框里写着', rows.count() == 2 and col(3) == ['access_request'] and [x.strip() for x in log.locator('.ant-select-selection-item').all_inner_texts()] == ['sess-busy', 'access_request'], (rows.count(), log.locator('.ant-select-selection-item').all_inner_texts()))
    press(log.get_by_label('只看没办成的')); wait_rows(0)
    check('一条都没有：说清是从头到尾找过了', bar().endswith('&failed=1') and '从头到尾找过了，没有对得上的' in log.inner_text() and more.count() == 0, (bar(), log.inner_text()[-80:]))
    press(pg.get_by_test_id('mcp-call-clear')); wait_rows(50); press(log.locator('.ant-picker')); soft(lambda: log.locator('.ant-picker input').fill('2020-01-01 00:00:00')); pg.keyboard.press('Enter'); wait_rows(0)
    check('从某个时刻往前：真的按那个时刻去找', 'until=20' in bar() and '没有对得上的' in log.inner_text(), (bar(), log.inner_text()[-80:]))
    press(pg.get_by_test_id('mcp-call-clear')); wait_rows(50); press(log.locator('.ant-picker')); press(pg.locator('.ant-picker-dropdown:visible .ant-picker-presets li', has_text='一周前')); wait_rows(0)
    check('一点就选好：点「一周前」就照那个时刻去找，不用打字', 'until=20' in bar() and '没有对得上的' in log.inner_text(), (bar(), log.inner_text()[-80:]))
    press(pg.get_by_test_id('mcp-call-clear')); wait_rows(50)
    asked = []
    def part(r):
        asked.append(r.request.url); r.fulfill(json=[], headers={'X-WM-Next-Before-Id': '123'})
    pg.route('**/api/mcp/calls?*', part); press(pg.get_by_test_id('mcp-reload')); wait_rows(0); soft(lambda: more.get_by_text('接着往前找').wait_for())
    said = log.inner_text(); press(more.get_by_role('button')); soft(lambda: pg.wait_for_function('() => !document.querySelector("[data-testid=mcp-call-more] .ant-btn-loading")')); pg.wait_for_timeout(150)
    check('找了一阵还没找完：不说没有，能从停下的地方接着找', '找了一阵还没找到' in said and '没有对得上的' not in said and len(asked) == 2 and asked[-1].endswith('&before_id=123'), (said[-60:], asked))
    pg.unroute('**/api/mcp/calls?*'); press(pg.get_by_test_id('mcp-reload')); wait_rows(50)
    pg.route('**/api/mcp/calls?*', lambda r: r.fulfill(status=503, json={'error': '合成：读不到'})); press(more.get_by_role('button')); soft(lambda: pg.get_by_test_id('mcp-call-error').wait_for())
    kept = rows.count(); pg.unroute('**/api/mcp/calls?*'); press(pg.get_by_test_id('mcp-call-error').get_by_role('button', name='再试一次')); soft(lambda: pg.wait_for_function('() => document.querySelectorAll("[data-testid=mcp-call-log] tbody tr[data-row-key]").length > 50'))
    check('往前翻时读不到：照服务端的话说，已经列出来的留着；再试一次接着翻', kept == 50 and rows.count() > 50 and pg.get_by_test_id('mcp-call-error').count() == 0, (kept, rows.count()))
    pg.route('**/api/mcp/calls?*', lambda r: r.fulfill(status=503, json={'error': '合成：读不到'})); press(log.get_by_label('只看没办成的')); soft(lambda: pg.get_by_test_id('mcp-call-error').wait_for())
    check('换了条件读不到：不拿旧条件的几行冒充', '合成：读不到' in pg.get_by_test_id('mcp-call-error').inner_text() and rows.count() == 0, rows.count())
    pg.unroute('**/api/mcp/calls?*'); hold = {'on': True, 'held': []}
    def slow(r):
        if hold['on'] and 'tool=access_info' in r.request.url: hold['held'].append(r)
        else: r.continue_()
    pg.route('**/api/mcp/calls?*', slow); enter('/mcp-gateways?tab=calls&session=sess-busy&tool=access_info'); soft(lambda: pg.wait_for_function('() => document.querySelector("[data-testid=mcp-call-log] .ant-spin-spinning")'))
    # 下拉框刚打开时还在找位置，Playwright 认它在屏幕外、怎么点都点不中：等它停稳再点
    press(log.locator('.ant-select').nth(1)); pg.wait_for_timeout(400); press(pg.locator('.ant-select-item-option[title=access_request]')); wait_rows(2); hold['on'] = False
    for r in hold['held']: r.continue_()
    pg.wait_for_timeout(400)
    check('先前那次应答晚到：不盖掉现在的条件', len(hold['held']) == 1 and rows.count() == 2 and col(3) == ['access_request'], (len(hold['held']), rows.count(), col(3)))
    pg.unroute('**/api/mcp/calls?*')
    wide = log.locator('.ant-table-content').evaluate('(e) => e.scrollWidth <= e.clientWidth + 1'); pg.set_viewport_size({'width': 390, 'height': 844}); painted(pg)
    slim = pg.evaluate("() => { const m = document.querySelector('.wm-main'), e = document.querySelector('[data-testid=mcp-call-log] .ant-table-content'); return [Math.max(document.documentElement.scrollWidth - innerWidth, m.scrollWidth - m.clientWidth), e.scrollWidth > e.clientWidth]; }"); pg.set_viewport_size({'width': 1366, 'height': 768})
    check('1366 宽：六列都看得到，不用左右滚；390 宽：表在自己框里滚，整页不横着滚', wide and slim[0] <= 0 and slim[1], (wide, slim))
    enter(f'/mcp-gateways?access_request={asks[0]}'); reqs = pg.locator('.ant-tabs-tabpane-active tbody tr[data-row-key]'); soft(lambda: reqs.first.wait_for())
    one = [reqs.count(), reqs.first.get_attribute('data-row-key') if reqs.count() else '', on_tab(), pg.get_by_test_id('mcp-only-request').count()]; press(pg.get_by_role('button', name='看全部待批的')); soft(lambda: expect(reqs).to_have_count(2))
    check('从「等你拍板」点过来：直接到「权限申请」，只列那一条；点一下看全部待批的', one == [1, str(asks[0]), '权限申请（2 待批）', 1] and reqs.count() == 2 and bar() == '/mcp-gateways?tab=requests' and pg.get_by_test_id('mcp-only-request').count() == 0, (one, reqs.count(), bar()))
    ctx.close(); ctx = ctx_for(cfg['session_alpha']); pg = ctx.new_page(); pg.set_default_timeout(8000); sent = []; pg.on('request', lambda r: sent.append(r.url) if '/api/mcp/calls' in r.url else None)
    pg.goto(f'{M}/mcp-gateways?tab=calls&session=sess-busy'); log = pg.get_by_test_id('mcp-call-log'); soft(lambda: log.get_by_text('需要管理员').wait_for()); pg.wait_for_timeout(200)
    check('不是管理员：说清要管理员，不去取，也不露一行', '需要管理员' in log.inner_text() and log.locator('tbody tr[data-row-key]').count() == 0 and sent == [], (log.inner_text()[-60:], sent))
    ctx.close()

    print('八、改授权：一行一挡')
    ctx = b.new_context(viewport={'width': 1366, 'height': 768}); pg = ctx.new_page(); pg.set_default_timeout(8000)
    lv = cfg['levels']; held, left, mine, more = lv['held'], lv['held'][:3], lv['mine'], lv['more']
    def rest(path): return ctx.request.get(M + path, headers=admin).json()
    def stored(): return next(x['grants'] for x in rest('/api/mcp/sessions') if x['id'] == lv['id'])
    tools = rest('/api/mcp/tools'); sort = {t['name']: t['category'] for t in tools}
    his = ['session_list', 'session_read', 'session_watch_list', 'session_say', 'session_watch_note', 'session_watch_add_rounds', 'owner_choice_list', 'owner_lesson_list', 'owner_lesson_write', 'owner_lesson_judge'] # 进会话的、读他的选择的：只有登录着的属主本人给得出去，管理口令来改的不摆
    can = {t['name'] for t in tools if not (t.get('always_allowed') or t.get('delegated_only') or t.get('bench_scoped'))} - set(his)
    box, note = pg.locator('.ant-modal').filter(has_text='授权编辑：sess-levels'), pg.locator('.ant-message-notice')
    lines, diff, save = box.locator('[data-testid=grant-row]'), box.get_by_test_id('grant-diff'), box.get_by_test_id('grant-save')
    def edit(): pg.locator('[data-testid=mcp-grants-edit][data-name=sess-levels]').first.click(); lines.first.wait_for(); painted(pg)
    def level(key): return box.locator(f'[data-testid=grant-row][data-row="{key}"]').get_attribute('data-level')
    def give(key, l): box.get_by_test_id(f'grant-{key}-{l}').click()
    def done(text): soft(lambda: note.filter(has_text=text).first.wait_for()); soft(lambda: box.wait_for(state='hidden'))
    def keep():
        with pg.expect_response(lambda r: r.request.method == 'PUT' and r.url.endswith('/grants')) as got: save.click()
        return got.value.status
    enter('/mcp-gateways'); edit(); odd = box.get_by_test_id('grant-strays').locator('[data-token]')
    check('打开就看得到它现在在哪一挡：没动不能存；早就下线的单列在「名单里还有」', stored() == held and save.is_disabled() and diff.inner_text() == '还没有改动' and level('skill') == 'none' and level('sop') == level('card') == 'some'
          and level(f'card-{mine}') == 'some' and [x.get_attribute('data-token') for x in odd.all()] == [held[3]], (stored(), diff.inner_text(), [level(k) for k in ('skill', 'sop', 'card', f'card-{mine}')]))
    rows_ = [x.get_attribute('data-row') for x in lines.all()]; give('skill', 'read'); early = stored()
    look = {t for t in can if sort[t] == 'read' and t.startswith('skill')}; code = keep(); done('存好了'); now = stored()
    check('只动一行：存下来多出来的正好是那一行只读的几个，原来有的先后不变；点了还没存时一个没动；早就下线的服务端剔掉，说出来', early == held and code == 200 and len(look) > 0 and now[:3] == left and set(now[3:]) == look and note.filter(has_text='已剔除 1 个').count() == 1, (code, now, look))
    pg.get_by_test_id('undo-last').click(); done('撤回了')
    check('点错了：点「撤回」就回到改之前那一份（剔掉的不再带，带上服务端会整个拒）', stored() == left, stored())
    edit(); give('every', 'write'); keep(); done('存好了'); now = stored()
    check('「全部一起」给到「能改」：没有一个管理类的，原来给过的管理类也收回；只给到那张台的不动', {sort[t] for t in now if '@' not in t} == {'read', 'write'} and 'sop_publish' not in now and [t for t in now if '@' in t] == [left[2]] and {t for t in now if '@' not in t} == {t for t in can if sort[t] != 'admin'}, now)
    edit(); [next(x for x in (box.get_by_test_id(f'grant-{k}-{l}') for l in ('all', 'write', 'read')) if x.count()).click() for k in rows_ if k != 'every' and not k.startswith('card-')]
    code = keep(); done('存好了'); now = stored()
    check('每一组都给到头：服务端一个不拒，正好是管理口令能给一个会话的那些；台上的、不用给的、只凭委托的、进会话的、读他的选择的都没摆出来', not {'session', 'lesson'} & set(rows_) and code == 200 and {t for t in now if '@' not in t} == can and 20 < len(can) < len(tools) - 20, (code, sorted(can ^ {t for t in now if '@' not in t}), len(can), len(tools)))
    edit(); give('every', 'none'); box.get_by_test_id('grant-card-add').get_by_text('合成·再加的台').click(); at = level(f'card-{more}'); keep(); done('存好了'); now = stored()
    check('接着又存了几次：只留最近一次的「撤回」，免得点回更早的一份、把后来改的也冲掉', pg.get_by_test_id('undo-last').count() == 1, pg.get_by_test_id('undo-last').count())
    check('只给到一张台：每一个都带着这张台的编号，没有一个给成所有台；加上就是「只看」', at == 'read' and left[2] in now and len(now) > 1 and all(t.endswith(f'@{more}') and sort[t.split('@')[0]] == 'read' for t in now if t != left[2]), (at, now))
    pg.route('**/api/mcp/sessions/*/grants', lambda r: r.fulfill(status=409, json={'error': '合成：没存上'})); was = stored(); soft(lambda: expect(note).to_have_count(0, timeout=12000)); edit(); give('design', 'read'); keep(); soft(lambda: note.filter(has_text='保存失败：合成：没存上').first.wait_for())
    check('没存上：照服务端的话说，窗口留着、点过的留着，没有「撤回」；它能用的一个没变', [x.strip() for x in note.all_inner_texts()] == ['保存失败：合成：没存上'] and box.is_visible() and level('design') == 'read' and save.is_enabled() and stored() == was, (note.all_inner_texts(), stored(), level('design')))
    pg.unroute('**/api/mcp/sessions/*/grants'); give('design', 'none'); check('点回原来那一挡：又是「还没有改动」，不能存', diff.inner_text() == '还没有改动' and save.is_disabled(), diff.inner_text())
    ctx.close()

    print('九、进会话的、读他的选择的工具：只有属主本人给得出去')
    def dialog():
        found = pg.locator('.ant-modal').filter(has_text='授权编辑：sess-levels')
        return found, pg.locator('.ant-message-notice'), found.locator('[data-testid=grant-row]'), found.get_by_test_id('grant-diff'), found.get_by_test_id('grant-save')
    ctx = ctx_for(cfg['session_owner']); pg = ctx.new_page(); pg.set_viewport_size({'width': 1366, 'height': 768}); pg.set_default_timeout(8000); box, note, lines, diff, save = dialog()
    pg.goto(f'{M}/mcp-gateways'); edit(); first = [level(k) for k in ('session', 'lesson')]; give('every', 'write'); together = [level(k) for k in ('session', 'lesson')]; give('session', 'write'); give('lesson', 'write'); code = keep(); done('存好了'); now = stored()
    check('登录着的属主本人：「进会话」「属主的选择和经验」各占一行；「全部一起」给到「能改」不带上它们，点了这两行才给，存得下', [first, together, code] == [['none'] * 2, ['none'] * 2, 200] and set(his) <= set(now) and len(now) > 15, (first, together, code, now))
    ctx.close(); ctx = b.new_context(viewport={'width': 1366, 'height': 768}); pg = ctx.new_page(); pg.set_default_timeout(8000); box, note, lines, diff, save = dialog()
    enter('/mcp-gateways'); edit(); strays_ = box.get_by_test_id('grant-strays').locator('[data-token]'); seen = strays_.all(); told = box.get_by_test_id('grant-strays').inner_text()
    here = [x.get_attribute('data-token') for x in seen]; box.locator('[data-testid=grant-strays] [data-token=session_say]').click(); code = keep(); done('存好了'); now = stored()
    kept = {t for t in his if t != 'session_say'}
    check('管理口令来改：看得到它有这十个，写明只有属主本人给得出去；收回一个照样行，另外九个留着', set(his) <= set(here) and told.count('只有属主本人给得出去') == len(his) and code == 200 and 'session_say' not in now and kept <= set(now), (here, told, code, now))
    ctx.close(); b.close()
print(f'\nbench-mcp-ui-browser: {ok} 过 / {fail} 败'); sys.exit(1 if fail else 0)
