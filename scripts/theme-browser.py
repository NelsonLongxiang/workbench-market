# -*- coding: utf-8 -*-
"""界面深浅的浏览器回归；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
  · 默认浅色，电脑本身是深色也一样；左下角「浅色 / 深色 / 跟随系统」不用滚就看得见，点一下整页就换，不刷新、不发请求；
  · 记在这台电脑上：刷新时，页面脚本还没下载完就已经是深的，不闪白；同时开着的别的标签页一起换；
  · 跟随系统：电脑换了深浅，页面当场跟着换；
  · 打印一律浅色，印完换回来；图表也跟着换，换的那一下不是空图；
  · 下拉、气泡卡比卡片亮一档；主色按钮、勾选框里的勾照深色那套取值；没有深色的外站页面、图片底下照旧是白的；
  · 浏览器不让存：这一页照换。"""
import json, sys, urllib.request
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
from theme_look import pale, turn

cfg = json.load(open(sys.argv[1])); M = cfg['base']
ok = fail = 0
def check(name, good, extra=''):
    global ok, fail
    if good: ok += 1; print('  ✓', name)
    else: fail += 1; print('  ✗', name, extra)
with urllib.request.urlopen(M + '/api/workbenches') as r: CARDS = [w for w in json.load(r) if w.get('enabled', True)]
APP, BENCH = CARDS[0], CARDS[1]
ENTRY = {'bench': {'slug': 'synth-theme', 'title': '合成·巡检台', 'workbench_id': BENCH['id']}, 'version': 1, 'title': '合成巡检总览', 'default_view': 'board', 'views': [{'key': 'board', 'title': '巡检看板'}]}
BAR = {'type': 'bar', 'title': '各泵次数', 'x': 'k', 'y': 'n', 'data': {'columns': [{'name': 'k', 'type': 'text'}, {'name': 'n', 'type': 'number'}], 'rows': [{'k': '一号泵', 'n': 12}, {'k': '二号泵', 'n': 7}]}}
LONG = {'type': 'table', 'title': '巡检记录', 'data': {'columns': [{'name': 'k', 'type': 'text', 'label': '哪一次'}], 'rows': [{'k': f'第 {i + 1} 次'} for i in range(200)]}}
def fake(route, body): route.fulfill(status=200, content_type='application/json', body=json.dumps(body))
def on_bench(route):
    rest = urlparse(route.request.url).path.split('/')[4:]
    if rest == ['entry']: return fake(route, ENTRY)
    if rest == ['changes']: return fake(route, {'cursor': 'c1'})
    fake(route, {'title': ENTRY['title'], 'version': 1, 'cursor': 'c1', 'view': {'key': 'board', 'title': '巡检看板'}, 'params': {}, 'blocks': [BAR, LONG]})

BACK = "(s) => { for (let e = document.querySelector(s); e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)') return c } }"
light = lambda c: sum(int(x) for x in c[4:-1].split(', ')[:3]) / 3 if c and c.startswith('rgb(') else -1
# 截图里那一点的颜色：交给一张空白页解图（CI 没装 Pillow）
DOT = """async ([png, x, y]) => { const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob()), c = new OffscreenCanvas(im.width, im.height).getContext('2d');
  c.drawImage(im, 0, 0); return [...c.getImageData(x, y, 1, 1).data].slice(0, 3) }"""
def until(pg, test, ms=6000):
    for _ in range(ms // 50):
        if test(): return True
        pg.wait_for_timeout(50)
    return bool(test())

with sync_playwright() as p:
    b = p.chromium.launch(); errors = []; blank = b.new_page()
    # 直接问浏览器要图：pg.screenshot() 会等页面读完，压着脚本的时候等不到
    dot = lambda pg, x, y: blank.evaluate(DOT, [pg.context.new_cdp_session(pg).send('Page.captureScreenshot')['data'], int(x), int(y)])
    def person(**kw):
        ctx = b.new_context(viewport={'width': 1366, 'height': 768}, **kw)
        ctx.route(f"**/api/bench-views/{BENCH['id']}/**", on_bench)
        ctx.on('page', lambda pg: (pg.set_default_timeout(10000), pg.on('pageerror', lambda e: errors.append(str(e)))))
        return ctx
    mode = lambda pg: pg.evaluate("document.documentElement.dataset.theme || 'light'")
    on = lambda pg: [e.inner_text() for e in pg.locator('[data-testid=theme-switch] [aria-pressed=true]').all()]
    pick = lambda pg, name: pg.get_by_test_id('theme-switch').get_by_role('button', name=name).click()
    kept = lambda pg: pg.evaluate("localStorage.getItem('wm.theme')")
    # 页面、卡片、侧栏、主色按钮：四处各是什么底
    looks = lambda pg: [light(pg.evaluate(BACK, s)) for s in ('.wm-main', '.wm-side')]

    ctx = person(color_scheme='dark'); pg = ctx.new_page(); pg.goto(M + '/market'); pg.get_by_test_id('theme-switch').wait_for()
    check('没选过：浅色，电脑本身是深色也不跟', mode(pg) == 'light' and on(pg) == ['浅色'] and min(looks(pg)) > 235 and kept(pg) is None, (mode(pg), on(pg), looks(pg)))
    for w, h in [(1366, 768), (1093, 614)]:
        pg.set_viewport_size({'width': w, 'height': h})
        box = [e.bounding_box() for e in pg.get_by_test_id('theme-switch').get_by_role('button').all()]
        words = pg.get_by_test_id('theme-switch').evaluate("(e) => [...e.children].every((x) => x.scrollWidth <= x.clientWidth)")
        check(f'{w}×{h}：三个按钮不用滚就看得见，各不小于 32×32，字没被切', len(box) == 3 and all(x['width'] >= 32 and x['height'] >= 32 and x['y'] >= 0 and x['y'] + x['height'] <= h for x in box) and words, box)
    pg.set_viewport_size({'width': 1366, 'height': 768})
    asked = []; pg.on('request', lambda r: asked.append(r.url)); pg.wait_for_timeout(600); n = len(asked)
    pick(pg, '深色')
    check('点「深色」：页面和侧栏当场变深，按钮亮在「深色」', mode(pg) == 'dark' and on(pg) == ['深色'] and max(looks(pg)) < 45, (mode(pg), on(pg), looks(pg)))
    check('换的那一下没有过渡：主色按钮、搜索框已经是新的颜色', pg.evaluate("document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === 'running').length") == 0 and light(pg.evaluate(BACK, '[data-testid=mkt-search]')) < 45)
    check('没有刷新，也没有为换色发请求', [u for u in asked[n:] if '/api/' not in u] == [] and kept(pg) == 'dark', (asked[n:], kept(pg)))

    other = ctx.new_page(); other.goto(M + '/work-items'); other.get_by_test_id('theme-switch').wait_for()
    check('换一页打开还是深色', mode(other) == 'dark' and on(other) == ['深色'])
    pick(other, '浅色')
    check('同时开着的另一个标签页一起换', until(pg, lambda: mode(pg) == 'light') and on(pg) == ['浅色'] and min(looks(pg)) > 235, (mode(pg), looks(pg)))
    pick(other, '深色'); until(pg, lambda: mode(pg) == 'dark'); other.close()

    # 把页面脚本压着不放：这时屏幕上只有浏览器自己画的底
    held, go = [], []; pg.route('**/assets/*.js', lambda r: r.continue_() if go else held.append(r)); pg.goto(M + '/market', wait_until='commit'); until(pg, lambda: held); pg.wait_for_timeout(200)
    seen = dot(pg, 700, 400); check('刷新：页面脚本还没下载完就已经是深的，不闪白', max(seen) < 45 and mode(pg) == 'dark', (seen, mode(pg)))
    go.append(1)
    for r in held: r.continue_()
    pg.get_by_test_id('theme-switch').wait_for()

    pick(pg, '跟随系统'); a = mode(pg); pg.emulate_media(color_scheme='light'); second = until(pg, lambda: mode(pg) == 'light') and min(looks(pg)) > 235; pg.emulate_media(color_scheme='dark')
    check('跟随系统：电脑是深就深、换成浅当场跟着换、再换回来也跟', a == 'dark' and second and until(pg, lambda: mode(pg) == 'dark') and on(pg) == ['跟随系统'], (a, second, mode(pg)))
    pg.reload(); pg.get_by_test_id('theme-switch').wait_for(); check('刷新后仍是跟随系统', on(pg) == ['跟随系统'] and mode(pg) == 'dark'); pick(pg, '深色')

    # 下拉、气泡卡浮在卡片上面，比卡片亮一档
    pg.get_by_test_id('wm-me').click(); pop = pg.locator('.ant-popover:visible .ant-popover-inner'); pop.wait_for()
    card, up = light(pg.evaluate(BACK, '.wm-side')), light(pop.evaluate("(e) => getComputedStyle(e).backgroundColor"))
    check('气泡卡比底下亮一档，仍是深的', card < up < 60, (card, up)); pg.keyboard.press('Escape')

    # 组件库照深色那套取值画：主色没被它的深色算法调暗，勾是深的（底是亮绿）。样式量在按钮、勾选框自己身上
    token = lambda pg, name: pg.evaluate("""(n) => { const e = document.createElement('i'); e.style.color = `var(--wm-color-${n})`; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c }""", name)
    tick = pg.locator('.ant-checkbox-input').first; tick.check(); pg.mouse.move(5, 5); pg.wait_for_timeout(400)
    drawn = tick.evaluate("(e) => { const i = e.nextElementSibling; return [getComputedStyle(i).backgroundColor, getComputedStyle(i, '::after').borderRightColor] }"); want = [token(pg, 'primary'), token(pg, 'on-primary')]
    check('勾上的勾选框：底是主色，勾是写在主色上的那种深色', drawn == want and light(want[1]) < 45, (drawn, want))
    white = pg.evaluate("() => ['wm-img', 'wm-rp-img'].map((n) => { const e = new Image(); e.className = n; document.body.append(e); const c = getComputedStyle(e).backgroundColor; e.remove(); return c })")
    check('图片底下垫白', white == ['rgb(255, 255, 255)'] * 2, white)

    # 图表
    pg.goto(f"{M}/use/{BENCH['id']}"); art = pg.locator('.wm-bb-canvas canvas'); art.wait_for(); pg.wait_for_timeout(1300)
    # 画了多少点、画得最多的是什么颜色（柱子）
    INK = """(c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, by = {}; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) { n++; const k = [d[i], d[i + 1], d[i + 2]].join(); by[k] = (by[k] || 0) + 1 }
      return [n, Object.entries(by).sort((a, b) => b[1] - a[1])[0][0]] }"""
    night = art.evaluate(INK); turn(pg, 'light'); day = art.evaluate(INK)
    check('图表跟着换：柱子换成浅色那套的主色，换的那一下就画全了，不是空图', night[0] > 3000 and abs(day[0] - night[0]) < night[0] * 0.2 and night[1] == '79,195,176' and day[1] == '0,116,102', (night, day))
    turn(pg, 'dark')
    paper = pg.evaluate("""() => { const got = []; const seen = () => { const c = document.querySelector('.wm-bb-canvas canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 200) n++; return n };
      const bars = """ + INK + """;
      dispatchEvent(new Event('beforeprint')); got.push(document.documentElement.dataset.theme || 'light', getComputedStyle(document.body).backgroundColor, seen(), bars(document.querySelector('.wm-bb-canvas canvas'))[1]);
      dispatchEvent(new Event('afterprint')); got.push(document.documentElement.dataset.theme || 'light'); return got }""")
    check('打印一律浅色：印之前已经换好、图表画全、柱子也是浅色那套，印完换回深色', paper[0] == 'light' and light(paper[1]) > 235 and paper[2] > 3000 and paper[3:] == ['0,116,102', 'dark'], paper)
    pg.emulate_media(media='print'); ink = pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--wm-color-text')").strip(); pg.emulate_media(media='screen')
    check('不经脚本的打印也是浅色的字', ink.upper() == '#192E44', ink)

    # 表很长时页码中间收成「•••」，点一下跳五页
    dots = pg.locator('.ant-pagination-item-ellipsis'); dots.first.wait_for(); faint = pale(pg, '.ant-pagination'); turn(pg, 'dark')
    check('页码里的「•••」：浅色、深色都看得清', dots.count() == 1 and faint == [], (dots.count(), faint))

    # 嵌进来的外站页面：字和透明底是按白底做的
    pg.route(f"**/go/{APP['id']}/**", lambda r: r.fulfill(status=200, content_type='text/html', body='<!doctype html><p id=x>外站</p>'))
    pg.goto(f"{M}/use/{APP['id']}"); frame = pg.locator('.wm-use-frame'); frame.wait_for(); pg.wait_for_timeout(500); r = frame.bounding_box()
    seen = dot(pg, r['x'] + r['width'] / 2, r['y'] + r['height'] / 2); check('没有深色的外站页面底下照旧是白的', min(seen) > 250 and mode(pg) == 'dark', seen)
    ctx.close()

    ctx = person(); ctx.add_init_script("Storage.prototype.setItem = () => { throw new Error('quota') }; Storage.prototype.getItem = () => { throw new Error('denied') };")
    pg = ctx.new_page(); pg.goto(M + '/market'); pg.get_by_test_id('theme-switch').wait_for(); pick(pg, '深色')
    check('浏览器不让存也不让读：默认浅色，点了这一页照换', mode(pg) == 'dark' and max(looks(pg)) < 45, (mode(pg), looks(pg)))
    ctx.close()
    check('页面没有报错', errors == [], errors[:3]); b.close()
print(f'theme-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
