"""全景「接着用」的浏览器回归；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
合成实例没接登录，「现在是谁」由这里替 /api/auth/me 回答；一张真的卡片，一个数据视图台（入口和取数用合成的应答）。
  · 没有要拍板的：最近用的那个台放大、带主按钮，点一下回到原处，停在哪一份视图也记着；别的列在下面，名字写全；
  · 有要拍板的：先是要拍板的，「接着用」退到后面，只列三个；
  · 没开过什么：给一个主按钮去工作台市场；没登录：不记，也不显示；
  · 换一个人登录：上一个人的不显示，他一打开什么，这个浏览器里就没有上一个人的了；退出登录当场清掉；
  · 台删了、不让看了：点进去各说各的，回来就不在里面了；这会儿读不到的留着，页面也不说「不存在」，给「再试一次」；
  · 存的那一段坏了、浏览器不让存：全景和台照常打开；
  · 电脑屏两档：七个一屏放完，不用滚，不横向溢出。"""
import json, os, sys, urllib.request
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, Error as PWError
cfg = json.load(open(sys.argv[1])); M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def soft(fn):
    """等条件成立；等不到不在这里抛错，照常往下，由后面的断言报（带着当时的值）"""
    try: fn()
    except PWError: pass
with urllib.request.urlopen(M + '/api/workbenches') as r: CARDS = [w for w in json.load(r) if w.get('enabled', True)]
APP, BENCH = CARDS[0], CARDS[1]
ENTRY = {'bench': {'slug': 'synth-recent', 'title': '合成·巡检台', 'workbench_id': BENCH['id']}, 'version': 1, 'title': '合成巡检总览', 'default_view': 'board',
         'views': [{'key': 'board', 'title': '巡检看板'}, {'key': 'rows', 'title': '巡检明细'}]}
who = {'login': None}; card = {'status': 200}; seen = {'bench': True}; asks = {'n': 0}
def fake(route, body, status=200): route.fulfill(status=status, content_type='application/json', body=json.dumps(body))
def on_me(route): fake(route, {'authenticated': True, 'login': who['login'], 'display_name': '合成甲'} if who['login'] else {'authenticated': False})
def on_bench(route):
    u = urlparse(route.request.url); rest = u.path.split('/')[4:]
    if not seen['bench']: return fake(route, {'error': 'bench_not_found'}, 404)
    if rest == ['entry']: return fake(route, ENTRY)
    if rest == ['changes']: return fake(route, {'cursor': 'c1'})
    v = parse_qs(u.query).get('view', ['board'])[0]
    fake(route, {'title': ENTRY['title'], 'version': 1, 'cursor': 'c1', 'view': {'key': v, 'title': v}, 'params': {}, 'blocks': [{'type': 'stat', 'title': '本月巡检', 'value': 'n', 'data': {'columns': [{'name': 'n', 'type': 'integer', 'label': '次'}], 'rows': [{'n': 4}], 'truncated': False}}]})
def on_attention(route):
    items = [{'source': 'work-items', 'source_id': f'wi-synthetic-{i}', 'category': 'accept', 'title': f'合成：等验收的第 {i} 件', 'waiting_for': 'user:alpha', 'since': '2026-11-12T00:00:00Z', 'answers': ['verify', 'return'], 'object': '', 'phase': '', 'link': '', 'mine': True} for i in range(asks['n'])]
    fake(route, {'items': items, 'counts': {'total': len(items)}, 'sources': {}})
def on_card(route): route.continue_() if card['status'] == 200 else fake(route, {'error': 'x'}, card['status'])
def on_bench_card(route): fake(route, {**BENCH, 'url': f'{M}/use/synth-recent'})  # 对应着视图台的卡片：地址指着本站的台页

with sync_playwright() as p:
    b = p.chromium.launch(); errors = []
    def person(**kw):
        ctx = b.new_context(viewport={'width': 1366, 'height': 768}, **kw); pg = ctx.new_page(); pg.set_default_timeout(10000)
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.route('**/api/auth/me', on_me); pg.route('**/api/attention', on_attention); pg.route(f"**/api/bench-views/{BENCH['id']}/**", on_bench); pg.route(f"**/api/workbenches/{APP['id']}", on_card); pg.route('**/api/bench-views/synth-recent/**', on_bench); pg.route(f"**/api/workbenches/{BENCH['id']}", on_bench_card)
        return ctx, pg
    ctx, pg = person()
    row, items = pg.locator('[data-testid=home-recent]'), pg.locator('[data-testid=home-recent-item]')
    lead, start = pg.locator('.wm-go-lead'), pg.locator('[data-testid=home-start]')
    def texts():
        """每一格：台名，停在别的视图时加上视图名；「几分钟前打开过」另外核"""
        return items.evaluate_all("(l) => l.map((e) => [e.querySelector('b').innerText, ...[...e.querySelectorAll('.wm-go-at > span:not(.wm-num)')].map((x) => x.innerText)].join(' '))")
    def click(loc): soft(lambda: loc.click(timeout=4000))
    def said(sel):
        """等这一块出来，念它写了什么；没出来就是空的，由后面的断言报"""
        soft(lambda: pg.locator(sel).wait_for(timeout=4000)); return pg.locator(sel).inner_text() if pg.locator(sel).count() else ''
    def left(n): soft(lambda: pg.wait_for_function("(n) => (JSON.parse(localStorage.getItem('wm.recent') || '{\"list\":[]}').list).length === n", arg=n, timeout=4000))
    stored = lambda: pg.evaluate("(() => { try { return JSON.parse(localStorage.getItem('wm.recent') || 'null'); } catch { return '坏的'; } })()")
    def home():
        """回到全景，等「现在是谁」回来、画完两帧（没有那一行的时候没东西可等）"""
        with pg.expect_response(lambda r: r.url.endswith('/api/auth/me')): pg.goto(M + '/')
        soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=home-summary]')?.innerText.trim() && !document.querySelector('[data-testid=home-decide-loading]')")); pg.evaluate('() => new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 60))')
    def app():
        pg.goto(f"{M}/use/{APP['id']}"); pg.locator('[data-testid=use-top-bar]').wait_for()
    def bench(view=''):
        pg.goto(f"{M}/use/{BENCH['id']}{view}"); pg.locator('[data-testid=bench-page] .wm-bp-body >> text=本月巡检').wait_for()
    def saved(first):
        soft(lambda: pg.wait_for_function("(w) => (JSON.parse(localStorage.getItem('wm.recent') || '{\"list\":[]}').list[0] || {}).path === w", arg=first, timeout=4000))

    app(); pg.wait_for_timeout(200); home()
    check('没登录：打开过也不记，全景没有这一段', stored() is None and row.count() == 0, (stored(), texts()))
    who['login'] = 'user:alpha'; home()
    main = pg.locator('main'); buttons = pg.locator('main .wm-go-btn, main .ant-btn-primary')
    check('没开过什么：一句话加一个主按钮，去工作台市场选', row.count() == 0 and buttons.all_inner_texts() == ['去工作台市场，选一个台'] and buttons.first.get_attribute('href') == '/market', main.inner_text())
    app(); saved(f"/use/{APP['id']}"); home()
    check('开过一张卡片：回到全景就在最前面，带主按钮，写着什么时候开的', texts() == [APP['name']] and lead.count() == 1 and buttons.all_inner_texts() == ['接着用'] and '打开过' in lead.inner_text() and start.count() == 0, main.inner_text())
    bench('/rows'); saved(f"/use/{BENCH['id']}/rows"); home()
    check('再开一个数据视图：换它在最前，写明停在哪一份', texts() == ['合成·巡检台 停在「巡检明细」', APP['name']] and '合成·巡检台' in lead.inner_text(), texts())
    click(lead.locator('.wm-go-btn')); tab = said('[role=tab][aria-selected=true]')
    check('点「接着用」回到原处：还是那一份视图', pg.url == f"{M}/use/{BENCH['id']}/rows" and tab.strip() == '巡检明细', (pg.url, tab))
    click(pg.locator('[role=tab]', has_text='巡检看板')); saved(f"/use/{BENCH['id']}"); home()
    check('同一个台只有一条；停在默认那一份就只写台名', texts() == ['合成·巡检台', APP['name']], texts())

    asks['n'] = 5; home(); y = lambda loc: loc.bounding_box()['y']
    check('有要拍板的：先是要拍板的，「接着用」在后面、不放大；主按钮归卡片上的答法', y(pg.locator('.wm-sec-h', has_text='等你拍板')) < y(pg.locator('[data-testid=decision-card]').first) < y(row) and lead.count() == 0 and pg.locator('main .wm-go-btn').count() == 0 and texts() == ['合成·巡检台', APP['name']], main.inner_text())
    check('「等你拍板」只列最急的三件，其余给入口；没有要拍板的那句话不出现', pg.locator('[data-testid=decision-card]').count() == 3 and '还有 2 条' in main.inner_text() and '没有要你' not in main.inner_text(), main.inner_text())
    asks['n'] = 0

    who['login'] = 'user:beta'; home()
    check('换一个人登录：看不到上一个人开过什么', row.count() == 0, texts())
    app(); saved(f"/use/{APP['id']}"); home()
    check('他一打开什么，这个浏览器里就没有上一个人的了', texts() == [APP['name']] and (stored() or {}).get('who') == 'user:beta', stored())

    card['status'] = 500; pg.goto(f"{M}/use/{APP['id']}"); down = said('[data-testid=use-unreadable]'); pg.wait_for_timeout(200)
    check('这会儿读不到：不说「不存在」，「接着用」里留着', '不存在' not in down and '读不到' in down and len((stored() or {'list': []})['list']) == 1, (down, stored()))
    card['status'] = 200; click(pg.get_by_role('button', name='再试一次')); soft(lambda: pg.locator('[data-testid=use-top-bar]').wait_for())
    check('好了以后点「再试一次」：打开了', pg.locator('[data-testid=use-top-bar]').count() == 1)
    bench(); saved(f"/use/{BENCH['id']}"); card['status'] = 404; home(); before = texts()
    click(items.nth(1)); gone = said('[data-testid=use-missing]'); left(1); home()
    check('台删了：点进去说不存在，回来就不在「接着用」里了', len(before) == 2 and '工作台不存在' in gone and texts() == ['合成·巡检台'], (before, gone, texts()))
    card['status'] = 200
    bench(); saved(f"/use/{BENCH['id']}"); home(); seen['bench'] = False; click(items.first); no = said('[data-testid=use-bench-denied]'); pg.wait_for_timeout(200); home()
    check('这个台不让看了：点进去照实说，回来就不在「接着用」里了', no != '' and '合成·巡检台' not in texts(), (no, texts())); seen['bench'] = True

    names = ['合成·巡检台', '合成·仓库收发与盘点差异（含分批到货、退货和报损，按周汇总）', '合成·排产看板', '合成·供应商到货跟踪', '合成·质检登记', '合成·设备保养计划', '合成·夜班交接', '合成·排班']
    now = pg.evaluate('Date.now()'); long = [{'path': f'/use/{i}/v', 'name': n, 'view': '本周明细' if i % 2 else '', 'at': now - i * i * 3500000} for i, n in enumerate(names, 1)]
    for w, h in ((1366, 768), (1093, 614), (1920, 940)):  # 1920 宽一行放得下五个：只有三个时也要铺满
        pg.set_viewport_size({'width': w, 'height': h})
        for n, most, name in ((0, 7, '没有要拍板的：七个'), (1, 3, '有要拍板的：三个')):
            asks['n'] = n; pg.evaluate("(l) => localStorage.setItem('wm.recent', JSON.stringify({ who: 'user:beta', list: l }))", long); home()
            g = pg.evaluate("""() => { const m = document.querySelector('.wm-main'), a = [...document.querySelectorAll('[data-testid=home-recent-item]')];
              return { n: a.length, full: a.every((e) => { const b = e.querySelector('b'); return b.scrollWidth <= b.clientWidth + 1 && getComputedStyle(b).textOverflow !== 'ellipsis' }), big: a.every((e) => e.getBoundingClientRect().height >= 32),
                row: (() => { const g = a[0].parentElement.getBoundingClientRect(), top = Math.round(a[0].getBoundingClientRect().top); return Math.round(g.right - Math.max(...a.filter((e) => Math.round(e.getBoundingClientRect().top) === top).map((e) => e.getBoundingClientRect().right))); })(),
                fits: m.scrollHeight <= m.clientHeight + 1, across: m.scrollWidth <= m.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth }; }""")
            if os.environ.get('WM_SHOT'): pg.screenshot(path=f"{os.environ['WM_SHOT']}/home-{w}-{n}.png")  # 本机看样子用，CI 不设
            check(f'{w}×{h}，{name}，名字写全，铺满一行，不横向溢出' + ('，一屏放完不用滚' if n == 0 else ''), g['n'] == most and g['full'] and g['row'] == 0 and g['big'] and g['across'] and (n > 0 or g['fits']), g)
    asks['n'] = 0
    pg.set_viewport_size({'width': 1366, 'height': 768})
    pg.evaluate("localStorage.setItem('wm.recent', '{')"); home()
    check('存的那一段坏了：当没有，全景照常', row.count() == 0 and start.count() == 1 and pg.locator('[data-testid=home-summary]').inner_text().strip() != '')
    app(); saved(f"/use/{APP['id']}"); home(); check('再开一个台就好了', texts() == [APP['name']], texts())
    pg.route('**/api/auth/viewer', lambda r: fake(r, {'error': '账号已停用'}, 403)); pg.route('**/api/auth/logout', lambda r: fake(r, {'ok': True})); home()
    pg.evaluate("localStorage.setItem('wm.rows', '[[\"1/v/0\",50]]'); localStorage.setItem('wm.unseen', '{\"who\":\"user:beta\",\"said\":[]}'); localStorage.setItem('wm.tried', '{\"who\":\"user:beta\",\"at\":{}}'); localStorage.setItem('wm.open', '{\"who\":\"user:beta\",\"words\":\"写到一半\"}'); localStorage.setItem('wm.goals', '{\"who\":\"user:beta\",\"at\":{}}')")
    click(pg.locator('[data-testid=wm-me]')); click(pg.get_by_role('button', name='退出')); soft(lambda: pg.wait_for_url('**/login', timeout=4000))
    left_over = pg.evaluate("['wm.rows', 'wm.unseen', 'wm.tried', 'wm.open', 'wm.goals'].map((k) => localStorage.getItem(k))")
    check('退出登录：最近打开、表格选过的每页几行、对会话说了还没看到的几句、没送到的那句和为什么、开新会话写到一半的、给会话立的目标，这台电脑上都不留', stored() is None and left_over == [None] * 5 and pg.url.endswith('/login'), (stored(), left_over, pg.url)); ctx.close()

    ctx, pg = person(); row, items = pg.locator('[data-testid=home-recent]'), pg.locator('[data-testid=home-recent-item]')
    pg.add_init_script("Storage.prototype.setItem = () => { throw new Error('quota') }; Storage.prototype.getItem = () => { throw new Error('denied') };")
    app(); opened = pg.locator('[data-testid=use-top-bar]').count(); home()
    check('浏览器不让存也不让读：台打得开，全景照常，没有这一段', opened == 1 and row.count() == 0 and pg.locator('[data-testid=home-summary]').inner_text().strip() != '')
    check('页面没有报错', errors == [], errors[:3]); ctx.close(); b.close()
print(f'recent-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
