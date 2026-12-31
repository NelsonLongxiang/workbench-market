# -*- coding: utf-8 -*-
"""标签页开着几天不刷新：市场上了新版，它自己换过去。浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/page-renew-browser.py
  · 在后台十分钟没碰过的：换一次，还是原来的地址；写了一半的话还在框里，清单和对话已经摆好；这会儿到的回话不算他看过，等他回来才算；
  · 离开久了刚回来的：马上换，已经动手了的不换；摆在眼前的，半小时没动过才换，动一下鼠标就重新算；
  · 同一版只换一次；没有新版、读不到、网不通的，都不动；
  · 重新载入就没了的东西还在，就不换，连问都不去问：选了一半的答案、写在框里的字、贴着的图、开着的小窗；
    往上翻到的地方、筛着的、开着的面板也先留着，离开六个多小时了才换；别的页不换。RENEW_SHOT_DIR 写了就存图。"""
import base64, json, os, re, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright

cfg = json.load(open(sys.argv[1]))
M, SHOTS = cfg['base'], os.environ.get('RENEW_SHOT_DIR', '')
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])
def ctl(**k): return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))
def until(pg, test, ms=8000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())

NEAR, HALF, LATE = f"{cfg['talk'][:-2]}42", '滤芯那一行先别动，等我', '滤芯的那一行也对好了，差两只。'   # 甲的会话 42「备件领用登记」
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')
ASKED = [{'id': '0', 'question': '旧货架拆掉还是留着？', 'options': [{'label': '拆掉'}, {'label': '留着'}]}, {'id': '1', 'question': '新标签用哪种？', 'options': [{'label': '白底黑字'}, {'label': '黄底黑字'}]}]
# 无头浏览器里标签页一直算看得见：照真的那样改两个属性、发一次事件。整页重新载入以后还在后台。浏览器自己说看不见的（页面正在走）照它说的
HIDE = '''(() => {
  let off; try { off = sessionStorage.getItem('走查：在后台') === '1'; } catch { return; }
  const real = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden').get, hidden = () => off || real.call(document);
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: hidden });
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (hidden() ? 'hidden' : 'visible') });
  window.behind = (now) => { off = now; sessionStorage.setItem('走查：在后台', now ? '1' : ''); document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); };
})()'''

def walk(p):
    b = p.chromium.launch(); outside = []; every = []
    def page(who='owner', w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai'); ctx.clock.install(); ctx.add_init_script(HIDE)
        ctx.add_cookies([{'name': 'session_id', 'value': cfg[who], 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.errors, pg.loads, pg.looks, pg.asks, pg.flying, pg.shell = [], [], [], [], {}, None; every.append(pg); pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        def out(r):
            if r.resource_type == 'document': pg.loads.append(r.url); pg.flying.clear()
            elif '/api/node-sessions' in r.url:
                pg.flying[r] = time.time()
                if not r.url.endswith('/held'): pg.asks.append(r.url)   # 还有哪几句没送，在后台也要问
        pg.on('request', out)
        for over in ('requestfinished', 'requestfailed'): pg.on(over, lambda r: pg.flying.pop(r, None))
        def shell(r):
            """页面自己现读一次外壳，看市场发的是哪一版。整页重新载入的照真的给：还是这一版，正好看同一版会不会来回换"""
            if r.request.resource_type == 'document': return r.fallback()
            pg.looks.append(r.request.url); return pg.shell(r) if pg.shell else r.fallback()
        pg.route(M + '/', shell); return pg
    T = lambda pg, name: pg.get_by_test_id(name)
    box = lambda pg: pg.locator('[data-composer-input]').first
    typed = lambda pg: box(pg).inner_text().strip()
    talk = lambda pg: pg.locator('[data-chat-flow-kind=assistant-step]')
    laid = lambda pg: T(pg, 'session-row').count() > 0 and talk(pg).count() > 0
    counts = lambda pg: (len(pg.looks), len(pg.loads))
    # 还有没有在路上的。整页重新载入时掐掉的，浏览器不再报它们完没完：发出去过了三秒的不再等
    flying = lambda pg: any(time.time() - at < 3 for at in pg.flying.values())
    def more(pg, was): now = counts(pg); return [now[0] - was[0], now[1] - was[1]]
    def html(name): return f'<!doctype html><title>合成</title><script type="module" crossorigin src="/assets/index-{name}.js"></script>'
    def issue(pg, name): pg.shell = lambda r: r.fulfill(status=200, content_type='text/html; charset=utf-8', body=html(name))
    def behind(pg, on): pg.evaluate('(on) => window.behind(on)', on)
    def later(pg, *minutes):
        """页面的钟往前走，一段一段走：到点该做的都做了。中途换了一版的，等它重新摆好"""
        for m in minutes:
            until(pg, lambda: not flying(pg)); pg.wait_for_timeout(60); n = len(pg.loads); pg.clock.fast_forward(round(m * 60_000) + 20); pg.wait_for_timeout(250)
            if len(pg.loads) > n: pg.wait_for_load_state(); pg.wait_for_timeout(250)
    def opened(pg, id=NEAR): pg.goto(M + '/sessions?s=' + urllib.parse.quote(id)); until(pg, lambda: laid(pg)); until(pg, lambda: box(pg).count() == 1)
    def write(pg, text): box(pg).click(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.press('Backspace'); pg.wait_for_timeout(100); box(pg).fill(text); until(pg, lambda: typed(pg) == text)
    # 记着看到哪儿了：这个会话的，最晚到几点
    seen = lambda pg: max([at for key, at in (json.loads(pg.evaluate("localStorage['wm.sessions'] ?? '{}'")).get('seen') or {}).items() if NEAR in key] or [0])
    def shot(pg, name):
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'))

    ctl(asks=True, chats=True, native=True, heard=True, row=['甲', 42, {'can': ['read', 'say', 'image', 'rename', 'stop', 'recall']}])
    for i in range(30): ctl(say=[42, 'it' if i % 2 else 'they', f'第 {i + 1} 行对过了，和登记本上的一样。', *([] if i % 2 else ['user'])]); time.sleep(.005)

    # —— 在后台 ——
    pg = page(); opened(pg); write(pg, HALF); at = pg.url; behind(pg, True); issue(pg, 'aaaa1111'); was = counts(pg); before = seen(pg)
    later(pg, 5); early = more(pg, was); pg.wait_for_timeout(20); ctl(say=[42, 'it', LATE]); later(pg, 5)
    check('在后台十分钟没碰过，市场上了新版：问一次就换，只换一次，还是原来的地址；五分钟的时候还不问', early == [0, 0] and more(pg, was) == [1, 1] and pg.url == at, [early, more(pg, was), pg.url])
    ready = until(pg, lambda: laid(pg) and talk(pg).last.inner_text().strip().startswith(LATE)) and pg.evaluate('document.hidden'); still = typed(pg); shot(pg, 'behind')
    check('换好了，人还没回来：清单、对话都摆好了；写了一半的话还在框里', ready and until(pg, lambda: typed(pg) == HALF), [ready, still, typed(pg), T(pg, 'session-row').count(), talk(pg).count()])
    until(pg, lambda: not flying(pg)); n = len(pg.asks); later(pg, 1, 1)
    check('摆好以后还在后台：不再去问各台', len(pg.asks) == n, pg.asks[n:][:4])
    kept = seen(pg); behind(pg, False); back = until(pg, lambda: seen(pg) > kept)
    check('他不在的时候到的回话，不算他看过；他回来了才算', kept == before and back, [before, kept, seen(pg)])
    behind(pg, True); was = counts(pg); later(pg, 5, 5, 5); same = more(pg, was); issue(pg, 'bbbb2222'); later(pg, 5)
    check('同一版只换一次，不来回换；又上了一版，再换一次', same == [2, 0] and more(pg, was) == [3, 1], [same, more(pg, was)])
    until(pg, lambda: laid(pg)); behind(pg, False); behind(pg, True); was = counts(pg); got = []
    for answer in (lambda r: r.abort(), lambda r: r.fulfill(status=502, content_type='text/html', body=html('cccc3333')), lambda r: r.fulfill(status=302, headers={'location': '/login?next=%2F'}), lambda r: r.fulfill(status=200, content_type='application/json', body='{}'), lambda r: r.fulfill(status=200, content_type='text/html', body='<title>请先登录</title>'), None):
        pg.shell = answer; later(pg, 10, 0); got.append(more(pg, was))
    check('读不到的（网不通、正在换版、要登录）、没有新版的：都不动', [x[1] for x in got] == [0] * 6 and got[-1][0] >= 6, got)

    # —— 刚回来、摆在眼前 ——
    behind(pg, False); box(pg).click(); behind(pg, True); pg.shell = None; later(pg, 5, 5, 5); was = counts(pg); issue(pg, 'dddd4444'); behind(pg, False)
    check('离开了一刻钟、刚回到这一页：马上换', until(pg, lambda: more(pg, was) == [1, 1], 3000), more(pg, was))
    until(pg, lambda: laid(pg)); box(pg).click(); behind(pg, True); pg.shell = None; later(pg, 5, 5, 5); was = counts(pg); late = []; pg.shell = late.append; behind(pg, False); until(pg, lambda: len(late) == 1); box(pg).click(); late[0].fulfill(status=200, content_type='text/html', body=html('eeee5555')); pg.wait_for_timeout(600)
    check('回来以后已经动手了：不换', len(late) == 1 and more(pg, was) == [1, 0], [len(late), more(pg, was)])
    issue(pg, 'eeee5555'); was = counts(pg); behind(pg, True); later(pg, 4); behind(pg, False); pg.wait_for_timeout(300)
    check('只离开了几分钟：问都不问', more(pg, was) == [0, 0], more(pg, was))
    box(pg).click(); later(pg, 5, 5, 5, 5, 5); pg.mouse.move(700, 300); pg.mouse.move(705, 300); later(pg, 5, 5); calm = more(pg, was); later(pg, 5, 5, 5, 5)
    check('摆在眼前的：半小时没动过才换；动一下鼠标就重新算', calm == [0, 0] and more(pg, was) == [1, 1], [calm, more(pg, was)])

    # —— 重新载入就没了的还在：不换，也不去问 ——
    until(pg, lambda: laid(pg)); issue(pg, 'ffff6666')
    def low(): pg.evaluate("() => { const s = document.querySelector('[data-conversation-scroll]'); s.scrollTop = s.scrollHeight }"); pg.wait_for_timeout(200)
    def stays(pg, begin, end, up=False):
        """有这一样在，离开多久、回来，都不换；返回：问了几回、换了几回。别的几样先回到底：窗口窄了、上面多了一张卡，字会重新折行，不然都算在「往上翻着」头上"""
        begin(); pg.wait_for_timeout(200); up or low(); behind(pg, True); was = counts(pg); later(pg, 5, 5, 5); behind(pg, False); pg.wait_for_timeout(300); got = more(pg, was); end(); pg.wait_for_timeout(200); low(); return got
    def wheel(dy): pg.locator('[data-conversation-scroll]').hover(); pg.mouse.wheel(0, dy); pg.wait_for_timeout(200)
    def ask(*all): ctl(row=['甲', 42, {'status': 'idle', 'waiting': list(all)}]); until(pg, lambda: not flying(pg)); pg.clock.fast_forward(31_000)
    def half(): ask({'key': 'k-1', 'what': ASKED[0]['question'], 'since': round(time.time() * 1000), 'questions': ASKED}); T(pg, 'choose-option').first.wait_for(); T(pg, 'choose-option').first.click()
    def gone(): ask(); until(pg, lambda: T(pg, 'choose-option').count() == 0)
    def source(on):
        T(pg, 'sessions-sources').click(); pg.locator('.ant-select-dropdown:visible:not([class*=ant-slide-]) .ant-select-item-option').first.click(); pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    def name(on): T(pg, 'session-rename' if on else 'session-rename-cancel').click()
    def aims(on):
        if on: T(pg, 'session-endless').click(); T(pg, 'goal-words').fill('把滤芯这一批对完')
        else: T(pg, 'goal-close').click(); until(pg, lambda: T(pg, 'goal-editor').count() == 0)
    def image(on):
        if on: T(pg, 'session-image-input').set_input_files({'name': '合成.png', 'mimeType': 'image/png', 'buffer': PNG}); T(pg, 'session-image-tray').wait_for()
        else: T(pg, 'session-image-remove').click(); until(pg, lambda: T(pg, 'session-image-tray').count() == 0)
    def small(on):
        if on: T(pg, 'session-reset').click(); pg.get_by_role('dialog').wait_for()
        else: pg.locator('.ant-modal-close:visible').click(); until(pg, lambda: pg.get_by_role('dialog').count() == 0)
    held, side = {}, lambda: T(pg, 'sessions-machines-toggle').click()
    for what, begin, end in (('往上翻着', lambda: wheel(-900), lambda: wheel(9000)), ('选了一半的答案', half, gone), ('筛着来源', lambda: source(True), lambda: source(False)), ('正在改名', lambda: name(True), lambda: name(False)), ('写着目标', lambda: aims(True), lambda: aims(False)),
                             ('贴着图', lambda: image(True), lambda: image(False)), ('开着小窗', lambda: small(True), lambda: small(False)), ('开着机器那一栏', side, side)): held[what] = stays(pg, begin, end, what == '往上翻着')
    check('往上翻着、选了一半的答案、筛着、正在改名、写着目标、贴着图、开着小窗、开着面板：都不换，也不去问', all(x == [0, 0] for x in held.values()), held)
    was = counts(pg); behind(pg, True); later(pg, 5, 5); free = more(pg, was); until(pg, lambda: laid(pg)); behind(pg, False)
    check('这几样都收起来了：照旧换', free == [1, 1], free)
    issue(pg, 'gggg7777'); wheel(-900); behind(pg, True); was = counts(pg); later(pg, 350); long = more(pg, was); later(pg, 15); until(pg, lambda: laid(pg))
    check('只是往上翻着的：离开六个多小时了，换', long == [0, 0] and more(pg, was) == [1, 1], [long, more(pg, was)])
    behind(pg, False); issue(pg, 'hhhh8888'); pg.goto(M + '/market'); pg.get_by_role('main').first.wait_for(); pg.wait_for_timeout(500); behind(pg, True); was = counts(pg); later(pg, 5, 5, 5); behind(pg, False); pg.wait_for_timeout(300)
    check('别的页：不换，也不去问', more(pg, was) == [0, 0], more(pg, was))

    # —— 全景，普通员工也一样 ——
    for who in ('owner', 'person'):
        pg = page(who); pg.goto(M + '/'); main = pg.locator('.wm-main'); until(pg, lambda: len(main.inner_text()) > 40); behind(pg, True); issue(pg, 'iiii9999'); was = counts(pg); later(pg, 5, 5); swapped = more(pg, was)
        check(f'全景（{"市场属主" if who == "owner" else "普通员工"}）：在后台换好，回来就是摆好的', swapped == [1, 1] and until(pg, lambda: len(main.inner_text()) > 40 and pg.locator('.ant-skeleton:visible').count() == 0) and pg.evaluate('document.hidden'), [swapped, main.inner_text()[:200]])
    check('页面没有报错；外面的地址一个都没去取', all(x.errors == [] for x in every) and outside == [], [[x.errors[:2] for x in every], outside[:3]])
    b.close()

with sync_playwright() as p:
    try: walk(p)
    except Exception: fail += 1; traceback.print_exc()
print(f'\npage-renew-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
