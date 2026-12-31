# -*- coding: utf-8 -*-
"""别的电脑上的会话（Claude Code、Codex、Pi Web、Antigravity）：插话、排在后面、停下这一轮（只给市场属主）浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-steer-browser.py
  · 它在忙的时候，照那台写的来：两种都行的给他挑；只能插话的写它做完手上这一步就读到，只能排着的写这一轮完了它才读到。送去的是他挑的那种，回来写的是那台说的；
  · 停下：先问一句；等那台看到它停了才写停下了，等的时候写着正在停、再点也不会停两次；命令停没停、排着的话接没接着看，照那台说的写；
  · 没停成的写为什么、去哪办，留得住，能再点；没收到答复的拿同一个编号再问；
  · 停不了、插不了的写明为什么、去哪停；那台换了新版，按钮自己出来；窗口先扣着这句的写明去点收；窗口里弹着题的，先答上面那道；
  · 窗口里弹着让不让做的框：它自己还在干活也算等他，清单、首页、窗口里都写明挂了多久、去哪点；说的话先留着，写明几时才送进去；框没了一样样收回来；
  · 两档桌面视口都点得中、看得清；窗口矮、旁边开着文件，几时读到、停不停得了也看得见。"""
import json, os, re, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M, JIA = cfg['base'], cfg['sites']['甲']
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
SHOT = os.environ.get('STEER_SHOT_DIR', '')
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])
def ctl(**k): return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))
def until(pg, test, ms=6000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())

MAC, PI, CODEX, WIN = '装配图校对', '到货数量复核', '巡检脚本复核', '出库单复核'
SAME = ':019b67d2-1071-70a6-b254-0123456789ab'
ID = {MAC: 'claude-code:c4', PI: 'pi-web' + SAME, CODEX: 'codex' + SAME, WIN: 'claude-code' + SAME}
STEP, TURN = '它做完手上这一步就读到', '这一轮完了它才读到'
AT_STEP, AT_TURN = '送到了。它在忙，手上这一步完了就看到。', '送到了。它在忙，手上这一轮完了就看到。'
AS_PEER = '它会当成别的会话说的，要拍板的话请到窗口里说。'
NO_ENTRY = '要停下它，去它的窗口里按 Esc：这个程序没留从外面停的入口。'
NO_SERVER = '要停下它，去它自己的窗口里停：桌面版和管理员终端里的 Codex，从外面停不了，也插不了话；在普通终端里开的可以。'
OLDER = '要停下它，去它自己的窗口里停：那台电脑上的程序还是旧的，换成新的才能从这里停、插话。'
LOOK = '看一眼它的状态，还在干活就再点一次。'
POPPED, CLICK, KEPT = '它的窗口里弹着一个框，等你到那台上去点', '到那台上去点，卡着的那一步才往下走', '送到那台了，先替你留着：它窗口里那个框点掉了，马上给它。'
LATER = '送到那台了，排在后面：它窗口里那个框点掉了、手上这一轮也完了，就看到。'
AT_BOX = '它的窗口里弹着一个框：这时候说的话先替你留着，框点掉了才送进去；要停下它，也要先点掉那个框。'
GO = f'到 合成办公室电脑 上，找叫「{MAC}」的 Claude Code 窗口，在里面点。点完，这一条自己消失。'
got = lambda name, what: [g['body'] for g in ctl()['got'] if g['body'].get('id') == ID[name] and g['path'].endswith('/' + what)]
said_to, stops = lambda name: got(name, 'prompt'), lambda name: got(name, 'stop')

def walk(p):
    b = p.chromium.launch(); outside = []
    def page(who, w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.clock.install()
        pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        pg.flying = set(); pg.on('request', lambda r: '/api/node-sessions' in r.url and pg.flying.add(r))
        for over in ('requestfinished', 'requestfailed'): pg.on(over, lambda r: pg.flying.discard(r))
        return pg
    def settled(pg):
        """在路上的都读完了，下一回的钟也定好了。读到一半就拨钟，那一回不会提前，要等满几秒"""
        until(pg, lambda: not pg.flying); pg.wait_for_timeout(60)
    T = lambda pg, name: pg.get_by_test_id(name)
    row = lambda pg, name: T(pg, 'session-row').filter(has=pg.locator('b', has_text=name)).first
    box, out = lambda pg: pg.locator('[data-composer-input]').first, lambda pg: pg.locator('[data-composer-card] [aria-label*=发送]:visible')
    how, when, halt, no_stop = lambda pg: T(pg, 'session-how'), lambda pg: T(pg, 'session-when').all_inner_texts(), lambda pg: T(pg, 'session-stop'), lambda pg: T(pg, 'session-no-stop').all_inner_texts()
    receipt, parked = lambda pg: T(pg, 'seat-conversation-receipt').all_inner_texts(), lambda pg: T(pg, 'seat-conversation-parked').all_inner_texts()
    said = lambda pg: pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]')
    dock = lambda pg: pg.locator('[data-queue-dock]')
    lined = lambda pg: [t.split('\n')[0].strip() for t in dock(pg).locator('li').all_inner_texts()]
    sign = lambda pg: pg.locator('.wm-ss-head .wm-ss-sign').inner_text()
    toasts = lambda pg: [' '.join(t.split()) for t in pg.locator('.ant-message-notice').all_inner_texts()]
    picked = lambda pg: how(pg).locator('.ant-segmented-item-selected').inner_text()
    def report(pg, name, state='working', **more):
        """那台又报了一次，清单上这一行变成这样；窗口问到的也是。页面的钟拨过半分钟，清单就重读了"""
        settled(pg); at = pg.evaluate('Date.now()') + 31_000; seen = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(at / 1000))
        ctl(ahead=at - round(time.time() * 1000), live=[ID[name], {'state': state, **({'why': more['why']} if more.get('why') else {})}], row=['甲', ID[name], {'machine': {'id': 'm-office', 'name': '合成办公室电脑', 'seenAt': seen}, 'mtimeMs': at - 2_000, 'state': state, **more}])
        pg.clock.fast_forward(31_000); pg.wait_for_timeout(400)
    def at(pg, name, **more):
        """点开一个，等它的输入框摆好；more 是那台现在报的样子"""
        row(pg, name).click(); until(pg, lambda: pg.locator('.wm-ss-head h2').all_inner_texts() == [name] and said(pg).count() > 0); more and report(pg, name, **more)
    def say(pg, words): box(pg).fill(words); out(pg).click(); return words
    def ask(pg):
        """点「停下这一轮」，再点确认。先问的那句交回来"""
        halt(pg).click(); T(pg, 'dsh-conversation-stop-submit').wait_for(); pg.wait_for_timeout(300); asks = pg.get_by_role('dialog').inner_text(); T(pg, 'dsh-conversation-stop-submit').click(); return asks
    def clear(pg): pg.clock.fast_forward(9_000); until(pg, lambda: toasts(pg) == [])
    FREE = {'can': ['read', 'say', 'steer', 'queue', 'stop'], 'cannot': None, 'mute': None, 'why': None, 'waiting': [], 'dialogSince': None, 'goal': None}
    def popped(pg, state='working', minutes=12, **more):
        """它的窗口里弹着一个让不让做的框，挂了这么多分钟没人点"""
        report(pg, MAC, state, **{**FREE, 'can': ['read', 'say', 'image', 'goal', 'steer', 'queue', 'recall'], 'cannot': {'stop': 'dialog'}, 'dialogSince': pg.evaluate('Date.now()') + 31_000 - minutes * 60_000, **more})
    asks_for = lambda pg: [t.split('\n') for t in T(pg, 'session-waiting').all_inner_texts()]
    # 清单上那一行：在哪一段、什么颜色、签、签后面粗的几个字、那几个字是不是整个看得见（后面的机器名放不下可以截）、下面那一句
    listed = lambda pg, name: pg.locator('.wm-state-card', has=T(pg, 'session-row').locator('b', has_text=name)).first.evaluate("(e) => { const q = e.querySelector('.wm-ss-quiet'), shown = (box, b) => { if (!b) return true; const [r, o] = [b, box].map((x) => x.getBoundingClientRect()); return r.left >= o.left - 1 && r.right <= o.right + 1 && r.top >= o.top - 1 && r.bottom <= o.bottom + 1; }; return [e.dataset.part, e.dataset.tone, e.querySelector('.wm-ss-sign').innerText, q.querySelector('b')?.innerText ?? '', shown(q, q.querySelector('b')), e.querySelector('.wm-ss-ask')?.innerText ?? '']; }")
    pg = page(cfg['owner'])
    ctl(chats=True, native=True, away={'state': 'working', 'can': ['read', 'say', 'steer', 'stop'], 'mtimeMs': pg.evaluate('Date.now()')}, heard=True, allow=True)

    # —— 只能插话的（Mac 上开着的 Claude Code 窗口） ——
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(ID[MAC])); said(pg).first.wait_for(); report(pg, MAC, can=['read', 'say', 'steer', 'stop'])
    ready = until(pg, lambda: when(pg) == [STEP] and halt(pg).count() == 1); NINE = say(pg, '第 9 张先别改。')
    check('只能插话的：写明它做完手上这一步就读到，没有要挑的；能停下这一轮', ready and how(pg).count() == 0 and halt(pg).inner_text() == '停下这一轮' and no_stop(pg) == [], [when(pg), how(pg).count(), halt(pg).all_inner_texts(), no_stop(pg)])
    check('说一句：当插话送去，写的是那台说的几时看到；没看到以前列在输入框上面', until(pg, lambda: receipt(pg) == [AT_STEP] and lined(pg) == [NINE]) and [[x['text'], x['mode']] for x in said_to(MAC)] == [[NINE, 'steer']], [receipt(pg), lined(pg), said_to(MAC)])

    # —— 停下：等那台看到它停了才算 ——
    ctl(halts=[[200, {'command': 'ended'}, 3000]]); asks = ask(pg); busy = until(pg, lambda: halt(pg).inner_text() == '正在停' and pg.get_by_role('dialog').count() == 0, 2000); mid = [toasts(pg), sign(pg)]; spot = halt(pg).bounding_box(); pg.mouse.click(spot['x'] + spot['width'] / 2, spot['y'] + spot['height'] / 2); pg.wait_for_timeout(200); twice = pg.get_by_role('dialog').count()
    done = until(pg, lambda: toasts(pg) == ['停下了。正在跑的命令也停了。'])
    check('点「停下这一轮」先问一句；等那台答的时候写着「正在停」，还没有说停下了，再点也不会停两次', '停止当前轮？' in asks and busy and mid == [[], '在干活'] and twice == 0 and len(stops(MAC)) == 1, [asks, busy, mid, twice, stops(MAC)])
    check('那台看到它停了，才写停下了，命令也停了；标题上不再写在干活，按钮和几时读到都收起；排着的那句写明它还没看', done and until(pg, lambda: sign(pg) == '空着' and halt(pg).count() == 0 and when(pg) == []) and until(pg, lambda: parked(pg) == ['停下了。排着的 1 句它还没看，你再说一句，它按先后接着看。']), [toasts(pg), sign(pg), halt(pg).count(), when(pg), parked(pg)])
    asked = stops(MAC)[0]
    check('停的是这一个会话，写明是谁、带着编号，不带浏览器：停一下不用去那台点「允许」', asked['id'] == ID[MAC] and len(asked['request_id']) >= 32 and 'browser' not in asked, asked); clear(pg)
    ctl(say=[ID[MAC], 'it', '第 9 张没动。']); report(pg, MAC, 'idle'); check('它看到那句以后：不再写着排着', until(pg, lambda: lined(pg) == [] and parked(pg) == [] and NINE in '\n'.join(said(pg).all_inner_texts())), [lined(pg), parked(pg)])
    report(pg, MAC, **FREE); until(pg, lambda: how(pg).count() == 1); how(pg).get_by_text('排在后面', exact=True).click(); ctl(hint=True); report(pg, MAC, 'idle', **FREE); until(pg, lambda: how(pg).count() == 0); n = len(said_to(MAC)); FOUR = say(pg, '第 4 张也看一下。')
    check('空着的窗口：框里摆着一句灰字建议、刚才又挑过「排在后面」，说的话照样当场打进去，不会一直排着', until(pg, lambda: FOUR in '\n'.join(said(pg).all_inner_texts()) and lined(pg) == []) and [[x['text'], x['mode']] for x in said_to(MAC)[n:]] == [[FOUR, 'steer']], [lined(pg), receipt(pg), said_to(MAC)[n:]])
    ctl(hint=False, say=[ID[MAC], 'it', '第 4 张看过了。']); report(pg, MAC, 'idle')

    # —— 两种都行的（Pi Web） ——
    at(pg, PI, can=['read', 'say', 'steer', 'queue', 'stop']); both = until(pg, lambda: how(pg).count() == 1) and picked(pg); THREE = say(pg, '第三箱也数一遍。'); later = until(pg, lambda: receipt(pg) == [AT_TURN] and lined(pg) == [THREE])
    check('两种都行的：给他挑，平常是「排在后面」，不另写几时读到；送去的就是排着，写明手上这一轮完了就看到', both == '排在后面' and when(pg) == [] and later and [x['mode'] for x in said_to(PI)] == ['queue'], [both, when(pg), receipt(pg), lined(pg), said_to(PI)])
    how(pg).get_by_text('现在插话', exact=True).click(); FIVE = say(pg, '先数第五箱。'); fold = dock(pg).locator('button[aria-expanded]'); until(pg, lambda: fold.count() == 1); folded = fold.all_inner_texts(); fold.click()   # 排着两句起，官方的那一条收成一行
    check('改挑「现在插话」：送去的是插话，写明手上这一步完了就看到；排着的那句还排着', until(pg, lambda: receipt(pg) == [AT_STEP] and sorted(lined(pg)) == sorted([THREE, FIVE])) and [x['mode'] for x in said_to(PI)] == ['queue', 'steer'] and picked(pg) == '现在插话' and '2' in folded[0], [receipt(pg), folded, lined(pg), said_to(PI)])
    ctl(halts=[[200, {'command': 'goes-on', 'resumed': True}]]); ask(pg); done = until(pg, lambda: toasts(pg) == ['停下了。正在跑的那条命令没停，还在后台跑着。前面排着的话，它马上接着看了。']); pg.clock.fast_forward(6_000)
    check('停下以后它马上接着看排着的：照写；它还在干活，还能再停，不写「排着的它还没看」；看到的那句进了对话', done and until(pg, lambda: lined(pg) == [FIVE] and THREE in said(pg).last.inner_text()) and sign(pg) == '在干活' and halt(pg).inner_text() == '停下这一轮' and parked(pg) == [], [toasts(pg), lined(pg), said(pg).last.inner_text(), sign(pg), halt(pg).all_inner_texts(), parked(pg)]); clear(pg)

    # —— 没停成的 ——
    n = len(stops(PI)); ctl(halts=[[409, {'code': 'window', 'why': 'draft'}]]); ask(pg); first = until(pg, lambda: toasts(pg) == ['那个窗口里有你打了一半没发的字，先去发掉或删掉。没有停它。']); pg.clock.fast_forward(6_500); pg.wait_for_timeout(300); stays = toasts(pg)
    check('没停成的：写明为什么、去哪弄好，留得住让他看完；它还在干活，按钮还能点，没有自己再去停', first and len(stays) == 1 and sign(pg) == '在干活' and halt(pg).inner_text() == '停下这一轮' and len(stops(PI)) == n + 1, [toasts(pg), stays, sign(pg), halt(pg).all_inner_texts(), len(stops(PI)) - n]); clear(pg)
    ctl(halts=[[503, {'code': 'stop-unconfirmed'}], [409, {'code': 'no-stop', 'why': 'no-entry'}]]); ask(pg); unsure = until(pg, lambda: toasts(pg) == ['按了停，还没看到它停下来。' + LOOK]); clear(pg); ask(pg); shut = until(pg, lambda: toasts(pg) == [NO_ENTRY]); ids = [x['request_id'] for x in stops(PI)[n:]]; clear(pg)
    check('按了没看到它停的，请他看一眼；再点是新的一次，不拿上一次的答复来充数；忽然停不了的写明去哪停', unsure and shut and len(ids) == len(set(ids)) == 3, [unsure, shut, ids])
    n = len(stops(PI)); ctl(halts=[[504, {'code': 'machine-silent'}], [200, {'command': 'ended'}]]); ask(pg); until(pg, lambda: len(stops(PI)) == n + 1); pg.wait_for_timeout(300); waits = [halt(pg).inner_text(), toasts(pg)]; pg.clock.fast_forward(3_100); done = until(pg, lambda: toasts(pg) == ['停下了。正在跑的命令也停了。'])
    check('那台没答复的：还写着正在停，自己拿同一个编号再问，停成了才写停下了', waits == ['正在停', []] and done and len(stops(PI)) == n + 2 and len({x['request_id'] for x in stops(PI)[n:]}) == 1 and until(pg, lambda: halt(pg).count() == 0), [waits, toasts(pg), stops(PI)[n:]]); clear(pg)

    # —— 停不了、插不了的，写明为什么、去哪停 ——
    at(pg, CODEX, can=['read', 'say', 'queue'], cannot={'steer': 'no-server', 'stop': 'no-server'}); shows = until(pg, lambda: when(pg) == [TURN] and no_stop(pg) == [NO_SERVER]); SIX = say(pg, '六号点也补上。')
    check('没开共用服务的 Codex：只能排着，写明这一轮完了它才读到；停不了的写明为什么、去哪停，没有点了没用的按钮', shows and how(pg).count() == halt(pg).count() == 0 and until(pg, lambda: receipt(pg) == [AT_TURN] and lined(pg) == [SIX]) and [x['mode'] for x in said_to(CODEX)] == ['queue'], [when(pg), no_stop(pg), receipt(pg), said_to(CODEX)])
    report(pg, CODEX, can=['read', 'say', 'steer', 'queue', 'stop'], cannot=None)
    check('它连上共用服务以后：不用刷新，能挑、能停，那句说明自己没了', until(pg, lambda: how(pg).count() == 1 and halt(pg).count() == 1) and no_stop(pg) == [] and when(pg) == [], [how(pg).count(), halt(pg).count(), no_stop(pg), when(pg)])
    line = pg.locator('.wm-ss-peer'); tells = lambda words: until(pg, lambda: line.all_inner_texts() == [words]) and halt(pg).count() == 0
    at(pg, WIN, can=['read', 'say', 'steer'], cannot={'stop': 'no-entry'}); works = tells(AS_PEER + NO_ENTRY); report(pg, WIN, 'idle'); rests = tells(AS_PEER); ctl(windows=['click']); SEVEN = say(pg, '七号单也查一下。')
    check('Windows 上不能在窗口里打字的：当成谁说的一直写着；要停去哪停，它在干活才写，写在同一行；停下来就收起', works and rests, [works, rests, line.all_inner_texts(), halt(pg).count()])
    check('那个窗口先扣着这句：写明要在那边点一下它才收，列着还没看到', until(pg, lambda: receipt(pg) == ['送到那个窗口了，它先扣着：要你在那边点一下，它才收。'] and lined(pg) == [SEVEN]), [receipt(pg), lined(pg)])
    at(pg, MAC, can=['read', 'say'], cannot={'steer': 'older', 'stop': 'older'}); shows = until(pg, lambda: no_stop(pg) == [OLDER]); n = len(said_to(MAC)); TEN = say(pg, '第 10 张也核。')
    check('那台的程序还是旧的：写明换成新的才能停、插话；话照旧送得到，不多说几时读到', shows and when(pg) == [] and how(pg).count() == halt(pg).count() == 0 and until(pg, lambda: receipt(pg) == [AT_STEP]) and [x['mode'] for x in said_to(MAC)[n:]] == ['steer'], [no_stop(pg), when(pg), receipt(pg), said_to(MAC)[n:]])

    # —— 窗口里弹着题：先答上面那道 ——
    mute = lambda: T(pg, 'session-mute').all_inner_texts(); Q = '孔距按哪一版图？'; about = {'key': 'q-1', 'what': Q, 'since': pg.evaluate('Date.now()') - 60_000, 'questions': [{'id': 'a', 'question': Q, 'header': '孔距', 'options': [{'label': '总图'}, {'label': '分图'}]}]}
    report(pg, MAC, 'stopped', why='dialog', can=['read'], cannot=None, mute='dialog', waiting=[about])
    keyed = until(pg, lambda: mute() == ['先答上面那一件。答了以后，这里就能接着说。']) and Q in T(pg, 'session-todo').inner_text(); shows = mute(); report(pg, MAC, 'stopped', why='dialog', waiting=[])
    check('窗口里弹着题的：题在上面答得了，就指上面那一件；答不了的写明去哪', keyed and until(pg, lambda: mute() == ['它的窗口里弹着一道题，或者一个要你点的框，在这里只能看。去它自己的窗口里答了以后，这里就能接着说。']) and out(pg).count() == 0, [shows, mute(), out(pg).count()])

    # —— 窗口里弹着让不让做的框（0.8.48 起）：在这里点不了它，话照样说得了、先替他留着 ——
    ctl(say=[ID[MAC], 'it', '第 10 张核好了。']); report(pg, MAC, 'idle', **FREE); until(pg, lambda: lined(pg) == [])
    # 前面按过「停下这一轮」：在那以前弹的框，停的时候就一起过去了。拨过去以后等清单读完这一遍（写着断了）再报新的，叠在一起的那一遍不会再读
    settled(pg); pg.clock.fast_forward(15 * 60_000); until(pg, lambda: listed(pg, MAC)[0] == 'lost')
    popped(pg); shows = until(pg, lambda: asks_for(pg) == [[POPPED + ' 12 分钟前', GO]] and listed(pg, MAC)[0] == 'waiting')
    check('它后台的帮手弹了框、它自己还在干活：清单上归「等你」，签照写在干活，后面写全挂了多久，下面写去点了会怎样；窗口最上面写明去哪台、找哪个窗口', shows and listed(pg, MAC) == ['waiting', 'working', '在干活', '有个框等你点，已经 12 分钟', True, '1 件等你定' + CLICK] and sign(pg) == '在干活', [asks_for(pg), listed(pg, MAC), sign(pg)])
    check('框挂着时照样能说话，能挑先后；几时才送进去、怎么停下它，写在输入框上面，没有点了没用的「停下」', until(pg, lambda: no_stop(pg) == [AT_BOX] and how(pg).count() == 1) and halt(pg).count() == 0 and mute() == [], [no_stop(pg), how(pg).count(), halt(pg).count(), mute()])
    n = len(said_to(MAC)); how(pg).get_by_text('现在插话', exact=True).click(); ELEVEN = say(pg, '第 11 张先核。'); kept = until(pg, lambda: receipt(pg) == [KEPT] and lined(pg) == [ELEVEN]); first = [receipt(pg), lined(pg)]; how(pg).get_by_text('排在后面', exact=True).click(); TWELVE = say(pg, '第 12 张也核。'); after = until(pg, lambda: receipt(pg) == [LATER])
    check('这时候说的：插话的写明先替他留着、框点掉了马上给它；排在后面的，写明这一轮也完了才看到', kept and after and [[x['text'], x['mode']] for x in said_to(MAC)[n:]] == [[ELEVEN, 'steer'], [TWELVE, 'queue']], [first, receipt(pg), [[x['text'], x['mode']] for x in said_to(MAC)[n:]]])
    pg.goto(M + '/'); mine = T(pg, 'home-talk').filter(has=pg.locator('b', has_text=MAC)); mine.first.wait_for(); tells = [t.split('\n') for t in mine.all_inner_texts()]
    check('首页「等你」里也有这一件：写着在干活、是什么事、几分钟前弹的，按钮写「去看」', len(tells) == 1 and tells[0][:5] == ['在干活', MAC, 'Claude Code', '合成办公室电脑', POPPED] and re.fullmatch(r'1[23] 分钟前', tells[0][5]) and tells[0][6] == '去看', tells)
    mine.first.click(); back = until(pg, lambda: asks_for(pg)[:1] and asks_for(pg)[0][1] == GO and said(pg).count() > 0); T(pg, 'session-let-go').click(); let = until(pg, lambda: asks_for(pg) == [] and listed(pg, MAC)[0] == 'working'); quiet = listed(pg, MAC); popped(pg, minutes=11); again = until(pg, lambda: asks_for(pg) == [[POPPED + ' 11 分钟前', GO]] and listed(pg, MAC)[0] == 'waiting')
    check('点过去就是那个会话；点了「不用管了」从「等你」里拿走，挂了多久还写在签后面；它又弹一个，再提', back and let and quiet[:4] == ['working', 'working', '在干活', quiet[3]] and quiet[3].startswith('有个框等你点，已经 1') and quiet[4] and again, [back, let, quiet, asks_for(pg), listed(pg, MAC)])
    ctl(say=[ID[MAC], 'it', '第 11 张核好了。']); report(pg, MAC, **FREE)
    # 两句以上收成一行「排着 2 句」，一条一条数是零：连那一行也不许剩
    check('框点掉了：那一件自己消失，能停下它了，输入框上面那几句收起；替他留着的话进了对话', until(pg, lambda: asks_for(pg) == [] and no_stop(pg) == [] and halt(pg).count() == 1 and dock(pg).count() == 0) and listed(pg, MAC)[:4] == ['working', 'working', '在干活', ''] and all(x in '\n'.join(said(pg).all_inner_texts()) for x in (ELEVEN, TWELVE)), [asks_for(pg), no_stop(pg), halt(pg).count(), dock(pg).all_inner_texts(), listed(pg, MAC)])
    popped(pg, 'stopped', why='dialog'); stands = until(pg, lambda: sign(pg) == '停着等你' and asks_for(pg) == [[POPPED + ' 12 分钟前', GO]]); n = len(said_to(MAC)); how(pg).get_by_text('现在插话', exact=True).click(); MORE = say(pg, '第 13 张跳过。')
    check('它自己停在那个框上的：写停着等你、挂了多久；话照样说得了，也是先留着', stands and listed(pg, MAC) == ['waiting', 'waiting', '停着等你', '有个框等你点，已经 12 分钟', True, CLICK] and no_stop(pg) == [AT_BOX] and until(pg, lambda: receipt(pg) == [KEPT] and lined(pg) == [MORE]) and [[x['text'], x['mode']] for x in said_to(MAC)[n:]] == [[MORE, 'steer']] and sign(pg) == '停着等你', [stands, listed(pg, MAC), no_stop(pg), receipt(pg), lined(pg), said_to(MAC)[n:], sign(pg)])
    ctl(say=[ID[MAC], 'it', '好，跳过。']); report(pg, MAC, 'idle', **FREE); until(pg, lambda: lined(pg) == [])
    check('没有脚本错误，没有往外面去的请求', not pg.errors and outside == [], [pg.errors, outside]); pg.context.close()

    # —— 两档桌面视口 ——
    CALM = "() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity)"
    WIDE = "() => [...document.querySelectorAll('.wm-main, .wm-ss-chat, [data-composer-card], .wm-ss-say, .wm-ss-peer')].every((e) => e.scrollWidth <= e.clientWidth)"
    SEEN = "(e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }"
    look = lambda pg: box(pg).fill('先放着。') or [pg.evaluate(SMALL, '[data-testid=session-window]')[:5], pale_in_both(pg, '[data-testid=session-window]')[:5], pg.evaluate(WIDE)]
    FILE = 'D:\\合成\\巡检\\核对结果.md'; ctl(files={FILE: {'text': '# 核对结果'}})
    for w, h in [(1366, 768), (1093, 614)]:
        pg = page(cfg['owner'], w, h); ctl(ahead=0, row=['甲', ID[MAC], {'mute': None, 'why': None, 'waiting': [], 'cannot': None, 'state': 'idle', 'can': ['read']}], live=[ID[MAC], None], heard=True); pg.goto(M + '/sessions?s=' + urllib.parse.quote(ID[PI])); said(pg).first.wait_for()
        report(pg, PI, can=['read', 'say', 'steer', 'queue', 'stop']); until(pg, lambda: how(pg).count() == halt(pg).count() == 1 and pg.evaluate(CALM)); one = look(pg); seen = [e.evaluate(SEEN) for e in (how(pg), halt(pg), out(pg))]
        at(pg, WIN, can=['read', 'say', 'steer'], cannot={'stop': 'no-entry'}); until(pg, lambda: when(pg) == [STEP] and pg.evaluate(CALM)); two = look(pg); seen += [e.evaluate(SEEN) for e in (T(pg, 'session-when'), pg.locator('.wm-ss-peer'), out(pg))]
        check(f'{w}×{h}：挑先后的、停下的、几时读到的、当成谁说的，都整个看得见，点得中，不横着滚，浅色深色都看得清', one == two == [[], [], True] and all(seen), [one, two, seen])
        ctl(halts=[[200, {}, 700]]); at(pg, PI); until(pg, lambda: halt(pg).count() == 1); wide = halt(pg).bounding_box()['x'] + halt(pg).bounding_box()['width']; ask(pg); until(pg, lambda: halt(pg).inner_text() == '正在停', 600); spot = halt(pg).bounding_box(); moved = abs(spot['x'] + spot['width'] - wide); until(pg, lambda: halt(pg).count() == 0)
        check(f'{w}×{h}：写着「正在停」的时候，按钮还在原来那里', moved < 2 and spot['height'] >= 32, [moved, spot])
        ctl(say=[ID[MAC], 'it', f'核完了，在 `{FILE}` 里。']); at(pg, MAC, can=['read', 'say', 'steer', 'files'], cannot={'stop': 'no-entry'}); link = pg.locator('[data-chat-flow] button', has_text='核对结果.md').last; until(pg, lambda: link.count() == 1); link.click(); T(pg, 'file-pane').wait_for(); until(pg, lambda: when(pg) == [STEP] and pg.evaluate(CALM)); three = look(pg); seen = [e.evaluate(SEEN) for e in (T(pg, 'session-when'), T(pg, 'session-no-stop'), out(pg))]
        check(f'{w}×{h}：旁边开着文件，几时读到、要停去哪停也整个看得见', three == [[], [], True] and all(seen), [three, seen])
        T(pg, 'file-close').click(); popped(pg); until(pg, lambda: no_stop(pg) == [AT_BOX] and asks_for(pg) and pg.evaluate(CALM)); four = look(pg); seen = [e.evaluate(SEEN) for e in (T(pg, 'session-waiting'), how(pg), T(pg, 'session-no-stop'), out(pg))]; whole = listed(pg, MAC)[3:5]
        if SHOT: pg.screenshot(path=f'{SHOT}/box-{w}.png')
        check(f'{w}×{h}：窗口里弹着框，去哪点、话几时送进去都整个看得见，点得中，不横着滚，浅色深色都看得清；清单上挂了多久写得全', four == [[], [], True] and all(seen) and whole == ['有个框等你点，已经 12 分钟', True], [four, seen, whole])
        # 点得中的范围在上一条量：目标那一行也摆出来时，矮的这一档对话只剩一百来像素高，滚到正中的按钮正贴着它，量出来会短一截
        popped(pg, goal={'state': 'active', 'rounds': 3, 'maxRounds': 200}); long = ['有个框等你点，已经 12 分钟 · 目标在转 3/200 轮', True]
        check(f'{w}×{h}：它的目标还在转的，挂了多久、转到第几轮，清单上一行放不下也写得全', until(pg, lambda: listed(pg, MAC)[3:5] == long), listed(pg, MAC)); report(pg, MAC, 'idle', **FREE)
        check(f'{w}×{h}：没有脚本错误，没有往外面去的请求', not pg.errors and outside == [], [pg.errors, outside]); pg.context.close()

    node = next(x for x in page(cfg['owner']).request.get(M + '/api/node-sessions').json()['nodes'] if x['url'] == JIA); n = len(stops(PI)); pg = page(cfg['person']); pg.goto(M + '/'); T(pg, 'home-summary').wait_for()
    no = pg.evaluate("(body) => fetch('/api/node-sessions/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status)", {'node': node['id'], 'session': ID[PI], 'action': 'stop', 'request_id': 'a' * 32})
    check('普通员工停不了，那台一条请求都没收到', no == 403 and len(stops(PI)) == n, [no, len(stops(PI)) - n])
    b.close()
try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nsession-steer-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
