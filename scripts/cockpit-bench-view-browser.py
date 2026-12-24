"""驾驶舱里的数据视图（#669）浏览器回归；由 scripts/cockpit-bench-view-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
驾驶舱是实例里真的（存着两份视图的引用：一份看得到的台 synth-a，一份看不到的台 synth-hidden）；
数据视图的接口用 page.route 截下、换成合成的应答，并记下页面发了什么。
  一、不能改驾驶舱的人（没有管理身份）：没有「编辑」，也没有「数据视图」的入口；
      看不到的那份只写「你看不到这个台的数据」，小标题是「一份数据视图」——台标识、视图键都不出现在页面上；
  二、能改驾驶舱的人（输了管理口令）：「编辑」里有「数据视图」，打开对话框时「编辑」的弹层收起；
      选台的清单就是服务端给的那几个台（这个人有权限的），清单外的台（驾驶舱里引用着的也算）不出现；
  三、挂上一份：存进驾驶舱（实例里真的多了这条引用），「看板」页签里出现它的小标题「视图名 · 台名」；
  四、共用的筛选：两份都认「月份」的视图，在顶上那一排改一次月份，两份都按新的月份重取（看发出去的取数请求）。"""
import json, re, sys, urllib.request
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout
cfg = json.load(open(sys.argv[1]))
M, TOK, CK = cfg['base'], cfg['token'], cfg['cockpit']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

SETTLED = """(sel) => { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect();
  const host = e.closest('.ant-popover, .ant-dropdown'); if (!host || r.width === 0 || r.height === 0) return false;
  return ![...host.classList].some(c => /-(appear|enter|leave)(-|$)/.test(c)) && !host.classList.contains('ant-popover-hidden') && !host.classList.contains('ant-dropdown-hidden'); }"""
def settled(pg, sel, timeout=10000): pg.wait_for_function(SETTLED, arg=sel, timeout=timeout)
def set_token(pg):
    pg.locator('[data-testid=wm-me]').click()
    pg.locator('[data-testid=wm-me][aria-expanded=true]').wait_for(); settled(pg, '.wm-me-pop')
    pg.locator('.wm-me-pop button', has_text='口令').click()
    pg.locator('.ant-popover input[type=password]').last.wait_for(); settled(pg, '.ant-popover input[type=password]')
    pg.locator('.ant-popover input[type=password]').last.fill(TOK)
    pg.locator('.ant-popover button', has_text='保').last.click()
    pg.wait_for_selector('[data-testid=nav-admin]', timeout=10000)
    pg.keyboard.press('Escape'); pg.mouse.click(800, 64)
    pg.wait_for_function("() => ![...document.querySelectorAll('.ant-popover')].some((e) => !e.classList.contains('ant-popover-hidden') && e.getBoundingClientRect().width > 0)", timeout=10000)  # 等口令那个弹层真收起，不靠固定时长

# 合成的台：synth-a、synth-b 这个人看得到；synth-hidden 看不到（清单里没有，取数 403）
BENCHES = [{'slug': 'synth-a', 'title': '合成·巡检台'}, {'slug': 'synth-b', 'title': '合成·报修台'}]
DOCS = {'synth-a': [{'key': 'board', 'title': '巡检看板'}, {'key': 'rows', 'title': '巡检明细'}], 'synth-b': [{'key': 'main', 'title': '报修概况'}]}
MONTH = {'name': 'month', 'kind': 'month', 'label': '月份'}
SITE = {'name': 'site', 'kind': 'search', 'label': '区域'}
AREAS = {'synth-a': ['北区', '东区'], 'synth-b': ['西区', '北区']}
JOINT_PARAMS = {'month': '2026-03', 'site': '北区'}
JOINT_MARKERS = {'synth-a': '联合响应 · 巡检', 'synth-b': '联合响应 · 报修'}
JOINT_ADOPTED = """(markers) => {
  const panels = [...document.querySelectorAll('[data-testid=ck-bench-view] [data-bb=stat]')];
  return panels.length === markers.length
    && markers.every(m => panels.filter(p => p.innerText.includes(m)).length === 1)
    && panels.every(p => markers.filter(m => p.innerText.includes(m)).length === 1);
}"""
def chosen(box):
    """选择框里现在选的是什么；没选就是空的"""
    at = box.locator('.ant-select-selection-item')
    return at.inner_text() if at.count() else ''
def joint_state_applied(pg, site, month, timeout=5000):
    # 请求在扣住响应前已经写入 renders；必须先等两份面板实际采用本轮联合响应。
    try: pg.wait_for_function(JOINT_ADOPTED, arg=list(JOINT_MARKERS.values()), timeout=timeout)
    except PWTimeout: return False
    last = {(bn, v): ps for bn, v, ps in renders}
    return (all(last.get(k) == JOINT_PARAMS for k in VIEWS)
            and chosen(site) == JOINT_PARAMS['site'] and month.input_value() == JOINT_PARAMS['month'])

flags = {'two': False, 'hold': False}
held = []  # 压住不回的取数（应答由测试自己放行）
def view_result(bench, view, params):
    title = next(b['title'] for b in BENCHES if b['slug'] == bench)
    vt = next(v['title'] for v in DOCS[bench] if v['key'] == view)
    eff = {'month': params.get('month', '2026-01'), **({'site': params['site']} if flags['two'] and params.get('site') else {})}
    fields = [{**MONTH, 'default': '2026-01'}] + ([SITE] if flags['two'] else [])
    n = 63 if eff['month'] == '2026-01' else 42
    stat_title = JOINT_MARKERS[bench] if eff == JOINT_PARAMS else '合成计数'
    return {'title': title, 'version': 1, 'active_version': 1, 'views': DOCS[bench], 'view': {'key': view, 'title': vt}, 'filters': [MONTH] + ([SITE] if flags['two'] else []), 'params': eff,
            'blocks': [{'type': 'filter-bar', 'fields': fields, 'span': 12},
                       {'type': 'stat', 'title': stat_title, 'unit': '次', 'value': 'v', 'span': 3, 'data': {'columns': [{'name': 'v', 'type': 'integer'}], 'rows': [{'v': n}]}},
                       *([{'type': 'table', 'title': '按区域', 'span': 12, 'query': {'dataset': 'x', 'filter': [{'col': 'area', 'op': 'contains', 'value': '$site'}]},
                           'data': {'columns': [{'name': 'area', 'type': 'text', 'label': '区域'}], 'rows': [{'area': a} for a in AREAS[bench] if params.get('site', '') in a]}}] if flags['two'] else [])]}
renders = []
def fake(route, body, status=200): route.fulfill(status=status, content_type='application/json', body=json.dumps(body))
def on_bv(route):
    u = urlparse(route.request.url); parts = u.path.split('/')  # ['', 'api', 'bench-views', <台>, ...]
    if u.path == '/api/bench-views': return fake(route, {'benches': BENCHES})
    bench, rest = parts[3], '/'.join(parts[4:])
    if bench not in DOCS: return fake(route, {'error': 'bench_views_forbidden', 'message': '没有这个台的权限'}, 403)
    if rest == 'view': return fake(route, {'view': {'version': 1, 'active_version': 1, 'content': {'title': 'x', 'views': DOCS[bench]}}})
    if rest == 'render':
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        params = {k[2:]: v for k, v in q.items() if k.startswith('p.')}
        renders.append((bench, q.get('view'), params))
        if flags['hold']: held.append((route, bench, q.get('view'), params)); return None
        return fake(route, view_result(bench, q.get('view'), params))
    return fake(route, {'error': 'not_found'}, 404)

def read_cockpit():
    with urllib.request.urlopen(urllib.request.Request(M + '/api/cockpits', headers={'x-admin-token': TOK})) as r:
        rows = json.load(r)
    c = next(x for x in rows if x['id'] == CK)
    return [p for p in c['panels'] if p.get('kind') == 'bench-view']

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
    pg.route('**/api/bench-views**', on_bv)
    pg.goto(f'{M}/cockpit/{CK}')
    pg.wait_for_selector('[data-testid=ck-bench-view-error]')
    pg.wait_for_selector('[data-testid=ck-bench-view]')
    heads = [h.inner_text() for h in pg.locator('[data-testid=ck-bv-head]').all()]
    body = pg.locator('body').inner_text()
    print('一、不能改驾驶舱的人')
    check('没有「编辑」，也没有「数据视图」的入口', pg.locator('[data-testid=ck-edit]').count() == 0 and pg.locator('[data-testid=ck-bv-manage]').count() == 0)
    check('看不到的那份：写「你看不到这个台的数据」，小标题是「一份数据视图」', '你看不到这个台的数据' in pg.locator('[data-testid=ck-bench-view-error]').inner_text() and '一份数据视图' in heads, heads)
    check('看不到的那份的台标识、视图键不出现在页面上', 'synth-hidden' not in body and 'secret' not in body, [h for h in heads])
    check('看得到的那份：小标题是「视图名 · 台名」', '巡检看板 · 合成·巡检台' in heads, heads)
    # 大视图隔一阵没人看，头一次取会超时：自己接着取，写「还在读」；人离开驾驶舱就不再取
    slow = pg.locator('[data-testid=ck-bench-view-slow]')
    def until(pred):
        for _ in range(500):
            if pred(): return True
            pg.wait_for_timeout(20)
        return pred()
    late = lambda i: fake(held[i][0], {'error': 'timeout', 'message': '台库操作超过时限'}, 504)
    flags['hold'] = True; held.clear(); pg.goto(f'{M}/cockpit/{CK}'); until(lambda: len(held) == 1); before = slow.count()
    late(0); until(lambda: len(held) == 2 and slow.count() == 1)
    check('驾驶舱里的一份算超时：自己接着取，这时写「还在读」', before == 0 and len(held) == 2 and slow.count() == 1 and '还在读' in slow.inner_text(), [before, len(held), slow.count()])
    pg.locator('a[href="/market"]').first.click(); pg.wait_for_url('**/market')
    if len(held) == 2: late(1)
    pg.wait_for_timeout(300)
    check('还没取完就离开了驾驶舱：不再取', len(held) == 2, len(held))
    flags['hold'] = False; held.clear(); pg.goto(f'{M}/cockpit/{CK}'); pg.wait_for_selector('[data-testid=ck-bench-view]')

    print('二、能改驾驶舱的人')
    set_token(pg)
    pg.wait_for_selector('[data-testid=ck-edit]')
    pg.locator('[data-testid=ck-edit]').click()
    pg.locator('[data-testid=ck-bv-manage]').wait_for(); settled(pg, '[data-testid=ck-bv-manage]')
    check('「编辑」里有「数据视图」', pg.locator('[data-testid=ck-bv-manage]').is_visible())
    pg.locator('[data-testid=ck-bv-manage]').click()
    pg.wait_for_selector('[data-testid=ck-bv-manage-panel]')
    pg.locator('.wm-ck-bv-add .ant-select').first.wait_for()
    try: pg.locator('[data-testid=ck-edit-panel]').wait_for(state='hidden', timeout=10000)  # 等「编辑」的弹层真收起，不固定睡；等不到由下面的断言报
    except PWTimeout: pass
    check('打开对话框时「编辑」的弹层收起了（不压在对话框上）', not pg.locator('[data-testid=ck-edit-panel]').is_visible())
    cockpit_url = re.compile(r'/api/cockpits$')
    with urllib.request.urlopen(urllib.request.Request(M + '/api/cockpits', headers={'x-admin-token': TOK})) as response:
        readonly_cockpits = json.load(response)
    cockpit = next(row for row in readonly_cockpits if row['id'] == CK)
    assert cockpit['can']['edit'] is True
    cockpit['can']['edit'] = False

    def revoke_edit(route):
        fake(route, readonly_cockpits)

    pg.route(cockpit_url, revoke_edit)
    with pg.expect_response(cockpit_url):
        pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    pg.get_by_test_id('ck-edit').wait_for(state='detached')
    pg.get_by_test_id('ck-frame').wait_for()
    pg.wait_for_selector('[data-testid=ck-bv-manage-panel]', state='detached')
    check('同页撤权：关闭已打开的数据视图对话框并隐藏编辑入口',
          pg.url == f'{M}/cockpit/{CK}' and pg.locator('[data-testid=ck-edit]').count() == 0)

    pg.unroute(cockpit_url, revoke_edit)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    pg.wait_for_selector('[data-testid=ck-edit]')
    stayed_closed = pg.locator('[data-testid=ck-bv-manage-panel]').count() == 0
    pg.locator('[data-testid=ck-edit]').click()
    settled(pg, '[data-testid=ck-bv-manage]')
    pg.locator('[data-testid=ck-bv-manage]').click()
    pg.wait_for_selector('[data-testid=ck-bv-manage-panel]')
    check('同页恢复权限：对话框保持关闭，点入口可重新打开',
          stayed_closed and pg.url == f'{M}/cockpit/{CK}' and pg.locator('[data-testid=ck-bv-manage-panel]').is_visible())
    rows = [r.inner_text() for r in pg.locator('[data-testid=ck-bv-row]').all()]
    check('已挂的两份都列出来；看不到的那份写「一份数据视图」，不写台标识', len(rows) == 2 and any('一份数据视图' in x for x in rows) and not any('synth-hidden' in x or 'secret' in x for x in rows), rows)
    pg.locator('.wm-ck-bv-add .ant-select').nth(0).click()
    opts = pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')
    opts.first.wait_for()
    names = [o.inner_text() for o in opts.all()]
    check('选台的清单就是服务端给的这个人有权限的台；看不到的台不出现', sorted(names) == sorted(x['title'] for x in BENCHES), names)
    opts.filter(has_text='合成·报修台').first.click()

    print('三、挂上一份')
    pg.wait_for_function("() => !document.querySelectorAll('.wm-ck-bv-add .ant-select')[1].classList.contains('ant-select-disabled')")
    pg.locator('.wm-ck-bv-add .ant-select').nth(1).click()
    pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option', has_text='报修概况').first.click()
    pg.locator('[data-testid=ck-bv-add]').click()
    pg.wait_for_function("() => document.querySelectorAll('[data-testid=ck-bv-row]').length === 3")
    saved = read_cockpit()
    check('存进了驾驶舱：多了这条引用，放在「看板」的最后，原来两条还在', [(x['bench'], x['view'], x['tab'], x['order']) for x in saved] == [('synth-a', 'board', 'board', 0), ('synth-hidden', 'secret', 'board', 1), ('synth-b', 'main', 'board', 2)], saved)
    pg.locator('.ant-modal-close').click()
    pg.wait_for_selector('[data-testid=ck-bv-manage-panel]', state='detached')
    pg.wait_for_function("() => [...document.querySelectorAll('[data-testid=ck-bv-head]')].some(h => h.textContent === '报修概况 · 合成·报修台')")
    check('「看板」页签里出现了它的小标题「报修概况 · 合成·报修台」', True)

    print('四、共用的筛选')
    pg.wait_for_selector('[data-testid=ck-bv-filters] [data-filter=month]')
    check('顶上一排里「月份」只有一个（两份视图同名的合成一项），视图自己的筛选栏不画', pg.locator('[data-testid=ck-bv-filters] [data-filter=month]').count() == 1 and pg.locator('[data-testid=ck-bench-view] [data-bb=filter-bar]').count() == 0)
    before = len(renders)
    inp = pg.locator('[data-testid=ck-bv-filters] [data-filter=month] input')
    inp.click(); inp.fill('2026-02'); inp.press('Enter'); pg.mouse.click(800, 64)
    pg.wait_for_function("() => document.querySelectorAll('[data-testid=ck-bench-view] [data-bb=stat]').length === 2 && [...document.querySelectorAll('[data-testid=ck-bench-view] [data-bb=stat]')].every(s => s.innerText.includes('42'))")
    after = renders[before:]
    got = {(bn, v) for bn, v, ps in after if ps.get('month') == '2026-02'}
    check('改一次月份：两份都按新的月份重取（取数请求里带 p.month=2026-02）', {('synth-a', 'board'), ('synth-b', 'main')} <= got, after)
    check('两份显示的都是新月份的数', all('42' in s.inner_text() for s in pg.locator('[data-testid=ck-bench-view] [data-bb=stat]').all()))
    pg.wait_for_timeout(1500)
    check('改完之后不再来回取数（1.5 秒内没有多余的请求）', len(renders) - before <= 4, renders[before:])

    inp.click(); pg.locator('.ant-picker-dropdown:visible .ant-picker-presets li', has_text='上个月').click()
    last_month = pg.evaluate("() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }")
    check('月份旁边点一下「上个月」就填好，两份都照它重取', until(lambda: {(bn, v) for bn, v, ps in renders if ps.get('month') == last_month} >= {('synth-a', 'board'), ('synth-b', 'main')} and inp.input_value() == last_month), (last_month, inp.input_value(), renders[-2:]))

    print('五、连着改两个共用筛选（第一次取数还没回来就改第二个）')
    flags['two'] = True
    inp.click(); inp.fill('2026-01'); inp.press('Enter'); pg.mouse.click(800, 64)  # 换回去重取一次：这一回视图认「区域」了
    # 两份视图都把这一回的结果收下（都显示 63，也就都知道自己认「区域」）才往下。每份视图只按它最后收下的结果里认的筛选项传值；
    # 只等顶上出现「区域」的话一份收下就够了，另一份的应答要是晚到、又被下面改月份作废，它到放行前都不知道认「区域」，取数就不带——这是间歇红的来源
    pg.wait_for_function("() => { const s = [...document.querySelectorAll('[data-testid=ck-bench-view] [data-bb=stat]')]; return s.length === 2 && s.every((e) => e.innerText.includes('63')); }")
    pg.wait_for_selector('[data-testid=ck-bv-filters] [data-filter=site]')
    site = pg.locator('[data-testid=ck-bv-filters] [data-filter=site]'); site.locator('.ant-select-selector').click()
    menu = pg.locator('.ant-select-dropdown:visible .ant-select-item-option'); until(lambda: menu.count() == 3)
    check('「区域」点开就能选：两份视图里有过的取值合在一起列，一样的只列一次', menu.all_inner_texts() == ['北区', '东区', '西区'], menu.all_inner_texts()); pg.keyboard.press('Escape')
    VIEWS = {('synth-a', 'board'), ('synth-b', 'main')}
    def held_views(pred): return {(bn, v) for _, bn, v, ps in held if pred(ps)}
    flags['hold'] = True; held.clear(); before = len(renders)
    inp.click(); inp.fill('2026-03'); inp.press('Enter'); pg.mouse.click(800, 64)
    for _ in range(250):  # 等到改月份引起的两份取数都确实压在半路，等不到就失败
        if VIEWS <= held_views(lambda ps: ps.get('month') == '2026-03'): break
        pg.wait_for_timeout(20)
    check('（前提）改了月份：两份的取数都压在半路还没回来', VIEWS <= held_views(lambda ps: ps.get('month') == '2026-03'), [h[1:] for h in held])
    site.locator('input').fill('北区'); site.locator('input').press('Enter')
    for _ in range(250):  # 两份都发出带「区域」的取数才往下（原来有一份发出就停，另一份可能还在路上）
        if VIEWS <= held_views(lambda ps: ps.get('site') == '北区'): break
        pg.wait_for_timeout(20)
    last = {}
    for _, bn, v, ps in held: last[(bn, v)] = ps
    check('紧接着改区域：两份视图最后一次取数都同时带着新月份和区域（月份没被冲掉）', bool(last) and all(ps.get('month') == '2026-03' and ps.get('site') == '北区' for ps in last.values()), last)
    check('（反控）联合请求已齐但两份响应还没放行，不能算页面已采用', not joint_state_applied(pg, site, inp, timeout=200))
    flags['hold'] = False
    for route, bn, v, ps in held: fake(route, view_result(bn, v, ps))
    held.clear()
    applied = joint_state_applied(pg, site, inp)
    check('放行以后：两份面板采用可区分的联合响应，最后请求都保持新月份加区域', applied, {(bn, v): ps for bn, v, ps in renders})
    check('放行以后：顶上一排两个框都是选的值', chosen(site) == '北区' and inp.input_value() == '2026-03', (inp.input_value(), chosen(site)))

    print('六、不存在的驾驶舱、列表读不到（不一直转圈）')
    pg.goto(f'{M}/cockpit/999999')
    pg.wait_for_selector('[data-testid=ck-not-found]', timeout=10000)
    check('不存在的编号：写「找不到这个驾驶舱」，不留转圈', '找不到这个驾驶舱' in pg.locator('[data-testid=ck-not-found]').inner_text() and pg.locator('.wm-ck-loading').count() == 0)
    pg.locator('[data-testid=ck-not-found-back]').click()
    pg.wait_for_function("() => location.pathname === '/cockpit'")
    check('「回到驾驶舱列表」回到 /cockpit', pg.url.endswith('/cockpit'), pg.url)
    pg.route(re.compile(r'/api/cockpits$'), lambda r: fake(r, {'error': 'internal'}, 500))
    pg.goto(f'{M}/cockpit/{CK}')
    pg.wait_for_selector('[data-testid=ck-list-error]', timeout=15000)
    check('列表读不到：说「驾驶舱列表读不到」、有「再试一次」，不留转圈', '驾驶舱列表读不到' in pg.locator('[data-testid=ck-list-error]').inner_text() and pg.locator('.wm-ck-loading').count() == 0)
    pg.unroute(re.compile(r'/api/cockpits$'))
    pg.locator('[data-testid=ck-list-retry]').click()
    pg.wait_for_selector('[data-testid=ck-list-error]', state='detached', timeout=10000)
    check('点「再试一次」：读到了就进这个驾驶舱，不再是错误页', pg.locator('[data-testid=ck-not-found]').count() == 0 and pg.locator('[data-testid=ck-list-error]').count() == 0)

    # 清单页也一样：没读到之前只转圈，不先说「还没有驾驶舱」「你只能看」；读不到就说读不到，给「再试一次」
    waiting = []
    for url in (r'/api/cockpits$', r'/api/auth/me$'): pg.route(re.compile(url), lambda r: waiting.append(r))
    pg.goto(f'{M}/cockpit')
    pg.wait_for_selector('.wm-page')
    pg.wait_for_function("() => document.querySelector('[data-testid=ck-list-loading]') || document.querySelector('.wm-page .ant-empty')", timeout=10000)
    said = pg.locator('.wm-page').inner_text()
    check('驾驶舱清单还没读到：只转圈，不说「还没有驾驶舱」，也不说「你只能看」', '还没有驾驶舱' not in said and '你只能看' not in said and pg.locator('.wm-ck-loading').count() == 1, said[:160])
    for url in (r'/api/cockpits$', r'/api/auth/me$'): pg.unroute(re.compile(url))
    for r in waiting:
        if r.request.url.endswith('/api/cockpits'): fake(r, {'error': 'internal'}, 500)
        else: r.continue_()
    pg.wait_for_function("() => !document.querySelector('.wm-ck-loading')", timeout=10000)
    said = pg.locator('.wm-page').inner_text()
    check('驾驶舱清单读不到：说「驾驶舱列表读不到」，不说成「还没有驾驶舱」', '驾驶舱列表读不到' in said and '还没有驾驶舱' not in said, said[:160])
    retry = pg.locator('[data-testid=ck-list-retry]')
    if retry.count(): retry.click(); pg.wait_for_selector('.wm-ck-item', timeout=10000)
    check('点「再试一次」：清单出来了', pg.locator('.wm-ck-item').count() > 0)

    # 新建后直接跳到新编号：手上的列表还没有它，页面要先重读列表，不能说「找不到」，也不能一直转圈
    pg.goto(f'{M}/cockpit')
    set_token(pg)
    pg.evaluate("() => { window.__nf = false; new MutationObserver(() => { if (document.querySelector('[data-testid=ck-not-found]')) window.__nf = true; }).observe(document.body, { childList: true, subtree: true }); }")
    pg.get_by_role('button', name='新建驾驶舱').click()
    pg.wait_for_function("(ck) => /^\\/cockpit\\/\\d+$/.test(location.pathname) && location.pathname !== '/cockpit/' + ck", arg=str(CK), timeout=10000)
    entered = True
    try: pg.wait_for_selector('[data-testid=ck-edit]', timeout=10000)
    except PWTimeout: entered = False
    check('新建后进入新驾驶舱：出现「编辑」，过程中没出现过「找不到」，也没留转圈', entered and not pg.evaluate('() => window.__nf') and pg.locator('.wm-ck-loading').count() == 0, (pg.url, entered, pg.evaluate('() => window.__nf')))
    b.close()

print(f'cockpit-bench-view-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
