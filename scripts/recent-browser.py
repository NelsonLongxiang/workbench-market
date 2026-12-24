"""全景「最近打开」那一行的浏览器回归；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
合成实例没接登录，「现在是谁」由这里替 /api/auth/me 回答；一张真的卡片，一个数据视图台（入口和取数用合成的应答）。
  · 没开过什么：不占地方；开过的回到全景就在最前面一行，点一下回到原处，停在哪一份视图也记着；
  · 没登录：不记，也不显示；换一个人登录：上一个人的不显示，他一打开什么，这个浏览器里就没有上一个人的了；退出登录当场清掉；
  · 台删了、不让看了：点进去各说各的，回来就不在那一行里了；这会儿读不到的留着，页面也不说「不存在」，给「再试一次」；
  · 存的那一段坏了、浏览器不让存：全景和台照常打开；
  · 总是一行：1366 宽五个，1093 宽四个，390 宽两个，整页不横向滚动。"""
import json, sys, urllib.request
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
who = {'login': None}; card = {'status': 200}; seen = {'bench': True}
def fake(route, body, status=200): route.fulfill(status=status, content_type='application/json', body=json.dumps(body))
def on_me(route): fake(route, {'authenticated': True, 'login': who['login'], 'display_name': '合成甲'} if who['login'] else {'authenticated': False})
def on_bench(route):
    u = urlparse(route.request.url); rest = u.path.split('/')[4:]
    if not seen['bench']: return fake(route, {'error': 'bench_not_found'}, 404)
    if rest == ['entry']: return fake(route, ENTRY)
    if rest == ['changes']: return fake(route, {'cursor': 'c1'})
    v = parse_qs(u.query).get('view', ['board'])[0]
    fake(route, {'title': ENTRY['title'], 'version': 1, 'cursor': 'c1', 'view': {'key': v, 'title': v}, 'params': {}, 'blocks': [{'type': 'stat', 'title': '本月巡检', 'value': 'n', 'data': {'columns': [{'name': 'n', 'type': 'integer', 'label': '次'}], 'rows': [{'n': 4}], 'truncated': False}}]})
def on_card(route): route.continue_() if card['status'] == 200 else fake(route, {'error': 'x'}, card['status'])
def on_bench_card(route): fake(route, {**BENCH, 'url': f'{M}/use/synth-recent'})  # 对应着视图台的卡片：地址指着本站的台页

with sync_playwright() as p:
    b = p.chromium.launch(); errors = []
    def person(**kw):
        ctx = b.new_context(viewport={'width': 1366, 'height': 768}, **kw); pg = ctx.new_page(); pg.set_default_timeout(10000)
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.route('**/api/auth/me', on_me); pg.route(f"**/api/bench-views/{BENCH['id']}/**", on_bench); pg.route(f"**/api/workbenches/{APP['id']}", on_card); pg.route('**/api/bench-views/synth-recent/**', on_bench); pg.route(f"**/api/workbenches/{BENCH['id']}", on_bench_card)
        return ctx, pg
    ctx, pg = person()
    row, items = pg.locator('[data-testid=home-recent]'), pg.locator('[data-testid=home-recent-item]')
    texts = lambda: [' '.join(t.split()) for t in items.all_inner_texts()]
    def click(loc): soft(lambda: loc.click(timeout=4000))
    def said(sel):
        """等这一块出来，念它写了什么；没出来就是空的，由后面的断言报"""
        soft(lambda: pg.locator(sel).wait_for(timeout=4000)); return pg.locator(sel).inner_text() if pg.locator(sel).count() else ''
    def left(n): soft(lambda: pg.wait_for_function("(n) => (JSON.parse(localStorage.getItem('wm.recent') || '{\"list\":[]}').list).length === n", arg=n, timeout=4000))
    stored = lambda: pg.evaluate("(() => { try { return JSON.parse(localStorage.getItem('wm.recent') || 'null'); } catch { return '坏的'; } })()")
    def home():
        """回到全景，等「现在是谁」回来、画完两帧（没有那一行的时候没东西可等）"""
        with pg.expect_response(lambda r: r.url.endswith('/api/auth/me')): pg.goto(M + '/')
        pg.locator('[data-testid=home-summary]').wait_for(); pg.evaluate('() => new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 60))')
    def app():
        pg.goto(f"{M}/use/{APP['id']}"); pg.locator('[data-testid=use-top-bar]').wait_for()
    def bench(view=''):
        pg.goto(f"{M}/use/{BENCH['id']}{view}"); pg.locator('[data-testid=bench-page] .wm-bp-body >> text=本月巡检').wait_for()
    def saved(first):
        soft(lambda: pg.wait_for_function("(w) => (JSON.parse(localStorage.getItem('wm.recent') || '{\"list\":[]}').list[0] || {}).path === w", arg=first, timeout=4000))

    app(); pg.wait_for_timeout(200); home()
    check('没登录：打开过也不记，全景没有这一行', stored() is None and row.count() == 0, (stored(), texts()))
    who['login'] = 'user:alpha'; home()
    check('没开过什么：这一行不占地方', row.count() == 0, texts())
    app(); saved(f"/use/{APP['id']}"); home()
    check('开过一张卡片：回到全景就在', texts() == [APP['name']], texts())
    bench('/rows'); saved(f"/use/{BENCH['id']}/rows"); home()
    check('再开一个数据视图：排在最前，写明停在哪一份', texts() == ['合成·巡检台 巡检明细', APP['name']], texts())
    click(items.first); tab = said('[role=tab][aria-selected=true]')
    check('点一下回到原处：还是那一份视图', pg.url == f"{M}/use/{BENCH['id']}/rows" and tab.strip() == '巡检明细', (pg.url, tab))
    click(pg.locator('[role=tab]', has_text='巡检看板')); saved(f"/use/{BENCH['id']}"); home()
    check('同一个台只有一条；停在默认那一份就只写台名', texts() == ['合成·巡检台', APP['name']], texts())
    check('这一行在「等你拍板」上面，读屏念得出是什么', row.get_attribute('aria-label') == '最近打开' and row.bounding_box()['y'] < pg.locator('.wm-sec-h', has_text='等你拍板').bounding_box()['y'])

    who['login'] = 'user:beta'; home()
    check('换一个人登录：看不到上一个人开过什么', row.count() == 0, texts())
    app(); saved(f"/use/{APP['id']}"); home()
    check('他一打开什么，这个浏览器里就没有上一个人的了', texts() == [APP['name']] and (stored() or {}).get('who') == 'user:beta', stored())

    card['status'] = 500; pg.goto(f"{M}/use/{APP['id']}"); down = said('[data-testid=use-unreadable]'); pg.wait_for_timeout(200)
    check('这会儿读不到：不说「不存在」，那一行里留着', '不存在' not in down and '读不到' in down and len((stored() or {'list': []})['list']) == 1, (down, stored()))
    card['status'] = 200; click(pg.get_by_role('button', name='再试一次')); soft(lambda: pg.locator('[data-testid=use-top-bar]').wait_for())
    check('好了以后点「再试一次」：打开了', pg.locator('[data-testid=use-top-bar]').count() == 1)
    bench(); saved(f"/use/{BENCH['id']}"); card['status'] = 404; home(); before = texts()
    click(items.nth(1)); gone = said('[data-testid=use-missing]'); left(1); home()
    check('台删了：点进去说不存在，回来就不在那一行里了', len(before) == 2 and '工作台不存在' in gone and texts() == ['合成·巡检台'], (before, gone, texts()))
    card['status'] = 200
    bench(); saved(f"/use/{BENCH['id']}"); home(); seen['bench'] = False; click(items.first); no = said('[data-testid=use-bench-denied]'); pg.wait_for_timeout(200); home()
    check('这个台不让看了：点进去照实说，回来就不在那一行里了', no != '' and '合成·巡检台' not in texts(), (no, texts())); seen['bench'] = True

    long = [{'path': f'/use/{i}/v', 'name': f'合成名字很长很长的一个台{i}', 'view': '名字也不短的一份视图', 'at': i} for i in range(1, 6)]
    pg.evaluate("(l) => localStorage.setItem('wm.recent', JSON.stringify({ who: 'user:beta', list: l }))", long)
    for w, h, n in ((1366, 768, 5), (1093, 614, 4), (390, 844, 2)):
        pg.set_viewport_size({'width': w, 'height': h}); home()
        g = pg.evaluate("""() => { const e = document.querySelector('[data-testid=home-recent]'); if (!e) return null; const seen = [...e.querySelectorAll('a')].filter((a) => a.offsetParent);
          return { n: seen.length, rows: new Set(seen.map((a) => Math.round(a.getBoundingClientRect().top))).size, h: Math.round(e.getBoundingClientRect().height), right: Math.max(...seen.map((a) => a.getBoundingClientRect().right)) <= e.getBoundingClientRect().right + 1, page: document.documentElement.scrollWidth <= window.innerWidth }; }""")
        check(f'{w} 宽：{n} 个，一行放完，不顶出去', g == {'n': n, 'rows': 1, 'h': g and g['h'], 'right': True, 'page': True} and g['h'] <= 40, g)
    check('名字截断了，完整的在悬停提示里', items.first.get_attribute('title') == '合成名字很长很长的一个台1 · 名字也不短的一份视图')
    pg.set_viewport_size({'width': 1366, 'height': 768})
    pg.evaluate("localStorage.setItem('wm.recent', '{')"); home()
    check('存的那一段坏了：当没有，全景照常', row.count() == 0 and pg.locator('[data-testid=home-summary]').inner_text().strip() != '')
    app(); saved(f"/use/{APP['id']}"); home(); check('再开一个台就好了', texts() == [APP['name']], texts())
    pg.route('**/api/auth/viewer', lambda r: fake(r, {'error': '账号已停用'}, 403)); pg.route('**/api/auth/logout', lambda r: fake(r, {'ok': True})); home()
    click(pg.locator('[data-testid=wm-me]')); click(pg.get_by_role('button', name='退出')); soft(lambda: pg.wait_for_url('**/login', timeout=4000))
    check('退出登录：这台电脑上不留', stored() is None and pg.url.endswith('/login'), (stored(), pg.url)); ctx.close()

    ctx, pg = person(); row, items = pg.locator('[data-testid=home-recent]'), pg.locator('[data-testid=home-recent-item]')
    pg.add_init_script("Storage.prototype.setItem = () => { throw new Error('quota') }; Storage.prototype.getItem = () => { throw new Error('denied') };")
    app(); opened = pg.locator('[data-testid=use-top-bar]').count(); home()
    check('浏览器不让存也不让读：台打得开，全景照常，没有这一行', opened == 1 and row.count() == 0 and pg.locator('[data-testid=home-summary]').inner_text().strip() != '')
    check('页面没有报错', errors == [], errors[:3]); ctx.close(); b.close()
print(f'recent-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
