# -*- coding: utf-8 -*-
"""它在忙的时候说的话排着；它空下来了，市场自己送进去，不用他动手。浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-deliver-browser.py
  · 市场开着哪一页都在送（首页、别的页），先说的先进去，一句只进去一次；两个标签页开着也只送一次；
  · 开着那个会话的：写「正在送进去」，不写「排着」；进去了就在对话里；又忙起来的，照旧排着等下一次；
  · 窗口不收字的：写卡在哪、要他做什么，撤得回来；
  · 他停过那一轮的、换了一个浏览器的不自动送：写明为什么，给「还要」和「不要了」；
  · 不是市场属主的，页面不来问也不送。两档桌面视口：按钮够大、看得清、不横着滚。DELIVER_SHOT_DIR 写了就存图。"""
import json, os, re, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M, SHOTS = cfg['base'], os.environ.get('DELIVER_SHOT_DIR', '')
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1300])
def ctl(**k): return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))
def until(pg, test, ms=8000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())

ID, NAME, WHERE = 'claude-code:c4', '装配图校对', '合成办公室电脑'
CAN = ['read', 'files', 'say', 'steer', 'queue', 'stop', 'recall']
now, iso = lambda: round(time.time() * 1000), lambda ms: time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(ms / 1000))

def walk(p):
    b = p.chromium.launch(); outside = []; every = []
    def browser(who='owner', w=1366, h=768):
        """一个浏览器：第一次说话时市场给它一个编号，里面的几个标签页共用"""
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai'); ctx.clock.install()   # 钟是一个浏览器一只，几个标签页共用
        ctx.add_cookies([{'name': 'session_id', 'value': cfg[who], 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        ctx.flying = set(); ctx.on('request', lambda r: '/api/node-sessions' in r.url and ctx.flying.add(r))
        for over in ('requestfinished', 'requestfailed'): ctx.on(over, lambda r: ctx.flying.discard(r))
        return ctx
    def tab(ctx):
        pg = ctx.new_page(); pg.flying = ctx.flying; pg.errors = []; pg.asked = []; every.append(pg); pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        pg.on('request', lambda r: pg.asked.append(r.url) if r.url.endswith('/api/node-sessions/held') else None); return pg
    T = lambda pg, name: pg.get_by_test_id(name)
    texts = lambda pg, name: [' '.join(t.split()) for t in T(pg, name).all_inner_texts()]
    items = lambda pg: T(pg, 'seat-conversation-queued-item')
    lined = lambda pg: [t.strip() for t in items(pg).locator('.wm-chat-queue-text').all_inner_texts()]
    # 每一句：写着什么、有哪几个按钮
    says = lambda pg: [[' '.join(t.split()) for t in li.locator('.wm-chat-queue-status').all_inner_texts()] + li.get_by_role('button').all_inner_texts() for li in items(pg).all()]
    many = lambda pg: (lambda a: int(re.search(r'\d+', a[0])[0]) if a else len(lined(pg)))(texts(pg, 'seat-conversation-queue-toggle'))
    typed = lambda pg: pg.locator('[data-composer-input]').first.inner_text().strip()
    notice = lambda pg: texts(pg, 'seat-conversation-recall-status')
    talk = lambda pg: [' '.join(t.split()) for t in pg.locator('[data-chat-flow-kind=user]').all_inner_texts()]
    # 对话里的几句，按先后；每一句前后还写着哪来的、几点
    inside = lambda pg, *lines: [text for t in talk(pg) for text in lines if text in t]
    dock = lambda pg: ' '.join(pg.locator('[data-composer-seat]').first.inner_text().split())
    told = lambda: [(g['path'].rsplit('/', 1)[1], g['body']) for g in ctl()['got'] if g['body']['id'] == ID and g['path'].endswith(('/prompt', '/recall'))]
    went = lambda n=0: [x['text'] for what, x in told()[n:] if what == 'prompt' and x['mode'] == 'steer']   # 当场打进去的，按先后
    def shot(pg, name):
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'))
    def opened(pg): pg.goto(M + '/sessions?s=' + urllib.parse.quote(ID)); pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]').first.wait_for()
    def report(pg, state='working', **more):
        """那台又报了一回：清单上这一行、窗口读到的它在做什么，一起变。页面的钟拨过半分钟"""
        until(pg, lambda: not pg.flying); pg.wait_for_timeout(60)   # 读到一半就拨钟，那一回不会提前，要等满几秒
        at = pg.evaluate('Date.now()') + 31_000
        ctl(ahead=at - now(), live=[ID, {'state': state}], row=['甲', ID, {'machine': {'id': 'm-office', 'name': WHERE, 'seenAt': iso(at)}, 'mtimeMs': at - 2_000, 'state': state, 'why': None, 'mute': None, 'cannot': None, 'can': CAN, 'queued': None, **more}])
        pg.clock.fast_forward(31_000); pg.wait_for_timeout(300)
    def say(pg, *lines):
        """它在忙：选「排在后面」，一句一句说过去"""
        report(pg); until(pg, lambda: T(pg, 'session-how').count() == 1); T(pg, 'session-how').get_by_text('排在后面', exact=True).click(); had = many(pg)
        for n, text in enumerate(lines):
            pg.locator('[data-composer-input]').first.click(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.press('Backspace'); pg.wait_for_timeout(100)
            pg.locator('[data-composer-input]').first.fill(text); until(pg, lambda: typed(pg) == text); pg.locator('[data-composer-card] [aria-label*=发送]:visible').click(); until(pg, lambda: many(pg) == had + n + 1)
    def halt(pg): T(pg, 'session-stop').click(); T(pg, 'dsh-conversation-stop-submit').click(); until(pg, lambda: T(pg, 'session-stop').count() == 0)

    # 它的空输入框里总摆着一句灰字建议：那台自己分不出，排着的一直等着，只有当场打的才进得去
    ctl(chats=True, native=True, allow=True, heard=True, hint=True, away={'state': 'working', 'can': CAN, 'mtimeMs': now()}, live=[ID, {'state': 'working'}])
    his = browser(); pg = tab(his); opened(pg)

    # —— 他说完就走开了，市场开着别的页 ——
    ONE, TWO = '孔距都照总图来，部件图上那两处错的先圈出来，不要改。', '改完把差在哪几处列给我。'
    say(pg, ONE, TWO); busy = texts(pg, 'seat-conversation-queue-toggle'); n = len(told())
    check('它在忙：说的两句照旧排着', busy == ['排着 2 句 展开'], busy)
    pg.goto(M + '/'); pg.get_by_role('main').first.wait_for(); report(pg); pg.wait_for_timeout(600); quiet = told()[n:]
    report(pg, 'idle'); first = until(pg, lambda: went(n) == [ONE]); mid = [(what, x.get('mode'), x.get('text')) for what, x in told()[n:]]
    check('他在首页，它空下来了：先说的那一句自己进去，先撤回再当场打，原文一字不差；它在忙的时候一个请求都没有', first and quiet == [] and mid == [('recall', None, None), ('prompt', 'steer', ONE)], [quiet, mid])
    report(pg); report(pg, 'idle'); both = until(pg, lambda: went(n) == [ONE, TWO]); report(pg); report(pg, 'idle'); pg.wait_for_timeout(600)
    check('它做完这一句，后说的接着进去；都只进去一次', both and went(n) == [ONE, TWO], [(what, x.get('mode'), x.get('text')) for what, x in told()[n:]])
    opened(pg); until(pg, lambda: len(talk(pg)) >= 2); check('回到会话页：两句都在对话里，上面不再列着', inside(pg, ONE, TWO) == [ONE, TWO] and lined(pg) == [], [talk(pg), lined(pg)])

    # —— 开着那个会话看 ——
    THREE = '螺栓的规格也对一遍。'; say(pg, THREE); n = len(told()); ctl(recalls=['lost', 'lost']); report(pg, 'idle', queued=1)
    at_it = until(pg, lambda: says(pg) == [['正在送进去', '撤回']]); mark = texts(pg, 'session-row')
    check('开着那个会话：写正在送进去，不写排着，也不写它在忙；清单上写还有几句没进去', at_it and '排着' not in dock(pg) and '它在忙' not in dock(pg) and any('还有 1 句没进去' in t for t in mark) and went(n) == [], [says(pg), dock(pg), [t for t in mark if NAME in t]]); shot(pg, 'going')
    report(pg, 'idle', queued=1); done = until(pg, lambda: went(n) == [THREE] and lined(pg) == [] and inside(pg, THREE) == [THREE]); asks = [x['request_id'] for what, x in told()[n:] if what == 'recall']
    check('撤回没收到答复的，过一会儿用同一个编号再问，问到了才打；进去了窗口马上就有', done and len(asks) >= 3 and len(set(asks)) == 1, [asks, says(pg), talk(pg)])

    # —— 两个标签页都开着 ——
    FOUR = '标题栏的日期照今天的写。'; say(pg, FOUR); two = tab(his); two.goto(M + '/'); two.get_by_role('main').first.wait_for(); n = len(told())
    report(pg, 'idle'); in_ = until(pg, lambda: went(n) == [FOUR]); pg.clock.fast_forward(31_000); pg.wait_for_timeout(800)
    check('两个标签页都开着：两边都来问，那一句只进去一次', in_ and went(n) == [FOUR] and len(two.asked) >= 1, [went(n), len(two.asked)]); two.close()

    # —— 又忙起来了 ——
    FIVE = '改过的那几张另存一份。'; say(pg, FIVE); n = len(told()); ctl(live=[ID, {'state': 'working'}]); pg.clock.fast_forward(11_000); pg.wait_for_timeout(500)
    check('它还在忙：照旧写排着，不去撤', says(pg) == [['排着', '撤回']] and told()[n:] == [], [says(pg), told()[n:]])

    # —— 窗口不收字 ——
    ctl(windows=['draft']); report(pg, 'idle'); stuck = until(pg, lambda: says(pg) == [['它的输入框里有没发出去的字，去那边发掉或者删掉，这一句自己会进去。', '撤回']]); shape = [(what, x.get('mode')) for what, x in told()[n:]]
    check('窗口里有他打了一半的命令：放回去排着，写明卡在哪、要他做什么；没有插在他的字后面', stuck and shape == [('recall', None), ('prompt', 'steer'), ('prompt', 'queue')] and lined(pg) == [FIVE], [says(pg), shape]); shot(pg, 'draft')
    T(pg, 'seat-conversation-recall').click(); back = until(pg, lambda: typed(pg) == FIVE and lined(pg) == [])
    check('撤得回来：原文回到输入框', back and notice(pg) == ['撤回了，原文已放回输入框。'], [typed(pg), lined(pg), notice(pg)])

    # —— 他停过那一轮 ——
    SIX, SEVEN = '有拿不准的先停下来问我。', '图号按新的编。'
    say(pg, SIX, SEVEN); halt(pg); n = len(told()); KEPT = ['你停过那一轮，没自动送', '还要', '不要了']
    held = until(pg, lambda: says(pg) == [KEPT, KEPT]); report(pg, 'idle'); report(pg, 'idle'); pg.wait_for_timeout(500)
    check('他停过那一轮：排着的两句都不自动送，写明为什么，摊开给两个按钮；不再请他「再说一句」', held and says(pg) == [KEPT, KEPT] and told()[n:] == [] and T(pg, 'seat-conversation-parked').count() == 0, [says(pg), told()[n:], texts(pg, 'seat-conversation-parked')]); shot(pg, 'stopped')
    T(pg, 'seat-conversation-queued-drop').first.click(); gone = until(pg, lambda: lined(pg) == [SEVEN]); aside = notice(pg), typed(pg)
    check('点「不要了」：那一句没有了，字不进输入框，点错了拿得回来', gone and aside == (['不送了。 放回输入框'], ''), [lined(pg), aside])
    T(pg, 'seat-conversation-queued-again').click(); again = until(pg, lambda: went(n) == [SEVEN] and lined(pg) == [] and inside(pg, SEVEN) == [SEVEN])
    check('点「还要」：当场就进去，只进去一次', again and went(n) == [SEVEN], [went(n), lined(pg), notice(pg)])

    # —— 换一个浏览器 ——
    EIGHT = '倒角都按一毫米标。'; say(pg, EIGHT); his.close(); n = len(told())
    away = browser(); far = tab(away); opened(far); report(far, 'idle'); far.clock.fast_forward(31_000); far.wait_for_timeout(600); ELSE = ['不是从这个浏览器说的，没自动送', '还要', '不要了']
    check('换一个浏览器开着：不替他送，写明为什么', until(far, lambda: says(far) == [ELSE]) and told()[n:] == [], [says(far), told()[n:]])
    T(far, 'seat-conversation-queued-again').click(); code = until(far, lambda: 'HKMQ' in ' '.join(texts(far, 'seat-conversation-confirm'))); wait = says(far); ctl(allow=True); far.clock.fast_forward(4_000); inside = until(far, lambda: went(n) == [EIGHT] and lined(far) == [])
    check('他点了「还要」：头一次从这个浏览器来的，写着短码请他去那台点「允许」，点了就进去', code and wait == [['不是从这个浏览器说的，没自动送', '正在送…', '不要了']] and inside, [texts(far, 'seat-conversation-confirm'), wait, went(n), says(far)])
    away.close()

    # —— 不是市场属主 ——
    guest = tab(browser('person')); guest.goto(M + '/'); guest.get_by_role('main').first.wait_for(); guest.clock.fast_forward(31_000); guest.wait_for_timeout(500)
    check('不是市场属主的：页面不来问，也不送', guest.asked == [], guest.asked); guest.context.close()

    # —— 两档桌面视口：三句各是一种 ——
    for w, h in [(1366, 768), (1093, 614)]:
        ctx = browser(w=w, h=h); vp = tab(ctx); ctl(allow=True, live=[ID, {'state': 'working'}]); opened(vp); vp.add_style_tag(content='::-webkit-scrollbar { width: 15px; height: 15px }')   # Windows 上滚动条要占地方
        say(vp, '头一句：螺纹孔都标深度。'); halt(vp); say(vp, '第二句：剖面线的方向统一一下。', '第三句：改完的图发我看一眼。'); ctl(windows=['draft']); report(vp, 'idle')
        want = [KEPT, ['正在送进去', '撤回'], ['它的输入框里有没发出去的字，去那边发掉或者删掉，这一句自己会进去。', '撤回']]
        shown = until(vp, lambda: sorted(says(vp)) == sorted(want)); vp.wait_for_timeout(300); shot(vp, f'three-{w}')
        small, pale = vp.evaluate(SMALL, '[data-queue-dock]'), pale_in_both(vp, '[data-testid=session-window]')[:6]
        wide = vp.evaluate("() => [...document.querySelectorAll('.wm-main, .wm-ss-chat, [data-queue-dock]')].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.className)")
        check(f'{w}×{h}：停过的、窗口不收字的、排在后面的各写各的；按钮够大，不横着滚，浅色深色都看得清', shown and small == [] and pale == [] and wide == [], [says(vp), small, pale, wide])
        ctx.close(); ctl(clearHeld=ID)
    check('页面没有报错，也没往外走', [pg.errors for pg in every] == [[]] * len(every) and outside == [], [[pg.errors[:3] for pg in every], outside[:3]])
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('没走完：', False, traceback.format_exc()[-1500:])
print(f'\nsession-deliver-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
