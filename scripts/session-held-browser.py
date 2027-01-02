# -*- coding: utf-8 -*-
"""他从会话页说的话还排着、没送进去，那个窗口就关了（或者那台电脑停了「替你打字」）。浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-held-browser.py
  · 清单上进「等你」，首页也有一张，写明为什么没送进去；点过去就看得到那几句；
  · 窗口里没有输入框，那几句直接摊开，每句能撤回，下面写着几时才送得进去、不会跟到「接着用」里；标题上写几点关的；
  · 撤回的、收起的，原文留着：又能说话的时候就在输入框里；都收走了，这一行回到「没开着」；
  · 窗口开着、也空下来了，话还是进不去的（0.8.49 起那台说得出卡在哪）：排在最前的那句写着卡在哪、去那边做什么，满三分钟才叫他；卡着的时候不去撤、不重送；
  · 两档桌面视口：按钮都在窗口里、点得中、看得清，排着好几句也不把对话挤没。HELD_SHOT_DIR 写了就存图。"""
import json, os, re, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M, SHOTS = cfg['base'], os.environ.get('HELD_SHOT_DIR', '')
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
ONE, TWO = '孔距都照总图来，部件图上那两处错的先圈出来，不要改。', '改完把差在哪几处列给我。'
MORE = ['螺栓的规格也对一遍。', '标题栏的日期照今天的写。', '改过的那几张另存一份。', '有拿不准的先停下来问我。']
OPEN, SHUT = ['read', 'files', 'say', 'steer', 'queue', 'stop', 'recall'], {'steer': 'exited', 'stop': 'exited'}
KEPT = '原文留着：这里又能说话的时候，它就在输入框里。'
now, iso = lambda: round(time.time() * 1000), lambda ms: time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(ms / 1000))
offer = lambda: {'machines': [{'machine': {'id': 'm-office', 'name': WHERE, 'seenAt': iso(now())}, 'home': 'a1a1a1a1a1a1', 'opens': ['claude-code'], 'folders': ['/Users/synthetic/work'], 'closed': [{'id': ID, 'name': NAME, 'folder': '/Users/synthetic/work', 'at': now()}]}]}

def walk(p):
    b = p.chromium.launch(); outside = []; every = []
    def page(w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': cfg['owner'], 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.clock.install(); pg.errors = []; every.append(pg); pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        pg.flying = set(); pg.on('request', lambda r: '/api/node-sessions' in r.url and pg.flying.add(r))
        for over in ('requestfinished', 'requestfailed'): pg.on(over, lambda r: pg.flying.discard(r))
        return pg
    T = lambda pg, name: pg.get_by_test_id(name)
    texts = lambda pg, name: [' '.join(t.split()) for t in T(pg, name).all_inner_texts()]
    row = lambda pg: T(pg, 'session-row').filter(has=pg.locator('b', has_text=re.compile(f'^{NAME}$'))).first
    lined = lambda pg: [t.strip() for t in T(pg, 'seat-conversation-queued-item').locator('.wm-chat-queue-text').all_inner_texts()]
    many = lambda pg: (lambda a: int(re.search(r'\d+', a[0])[0]) if a else len(lined(pg)))(texts(pg, 'seat-conversation-queue-toggle'))   # 排着几句，收成一行的也算
    takes = lambda pg: [' '.join(t.split()) for t in T(pg, 'seat-conversation-queued-item').get_by_role('button').all_inner_texts()]
    box = lambda pg: pg.locator('[data-composer-card]:visible')
    typed = lambda pg: pg.locator('[data-composer-input]').first.inner_text().strip()
    waits = lambda pg: ' '.join(texts(pg, 'sessions-waiting'))
    alone = lambda pg: pg.evaluate("() => { const seat = document.querySelector('[data-composer-seat]'); return seat.innerText.trim() === seat.querySelector('.wm-chat-queue-wrap').innerText.trim(); }")   # 输入框那一块里只剩排着的几句
    recalled = lambda: [g['body'] for g in ctl()['got'] if g['path'].endswith('/recall') and g['body']['id'] == ID]
    asked = lambda: [g['path'].rsplit('/', 1)[1] for g in ctl()['got'] if g['path'].endswith(('/prompt', '/recall')) and g['body']['id'] == ID]
    # 每一句后面写着什么、有哪几个按钮
    each = lambda pg: [[' '.join(t.split()) for t in li.locator('.wm-chat-queue-status').all_inner_texts()] + li.get_by_role('button').all_inner_texts() for li in T(pg, 'seat-conversation-queued-item').all()]
    entry = lambda pg: ' '.join(row(pg).inner_text().split())
    def shot(pg, name):
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'))
    def opened(pg): pg.goto(M + '/sessions?s=' + urllib.parse.quote(ID)); pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]').first.wait_for()
    def report(pg, state='working', why=None, **more):
        """那台又报了一回：清单上这一行、窗口读到的它在做什么，一起变。返回报的那一刻（页面的钟）"""
        until(pg, lambda: not pg.flying); pg.wait_for_timeout(60)   # 读到一半就拨钟，那一回不会提前，要等满半分钟
        at = pg.evaluate('Date.now()') + 31_000
        ctl(ahead=at - now(), live=[ID, {'state': state, **({'why': why} if why else {})}], row=['甲', ID, {'machine': {'id': 'm-office', 'name': WHERE, 'seenAt': iso(at)}, 'mtimeMs': at - 90_000, 'state': state, 'why': why, 'mute': None, 'cannot': None, 'closedAt': None, **more}])
        pg.clock.fast_forward(31_000); pg.wait_for_timeout(400); return at
    def shut(pg):
        at = pg.evaluate('Date.now()') + 31_000 - 60_000
        report(pg, 'stopped', 'exited', mute='exited', can=['read', 'files'], cannot=SHUT, closedAt=at); return time.strftime('%H:%M', time.gmtime(at / 1000 + 8 * 3600))
    def wipe(pg):
        """照人的做法清空：点进去、全选、删掉，歇一口气。框里有字就直接 fill，或者刚按过删除就整句写进去，编辑器都会当没写过；真按键、输入法不会"""
        pg.locator('[data-composer-input]').first.click(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.press('Backspace'); pg.wait_for_timeout(100)
    def say(pg, *lines):
        """开着、正在干活：选「排在后面」，一句一句说过去"""
        report(pg, can=OPEN); until(pg, lambda: T(pg, 'session-how').count() == 1); T(pg, 'session-how').get_by_text('排在后面', exact=True).click(); wipe(pg)
        for n, text in enumerate(lines): pg.locator('[data-composer-input]').first.fill(text); until(pg, lambda: typed(pg) == text); pg.locator('[data-composer-card] [aria-label*=发送]:visible').click(); until(pg, lambda: many(pg) == n + 1)

    ctl(chats=True, native=True, allow=True, heard=True, opening=offer(), away={'state': 'working', 'can': OPEN, 'mtimeMs': now()}, live=[ID, {'state': 'working'}])
    pg = page(); opened(pg); say(pg, ONE, TWO)
    folded = texts(pg, 'seat-conversation-queue-toggle'), lined(pg), box(pg).count()
    check('窗口开着、它在干活：排着的两句照旧先收成一行，输入框在', folded == (['排着 2 句 展开'], [], 1) and NAME not in waits(pg), [folded, waits(pg)])

    # —— 窗口关了，两句都没送进去 ——
    clock = shut(pg); until(pg, lambda: lined(pg) == [ONE, TWO] and T(pg, 'session-take-up').count() == 1)
    seen = lined(pg), takes(pg), texts(pg, 'seat-conversation-queue-shut'), box(pg).count(), T(pg, 'session-todo').count(), alone(pg)
    check('窗口一关：输入框和它上面别的几行收起来，没送进去的两句直接摊开，每句都能撤回，下面写着几时才送得进去；最上面不再摆一遍', seen == ([ONE, TWO], ['撤回', '撤回'], ['它在那台上重新打开，这几句才送得进去；说过一天还没送成，就不送了。'], 0, 0, True), seen)
    says = texts(pg, 'session-mute'), texts(pg, 'session-state')
    check('标题上写几点关的；去哪接着说、那几句不会跟到「接着用」里，都写着', says[0] == [f'它没开着。要接着说，点「接着用」，或者到「{WHERE}」上重新打开。没送进去的那几句不会跟到「接着用」里，要用先撤回。'] and len(says[1]) == 1 and f'{clock} 关的' in says[1][0], [says, clock])
    listed = ' '.join(row(pg).inner_text().split()), waits(pg)
    check('清单上进「等你」，写明为什么没送进去', '你说的话没送进去，它的窗口关了' in listed[0] and '没开着' in listed[0] and NAME in listed[1], listed)
    shot(pg, 'closed-1366')
    T(pg, 'seat-conversation-queue-toggle').click(); less = until(pg, lambda: lined(pg) == []), texts(pg, 'seat-conversation-queue-toggle'); T(pg, 'seat-conversation-queue-toggle').click()
    check('点「收起」真的收起来，再点又摊开', less == (True, ['排着 2 句 展开']) and until(pg, lambda: lined(pg) == [ONE, TWO]), [less, lined(pg)])
    pg.goto(M + '/'); card = T(pg, 'home-talk').filter(has_text=NAME); card.wait_for(); told = ' '.join(card.inner_text().split()); shot(pg, 'home-1366'); card.click()
    check('首页上也有这一张，点「去看」就到那几句', '你说的话没送进去，它的窗口关了' in told and '去看' in told and until(pg, lambda: lined(pg) == [ONE, TWO]), [told, lined(pg)])

    # —— 撤回一句；另一句那台一天后不送了，收起来 ——
    n = len(recalled()); T(pg, 'seat-conversation-recall').first.click(); left = until(pg, lambda: lined(pg) == [TWO]); body = recalled()[n:]
    check('撤回一句：那台收到的是撤哪一句、他本人撤的；写明原文留在哪', left and len(body) == 1 and body[0]['speaker']['kind'] == 'owner' and until(pg, lambda: texts(pg, 'seat-conversation-recall-status') == [f'撤回了。{KEPT}']), [lined(pg), body, texts(pg, 'seat-conversation-recall-status')])
    ctl(markLost=[ID, T(pg, 'seat-conversation-queued-item').get_attribute('data-said'), 'closed']); opened(pg); until(pg, lambda: takes(pg) == ['收起']); late = ' '.join(texts(pg, 'seat-conversation-queued-item')), takes(pg), T(pg, 'seat-conversation-queue-shut').count()
    check('说过一天、那台不送了的：照它说的写没送进去，只有「收起」一个按钮，不再写几时才送', TWO in late[0] and '没送进去' in late[0] and late[1:] == (['收起'], 0), late)
    ctl(lag=2_500); T(pg, 'seat-conversation-lost-drop').click(); done = until(pg, lambda: lined(pg) == [] and texts(pg, 'seat-conversation-recall-status') == [f'收起了。{KEPT}']), NAME in waits(pg)
    gone = until(pg, lambda: NAME not in waits(pg)), texts(pg, 'session-state'), texts(pg, 'session-mute'); ctl(lag=0)
    check('都收走了：那台晚几秒才报来，清单跟着再读，这一行自己回到「没开着」，不再等他；「接着用」那句也不提那几句了', done == (True, True) and gone[0] and '关的' in gone[1][0] and gone[2] == [f'它没开着。要接着说，点「接着用」，或者到「{WHERE}」上重新打开。'], [done, gone, waits(pg), texts(pg, 'seat-conversation-recall-status')])
    opened(pg); T(pg, 'session-take-up').wait_for(); pg.wait_for_timeout(300)
    check('没有排着的：输入框那一块整个不摆', pg.locator('[data-composer-seat]:visible').count() == 0 and lined(pg) == [], [pg.locator('[data-composer-seat]:visible').count(), lined(pg)])
    T(pg, 'session-take-up').get_by_role('button').click(); back = until(pg, lambda: box(pg).count() == 1, 12_000)
    check('点「接着用」、又能说话了：撤回、收起的两句都在输入框里，先后没变', back and until(pg, lambda: [line for line in typed(pg).split('\n') if line] == [ONE, TWO]), [back, typed(pg) if back else None])

    # —— 窗口还开着，那台停了「替你打字」 ——
    wipe(pg); ctl(clearHeld=ID, away={'state': 'working', 'can': OPEN, 'mtimeMs': now()}, live=[ID, {'state': 'working'}]); opened(pg); say(pg, TWO)
    report(pg, 'idle', mute='off', can=['read', 'files']); until(pg, lambda: T(pg, 'seat-conversation-queue-shut').count() == 1)
    WHY, LATER = '你说的话没送进去，那台停了「替你打字」', '那台又打开「替你打字」，这几句才送得进去；说过一天还没送成，就不送了。'
    off = lined(pg), takes(pg), texts(pg, 'seat-conversation-queue-shut'), box(pg).count(), WHY in ' '.join(row(pg).inner_text().split()), NAME in waits(pg)
    check('那台停了「替你打字」：没送进去的那一句也看得到、撤得回，写明几时才送', off == ([TWO], ['撤回'], [LATER], 0, True, True), off)
    two = page(); opened(two); both = until(two, lambda: all(w in ' '.join(texts(two, 'session-todo')) for w in (WHY, '就在下面排着，能撤回。', '先按总图改')))
    check('换一个浏览器看，它问的那件还没答过：最上面两件都摆，没送进去的那件写明就在下面', both, texts(two, 'session-todo')); two.context.close()
    report(pg, 'idle', mute='off', can=[]); shy = until(pg, lambda: f'在这里打不开它，撤不了。{LATER}' in ' '.join(texts(pg, 'session-waiting'))), pg.locator('[data-composer-seat]:visible').count(), NAME in waits(pg)
    check('那台连内容都不让看了：写明这里撤不了、那几句会怎样，不摆空的一块', shy == (True, 0, True), [shy, texts(pg, 'session-waiting')])
    report(pg, can=OPEN); again = until(pg, lambda: box(pg).count() == 1 and T(pg, 'seat-conversation-queue-shut').count() == 0), lined(pg), NAME in waits(pg)
    check('又打开了：输入框回来，那一句照旧排着，不再算没送进去', again == (True, [TWO], False), again)
    T(pg, 'seat-conversation-recall').click(); until(pg, lambda: lined(pg) == []); wipe(pg)

    # —— 窗口开着、也空下来了，话还是进不去：那台说得出卡在哪 ——
    BOX, STUCK, GO = '它的输入框里有没发出去的字，去那边发掉或者删掉，这一句自己会进去。', '你说的话还没送进去：它的输入框里有没发出去的字', '去那边发掉或者删掉，话自己会进去。'
    ctl(away={'state': 'working', 'can': OPEN, 'mtimeMs': now()}, live=[ID, {'state': 'working'}]); opened(pg); say(pg, ONE, TWO); n = len(asked())
    ctl(blocked=[ID, 'busy', 9 * 60_000]); report(pg, can=OPEN); busy = texts(pg, 'seat-conversation-queue-toggle'), lined(pg), NAME in waits(pg)
    check('它在忙，那台说在等这一轮完：照旧收成一行，不算没送进去，也不叫他', busy == (['排着 2 句 展开'], [], False), busy)
    ctl(blocked=[ID, 'draft']); report(pg, 'idle', can=OPEN); early = until(pg, lambda: each(pg) == [[BOX, '撤回'], ['等前面那句', '撤回']]), lined(pg), box(pg).count(), NAME in waits(pg)
    check('它空下来了、话进不去：两句自己摊开，头一句写着卡在哪、去那边做什么，后一句在等它，都撤得回来；才卡了一会儿，先不叫他', early == (True, [ONE, TWO], 1, False), [early, each(pg)])
    ctl(blocked=[ID, 'draft', 4 * 60_000]); report(pg, 'idle', can=OPEN); called = until(pg, lambda: NAME in waits(pg)), STUCK in entry(pg), T(pg, 'session-todo').count(); shot(pg, 'stuck-1366')
    check('满三分钟：清单上进「等你」，写明卡在哪；下面那两句已经写着，最上面不再摆一遍', called == (True, True, 0), [called, entry(pg), waits(pg)])
    for _ in range(3): report(pg, 'idle', can=OPEN)
    check('卡着的时候不替他撤、不重送：撤了再排，那台又从头算起，就不叫他了', asked()[n:] == [], asked()[n:])
    pg.goto(M + '/'); card = T(pg, 'home-talk').filter(has_text=NAME); card.wait_for(); first = ' '.join(card.inner_text().split()); shot(pg, 'stuck-home-1366'); card.click()
    check('首页也有这一张，写明卡在哪、去那边做什么；点「去看」就到那两句', all(w in first for w in (STUCK, GO, '去看')) and until(pg, lambda: lined(pg) == [ONE, TWO]), [first, lined(pg)])
    two = page(); opened(two); both = until(two, lambda: all(w in ' '.join(texts(two, 'session-todo')) for w in (STUCK, f'{GO}不想说了，在下面撤回。', '先按总图改')))
    check('换一个浏览器看，它问的那件还没答过：最上面两件都摆，没进去的那件写明去那边做什么、不想说了在下面撤回', both, texts(two, 'session-todo')); two.context.close()
    T(pg, 'seat-conversation-recall').first.click(); left = until(pg, lambda: lined(pg) == [TWO] and typed(pg) == ONE), each(pg)
    check('不想说了：撤得回来，原文回到输入框；剩下那句排到最前，卡在哪写在它上面', left == (True, [[BOX, '撤回']]), [left, typed(pg)])
    wipe(pg); n = len(asked()); ctl(blocked=[ID, None]); report(pg, 'idle', can=OPEN); went = until(pg, lambda: lined(pg) == [] and TWO in ' '.join(pg.locator('[data-chat-flow-kind=user]').all_inner_texts())), asked()[n:]; ctl(say=[ID, 'it', '差的几处列好了，一共三处。']); report(pg, 'idle', can=OPEN)   # 它答了才空下来：没答就停的，照理还叫他
    check('那边的字发掉了：剩下那句自己进去，只进去一次；清单上不再叫他', went == (True, ['recall', 'prompt']) and until(pg, lambda: NAME not in waits(pg)) and asked()[n:] == ['recall', 'prompt'], [went, asked()[n:], waits(pg)])
    # 不由市场替它送的（Pi Web 没有自己的窗口）：排着的那一行还写「排着」，卡在哪、怎么办写在最上面
    say(pg, TWO); ctl(blocked=[ID, 'closed', 4 * 60_000]); report(pg, 'idle', harness='pi-web', can=[c for c in OPEN if c != 'steer']); TOP = '你说的话还没送进去：它的窗口关了', '重新打开这个会话，话自己会进去。不想说了，在下面撤回。'
    top = until(pg, lambda: all(w in ' '.join(texts(pg, 'session-waiting')) for w in TOP)), each(pg), T(pg, 'session-waiting').count()
    check('不由市场替它送的：卡在哪、去做什么写在最上面，下面照旧写着排着，撤得回来', top == (True, [['排着', '撤回']], 1), [top, texts(pg, 'session-waiting')]); shot(pg, 'stuck-pi-1366')
    ctl(clearHeld=ID, blocked=[ID, None]); report(pg, harness='claude-code', can=OPEN)

    # —— 两档桌面视口 ——
    ROOM = """() => { const r = (s) => document.querySelector(s)?.getBoundingClientRect(), pane = r('[data-testid=session-window]'), up = r('[data-testid=session-take-up] button'), line = r('[data-testid=seat-conversation-queue-shut]'), talk = r('.wm-ss-chat'), dock = r('.wm-chat-queue-wrap'), list = r('.wm-chat-queue-list');
      return { up: up.bottom <= Math.min(innerHeight, pane.bottom), line: line.bottom <= up.top, talk: Math.round(dock.top - talk.top), half: [...document.querySelectorAll('.wm-chat-queue-row')].map((e) => e.getBoundingClientRect()).filter((e) => e.top < list.bottom - 10 && e.bottom > list.bottom + 10).length, wide: [...document.querySelectorAll('.wm-main, .wm-ss-chat, [data-queue-dock]')].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.className) } }"""
    for w, h in [(1366, 768), (1093, 614)]:
        ctl(allow=True, opening=offer(), away={'state': 'working', 'can': OPEN, 'mtimeMs': now()}, live=[ID, {'state': 'working'}]); vp = page(w, h); opened(vp)
        vp.add_style_tag(content='::-webkit-scrollbar { width: 15px; height: 15px }')  # Windows 上滚动条要占地方
        say(vp, ONE, TWO, *MORE); shut(vp); until(vp, lambda: len(lined(vp)) == 6 and T(vp, 'session-take-up').count() == 1); vp.wait_for_timeout(300); shot(vp, f'six-{w}')
        room = vp.evaluate(ROOM); last = T(vp, 'seat-conversation-recall').last; last.scroll_into_view_if_needed(); last.click(); less = until(vp, lambda: lined(vp) == [ONE, TWO, *MORE[:3]])
        small, pale = [vp.evaluate(SMALL, s) for s in ('[data-queue-dock]', '[data-testid=session-take-up]')], pale_in_both(vp, '[data-testid=session-window]')[:6]
        check(f'{w}×{h}：排着六句，对话还看得到，「接着用」和写着几时送的那句不用滚就在；第五句露一半，看得出底下还有，最后一句滚过去点得中；不横着滚，按钮够大，浅色深色都看得清', room['up'] and room['line'] and room['talk'] >= 90 and room['half'] == 1 and room['wide'] == [] and less and small == [[], []] and pale == [], [room, less, small, pale])
        # 开着的窗口卡在哪几样，字都写全：一行放不下就折到下一行，按钮还在
        ctl(clearHeld=ID); report(vp, can=OPEN); wipe(vp); say(vp, ONE); every_why = []
        for why, has in (('draft', '发掉或者删掉'), ('dialog', '弹着框或别的画面'), ('closed', '重新打开'), ('off', '到那台上打开'), ('access', '点「允许」')):
            ctl(blocked=[ID, why, 4 * 60_000]); report(vp, 'idle', can=OPEN); came = until(vp, lambda: has in ' '.join(each(vp)[0][:1])); shot(vp, f'stuck-{why}-{w}')
            fits = vp.evaluate("() => { const it = document.querySelector('.wm-chat-queue-status'), line = document.querySelector('.wm-chat-queue-row'), r = it.getBoundingClientRect(), o = line.getBoundingClientRect(); return it.scrollWidth <= it.clientWidth + 1 && r.left >= o.left && r.right <= o.right && r.bottom <= o.bottom && line.scrollWidth <= line.clientWidth; }")
            every_why.append([why, came, fits, each(vp)[0][1:], vp.evaluate(SMALL, '[data-queue-dock]'), pale_in_both(vp, '[data-queue-dock]')[:3], NAME in waits(vp)])
        check(f'{w}×{h}：卡在五样上，各写得全、折得下，撤回点得中，浅色深色都看得清，清单都叫他', all(x[1:] == [True, True, ['撤回'], [], [], True] for x in every_why), [x for x in every_why if x[1:] != [True, True, ['撤回'], [], [], True]])
        ctl(clearHeld=ID, blocked=[ID, None]); vp.context.close()
    check('页面没有报错，也没往外走', [pg.errors for pg in every] == [[]] * len(every) and outside == [], [[pg.errors[:3] for pg in every], outside[:3]])
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('没走完：', False, traceback.format_exc()[-1500:])
print(f'\nsession-held-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
