"""#904 台上的 MCP 申请：浏览器这一段；由 scripts/bench-mcp-ui-browser.mjs 起合成实例、经 MCP 提好三条申请后调用，参数为配置 JSON 路径。审批/授予和工具接口不截；仅在读取异常用例替换关注 GET 正文。
  一、看不到的人：只能取数、读视图的 beta，台页面打得开、不出「MCP 授权」，直接打开管理页照服务端说不能管；能看授予、不能批的人看得到申请、没有批准驳回；
  二、找得到：管理层 alpha 在 MCP 网关页「台上的申请」看到三条待批，链到台的授权页；台页面顶栏也有「MCP 授权」；
  三、管理页：待批的三条写着编号、会话、工具读写、理由；批准一条（留一句）：状态、谁定的、留的那句、授予标「批准申请 #n」、留痕；
  四、驳回一条：不写理由不能点，写了才驳回；办过的里看得到驳回理由；
  五、对话框开着时这条被别处先批了：照服务端说（409），对话框不关；之后待批清单空了，MCP 网关页那一栏也空了；
  六、调用记录：没办成的按会话、工具、原因归成一行，次数多的在前，页签上写着总数；刷新、换成近 7 天、读不到、一次都没有各是什么样；不是管理员的看不到。"""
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
    check('只能取数、读视图的人：台页面打得开，但顶栏不出「MCP 授权」', pg.locator('[data-testid=bench-page-mcp]').count() == 0)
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
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-testid=bench-page-mcp]')
    pg.locator('[data-testid=bench-page-mcp]').click(); pg.wait_for_selector('[data-testid=bench-mcp-pending]')
    check('台页面顶栏「MCP 授权」：进到这个台的管理页', pg.url.endswith(f'/bench-mcp/{BENCH}') and BENCH in pg.locator('[data-testid=bench-mcp-bench]').inner_text())

    # 浏览器侧暂时离线，不截业务接口或模拟批准/授予应答。
    net = ctx.new_cdp_session(pg)
    net.send('Network.emulateNetworkConditions', {'offline': True, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
    pg.get_by_test_id('bench-mcp-refresh').click()
    pg.get_by_test_id('bench-mcp-error').wait_for()
    check('刷新读取失败显示错误，不把旧列表或空列表当成功', pg.get_by_test_id('bench-mcp-pending').count() == 0 and pg.get_by_test_id('bench-mcp-grants').count() == 0 and ''.join(pg.get_by_test_id('bench-mcp-refresh').inner_text().split()) == '重试')
    net.send('Network.emulateNetworkConditions', {'offline': False, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
    pg.get_by_test_id('bench-mcp-refresh').click()
    pg.locator('[data-testid=bench-mcp-pending] tr[data-row-key]').first.wait_for()
    check('读取恢复后原位重试看见真实三条待批，未把申请当授予', pg.locator('[data-testid=bench-mcp-pending] tr[data-row-key]').count() == 3 and pg.get_by_test_id('bench-mcp-grant').count() == 0)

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
    done = pg.locator('[data-testid=bench-mcp-done]'); d1 = row(done, IDS[0]).inner_text()
    actor_el = row(done, IDS[0]).locator('[data-testid=bench-mcp-actor]').first
    check('批准后：从待批里挪到办过的，状态已批准、谁定的显示名字（原始主体放悬停）、留的那句', '已批准' in d1 and 'Synthetic alpha' in d1 and 'user:alpha' not in d1 and actor_el.get_attribute('title') == 'user:alpha' and '合成：同意' in d1, (d1, actor_el.get_attribute('title')))
    g = pg.locator('[data-testid=bench-mcp-grant][data-session=sess-ui]')
    srcs = {g.locator('[data-testid=bench-mcp-grant-tool]').nth(i).get_attribute('data-tool'): g.locator('[data-testid=bench-mcp-grant-tool]').nth(i).inner_text() for i in range(g.locator('[data-testid=bench-mcp-grant-tool]').count())}
    check('现有授予：两个工具都在，写明是干什么的，标着「批准申请 #编号」（和直接授予分得开）', set(srcs) == {'dataset_list', 'dataset_append'} and all(f'批准申请 #{IDS[0]}' in v for v in srcs.values()) and '加行（dataset_append）' in srcs.get('dataset_append', ''), srcs)
    check('留痕里有这次批准', '批准申请' in pg.locator('[data-testid=bench-mcp-log]').inner_text())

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
    d2 = row(done, IDS[1]).inner_text()
    check('驳回后：办过的里状态已驳回、驳回理由回读得到', '已驳回' in d2 and '合成：这个会话不看页面' in d2, d2)
    check('驳回的工具没进现有授予', g.locator('[data-tool=view_get]').count() == 0)

    print('五、别处先批了')
    row(pend, IDS[2]).locator('[data-testid=bench-mcp-approve]').click(); pg.wait_for_selector('[data-testid=bench-mcp-dialog]')
    other = ctx.request.post(f'{M}/api/bench-views/{BENCH}/mcp-requests/{IDS[2]}', data={'approve': True, 'note': '合成：别处先批'}, headers={'origin': M, 'sec-fetch-site': 'same-origin'})
    pg.locator('[data-testid=bench-mcp-confirm]').click(); pg.wait_for_selector('[data-testid=bench-mcp-dialog-msg]')
    check('对话框开着时别处先批了：照服务端说（已经批准过了），对话框不关', other.status == 200 and '批准过' in pg.locator('[data-testid=bench-mcp-dialog-msg]').inner_text() and pg.locator('[data-testid=bench-mcp-dialog]').count() == 1, (other.status, pg.locator('[data-testid=bench-mcp-dialog-msg]').inner_text()))
    pg.get_by_test_id('bench-mcp-refresh-status').click()
    pg.wait_for_selector('[data-testid=bench-mcp-pending]')
    check('冲突后只读最新状态：待批空了，原申请是已批准，对话框关闭', pg.get_by_test_id('bench-mcp-dialog').count() == 0 and pg.locator('[data-testid=bench-mcp-pending] tr[data-row-key]').count() == 0 and '已批准' in row(pg.locator('[data-testid=bench-mcp-done]'), IDS[2]).inner_text())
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
    ctx.close(); b.close()
print(f'\nbench-mcp-ui-browser: {ok} 过 / {fail} 败'); sys.exit(1 if fail else 0)
