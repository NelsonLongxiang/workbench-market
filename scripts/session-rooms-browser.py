# -*- coding: utf-8 -*-
"""「聊天室」：一间房就是网络上的一个队，名单只有网络那一份。浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-rooms-browser.py
  · 从菜单进来，头一间真房间自己打开；十位一屏摆得下，说得进话的四位在前，说不了的六位收在一起，为什么只写一遍；只为直接连着的队收在「其他」里，不和房间混着排；
  · 没点名归牵头；牵头的说不了，先给头一位说得进去的，旁边写明；
  · 说一句：原话一字不差送进那一个会话，只送一次，别的几位不叫醒；看得到已收到、在工作、回执；
  · 它问他定的：清单上、房里都写「等你定」；点一下留几秒收得回，送出去的写明答的是哪一件，看到以后要改只能再说一句；
  · 点进去单独聊：刚才在房里说的也在那儿；在那儿说的，房里收成一张，谁都看得到聊了什么；它在别处聊的不带进来；停得下它手上这一轮；
  · 那台没连上：话留着，写明接下来会怎样；撤得回来，字回到框里；连上以后这一页自己送进去，只进去一次；
  · 别的房里在等他的，页头写着，点一下到那一句；换一间，写了一半的字还在；
  · 一间都没有的写明怎么建；普通员工看不到，自己去问接口也不给；它写的链接、图片、标签不能拿来做别的事；
  · 两档桌面视口、深浅两色：放得下、点得中、看得清。ROOMS_SHOT_DIR 写了就存图。"""
import json, os, re, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M, SHOTS = cfg['base'], os.environ.get('ROOMS_SHOT_DIR', '')
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1300])
def ctl(**k): return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))
def until(pg, test, ms=12_000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())

now = lambda: round(time.time() * 1000)
SESSION, at, win = lambda n: f'session-00000000-0000-4000-8000-{n:012d}', lambda n: f'dsh/{n:08d}', lambda n: f'synthetic-window-{n}/{n:016d}'
NAMES = {71: '检修排班-三号线', 72: '备件盘点', 73: '滤芯选型对照', 74: '润滑油用量', 75: '夜班记录', 76: '交接核对'}
WINS = {1: ('line3-overhaul-office', 'claude-code', False), 2: ('parts-plan-night', 'claude-code', True), 3: ('overhaul-plan-desk', 'claude-code', False), 4: ('line3-inspection', 'claude-code', False), 5: ('drawing-room', 'antigravity', True), 6: ('spare-parts-shelf', 'codex', False)}
ROOM, NIGHT, FOUR = '三号线大修', '夜班交接', '备件四位直连'
PAIRS = [('排班找图纸', 71, 1), ('盘点找排班', 72, 3), ('选型回看', 73, 4), ('货架和盘点', 72, 6), ('用油核对', 74, 1)]
# 第一位是窗口，十位里四位是节点自己的会话
CANVAS = {'name': 'overhaul', 'label': ROOM, 'members': [win(1), win(2), win(3), win(4), win(5), at(71), at(72), win(6), at(73), at(74)]}, {'name': 'night', 'label': NIGHT, 'members': [at(75), win(3), at(76)]}, {'name': 'four', 'label': FOUR, 'members': [at(n) for n in (71, 72, 73, 74)]}
LINKS = [{'name': f'pair-{k}', 'label': label, 'members': [at(a), win(b)]} for k, (label, a, b) in enumerate(PAIRS)]
TEAMS = [{'team': win(n), 'name': name, 'harness': h, 'offline': off} for n, (name, h, off) in WINS.items()] + [{'team': at(n), 'name': name} for n, name in NAMES.items()]
def org(*canvases): ctl(org={'canvasOrg': [{'team': 'dsh/canvas/' + c['name'], **c} for c in canvases], 'sessionTeams': TEAMS if canvases else []})
def state(n, status): ctl(row=['甲', n, {'status': status, 'mtimeMs': now()}])
def answers(n, text): ctl(say=[n, 'it', text]); state(n, 'idle')
got = lambda what='prompt': [g['body'] for g in ctl()['got'] if g['path'].endswith('/' + what)]
to = lambda n: [b for b in got() if b['id'] == SESSION(n)]
# 左边那一栏里，十位都在看得见的地方
SEEN = """() => { const box = document.querySelector('[data-testid=rooms-side] .wm-ss-scroll').getBoundingClientRect(); return [...document.querySelectorAll('[data-testid=room-member], [data-testid=room-shut] > ul > li')].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0 && r.top >= box.top && r.bottom <= Math.min(box.bottom, innerHeight) + 1).length }"""

def walk(p):
    b = p.chromium.launch(); outside = []; every = []
    def page(w=1366, h=768, dark=False, who=cfg['owner'], clock=False):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        if dark: ctx.add_init_script("localStorage.setItem('wm.theme', 'dark')")
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.errors = []; pg.flying = set(); every.append(pg); pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        if clock: pg.clock.install()
        pg.on('request', lambda r: '/api/' in r.url and pg.flying.add(r)); [pg.on(end, lambda r: pg.flying.discard(r)) for end in ('requestfinished', 'requestfailed')]
        return pg
    T = lambda at_, name: at_.get_by_test_id(name)
    flat = lambda text: ' '.join(text.split())
    texts = lambda at_, name: [flat(t) for t in T(at_, name).all_inner_texts()]
    buttons = lambda at_: [flat(t) for t in at_.get_by_role('button').all_inner_texts()]
    main = lambda pg: [flat(t) for t in pg.locator('[data-testid=rooms-side] > .wm-ss-scroll > section').first.locator('[data-testid=room-row]').all_inner_texts()]
    room_row = lambda pg, name: T(pg, 'room-row').filter(has=pg.locator('b', has_text=re.compile(f'^{name}$')))
    member = lambda pg, n: T(pg, 'room-member').filter(has_text=NAMES[n])
    said = lambda pg, has: T(pg, 'room-said').filter(has_text=has).last
    trip = lambda pg, has: ' '.join(texts(said(pg, has), 'room-trip'))
    wide = lambda pg: pg.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth')
    def shot(pg, name):
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'))
    def opened(pg, query=''): pg.goto(M + '/rooms' + query); T(pg, 'room').wait_for(timeout=20_000); until(pg, lambda: T(pg, 'room-words').count() == 1 and '正在读' not in T(pg, 'room-flow').inner_text())
    def say(pg, text, n=None):
        if n: T(pg, 'room-to').filter(has_text=NAMES[n]).click()
        T(pg, 'room-words').fill(text); T(pg, 'room-send').click()
    def part(run):
        """一段没走完，记一处不过，后面的照走：一次看全哪几处不对"""
        global fail
        try: run()
        except Exception:
            fail += 1; print('  ✗', f'「{run.__doc__}」这一段没走完'); traceback.print_exc()
            for k, open_ in enumerate(x for x in every if not x.is_closed()): shot(open_, f'broken-{run.__name__}-{k}')

    for n, name in NAMES.items(): ctl(addRow=['甲', {'id': SESSION(n), 'name': name, 'team': at(n), 'joined': True, 'live': True, 'archived': False, 'status': 'idle', 'mtimeMs': now() - (n - 70) * 600_000}])
    org(*CANVAS, *LINKS)
    pg = page(); ASK = '单子列好了，一共 14 样，3 样库里没有。\n\n两家都能供，差在交期：甲家 6 天、贵 8%，乙家 12 天。\n\n选哪家？回「按推荐」就选甲家，回「选乙家」就选便宜的。'

    @part
    def opens():
        '从菜单进来'
        pg.goto(M + '/'); side = T(pg, 'wm-side'); side.wait_for(); menu = [flat(t) for t in side.locator('a').all_inner_texts()]
        side.locator('a[href="/rooms"]').click(); T(pg, 'room').wait_for(timeout=20_000); until(pg, lambda: T(pg, 'room-member').count() == 4 and '还没说过话' in T(pg, 'room-flow').inner_text()); shot(pg, 'open-1366')
        others = T(pg, 'rooms-others')
        check('菜单里「聊天室」紧挨在「会话」下面；点开，头一间真房间自己打开', menu.index('聊天室') == menu.index('会话') + 1 and T(pg, 'room').locator('h2').inner_text() == ROOM and [t.split()[0] for t in main(pg)] == [ROOM, NIGHT], [menu, main(pg)])
        check('只有两位的、名字里写明直连的，收在「其他」里，先合着，写着几个', others.get_attribute('open') is None and flat(others.locator('summary').inner_text()) == '其他 6 只为说得上话，直接连着的' and [flat(t) for t in others.locator('[data-testid=room-row] b').all_text_contents()] == [FOUR, *[x[0] for x in PAIRS]], flat(others.inner_text()))
        shut = flat(T(pg, 'room-shut').inner_text()) if T(pg, 'room-shut').count() == 1 else ''
        check('十位都列着：说得进话的四位在前，能点；六个窗口收在一起，为什么只写一遍，写明牵头的是谁、哪两个不在线', [flat(t) for t in pg.locator('[data-testid=room-member] b').all_inner_texts()] == [NAMES[n] for n in (71, 72, 73, 74)] and shut.startswith('另 6 位先说不了：还没报上来是哪个会话，那台换上新版就能说。') and all(name in shut for name, *_ in WINS.values()) and WINS[1][0] + ' 牵头' in re.sub(r'[· ]+', ' ', shut) and shut.count('不在线') == 2, [texts(pg, 'room-member'), shut])
        picks = [(flat(x.inner_text()), x.get_attribute('aria-checked')) for x in T(pg, 'room-to').all()]
        check('没点名的先给头一位说得进去的，旁边写着牵头的那位先说不了；只有这四位能选', picks == [(NAMES[71], 'true'), *[(NAMES[n], 'false') for n in (72, 73, 74)]] and '牵头的那位先说不了' in T(pg, 'room').inner_text() and not T(pg, 'room-send').is_enabled(), picks)
        check('写明他们互相说的还看不到、哪台给不出名单；房里没说过话的写着怎么用', texts(pg, 'room-ledger') == ['他们互相说的话还看不到：那台换上新版，这里自己就有。'] and len(texts(pg, 'rooms-silent')) == 1 and '那台的版本还给不出队的名单' in texts(pg, 'rooms-silent')[0] and '在下面说一句' in T(pg, 'room-flow').inner_text(), [texts(pg, 'room-ledger'), texts(pg, 'rooms-silent')])

    SAY = '把三号线这次要换的件列成一张单，\n写明哪几样库里没有。'
    @part
    def speaks():
        '说一句，走到回执'
        say(pg, SAY); went = until(pg, lambda: len(to(71)) == 1); one = to(71)[0]; here = until(pg, lambda: '已收到' in trip(pg, '写明哪几样') and '已收到 ' in trip(pg, '写明哪几样')); row = said(pg, '写明哪几样')
        check('说一句：原话一字不差，只送进这一个会话、只送一次，算他本人说的；框空了，房里马上有这一句', went and here and one['text'] == SAY and one['speaker']['kind'] == 'owner' and len(got()) == 1 and T(pg, 'room-words').input_value() == '' and row.get_attribute('data-said') == one['request_id'] and '说给 ' + NAMES[71] in flat(row.inner_text()), [one, flat(row.inner_text()), len(got())])
        state(71, 'running'); works = until(pg, lambda: '在工作' in trip(pg, '写明哪几样') and pg.locator('[data-testid=room-trip] [data-on=now]').count() == 1 and '在干活' in flat(member(pg, 71).inner_text()) and '1 个在干活' in main(pg)[0]); there = buttons(row); shot(pg, 'working-1366')
        check('它在做：那一句写着在工作几分钟、点得进去单独聊；名单、房间清单上也写着', works and there == ['点进去看，单独聊'], [trip(pg, '写明哪几样'), there, main(pg)])
        answers(71, ASK); back = until(pg, lambda: T(pg, 'room-said').count() == 2 and '回执' in trip(pg, '写明哪几样') and T(pg, 'room-ask').count() == 1); reply = said(pg, '单子列好了'); head = flat(reply.locator('.wm-rm-who').inner_text()); steps = trip(pg, '写明哪几样')
        check('做完了：它的收尾写着回执、回的是哪一句；他那一句写着几时收到、干了多久、几时收的尾', back and head.startswith(f'{NAMES[71]} 回执 回「把三号线这次要换的件列成一张单') and re.match(r'已收到 \d\d:\d\d 干了 不到 1 分钟 回执 \d\d:\d\d$', steps) is not None, [head, steps])
        check('回的是哪一句点得到；它写的分段照样分段', reply.locator('.wm-rm-re').count() == 1 and reply.locator('.wm-rm-words p').count() == 3, flat(reply.inner_text()))

    @part
    def settles():
        '它问他定的'
        ask = T(pg, 'room-ask'); n = len(got()); until(pg, lambda: '等你定 1 件' in main(pg)[0])
        check('它问了要他定的：清单上、页头、那一句下面都写「等你定」，它写明的两个回答各是一个按钮', '等你定 1 件' in main(pg)[0] and texts(pg, 'room-waits') == ['等你定 1 件'] and flat(ask.inner_text()).startswith('等你定') and texts(ask, 'room-reply') == ['按推荐', '选乙家'], [main(pg), texts(pg, 'room-waits'), flat(ask.inner_text())]); shot(pg, 'ask-1366')
        check('接着打的字算回这一件：旁边写着，不算的点一下去掉', '回「选哪家？' in flat(T(pg, 'room-about').inner_text()) and buttons(T(pg, 'room-about')) == ['不回这句'], texts(pg, 'room-about'))
        T(ask, 'room-reply').first.click(); held = until(pg, lambda: '几秒后送出去' in ask.inner_text()), flat(ask.inner_text()), len(got()); shot(pg, 'settled-1366')
        T(ask, 'room-undo').click(); undone = until(pg, lambda: texts(ask, 'room-reply') == ['按推荐', '选乙家']); pg.wait_for_timeout(5_600)
        check('点了回答：先写「定了」，留几秒收得回；收回来的一个字都没送出去，还等着他定', held[0] and held[1].startswith('定了') and '按推荐' in held[1] and held[2] == n and undone and len(got()) == n and texts(pg, 'room-waits') == ['等你定 1 件'], [held, n, len(got())])
        T(ask, 'room-reply').first.click(); pg.wait_for_timeout(300); went = until(pg, lambda: len(got()) == n + 1); body = to(71)[-1]; inside = until(pg, lambda: T(ask, 'room-again').count() == 1 and T(pg, 'room-waits').count() == 0 and '等你定' not in main(pg)[0]); shot(pg, 'sent-1366')
        check('再点一次，过几秒送出去一句，写明答的是哪一件；它看到了的收不回，改主意只能再说一句；哪里都不再写等他', went and body['text'].endswith('按推荐') and '选哪家' in body['text'] and body['speaker']['kind'] == 'owner' and inside and T(ask, 'room-undo').count() == 0, [body, flat(ask.inner_text()), main(pg)])
        answers(71, '那就定甲家，单子照这个出。'); until(pg, lambda: T(pg, 'room-said').filter(has_text='单子照这个出').count() == 1)
        T(ask, 'room-again').click(); again = flat(T(pg, 'room-about').inner_text()), [flat(t) for t in pg.locator('.wm-rm-ready button').all_inner_texts()]; pg.locator('.wm-rm-ready button').first.click(); words = T(pg, 'room-words').input_value(); T(pg, 'room-about').get_by_role('button').click(); T(pg, 'room-words').fill('')
        check('改主意：没选的那一样放在手边，点一下整句进框里，他看过再发', again[0].startswith('回「选哪家？') and again[1] == ['改主意了，选乙家'] and words.endswith('改主意了，选乙家') and '选哪家' in words, [again, words])

    @part
    def talks():
        '点进去单独聊'
        member(pg, 71).get_by_role('button').click(); pane = T(pg, 'room-talk'); pane.wait_for(); pane.locator('[data-chat-flow-kind=assistant-step]').first.wait_for(); before = flat(pane.inner_text()); pg.wait_for_timeout(500); shot(pg, 'talk-1366')
        check('点一位，右边开出单独聊的一栏：刚才在房里说的都在那儿；写明房里的人都看得到、别处聊的不带进来；那个会话的页面点得过去', '写明哪几样库里没有' in before and '单子照这个出' in before and '这里说的，房里的人都看得到。它在别处聊的，不带进来，要看到 它的会话页。' in before and 'with=' in pg.url and pane.get_by_role('link', name='它的会话页').get_attribute('href').startswith('/sessions?'), [before, pg.url])
        n = len(got()); box = pane.locator('[data-composer-input]').first; box.click(); box.fill('甲家的交期写进单子里。'); pane.locator('[data-composer-card] [aria-label*=发送]:visible').click(); went = until(pg, lambda: len(got()) == n + 1); card = T(pg, 'room-aside'); listed = until(pg, lambda: card.count() == 1)
        answers(71, '写进去了，在第三列。'); reply = until(pg, lambda: '写进去了，在第三列。' in pane.inner_text() and '· 2 句 ·' in flat(card.inner_text())); shot(pg, 'talked-1366')
        check('在那儿说的一句送进那个会话，它的回答两边都有；房里收成一张，写着和谁、几句', went and to(71)[-1]['text'] == '甲家的交期写进单子里。' and listed and reply and f'和 {NAMES[71]} · 2 句' in flat(card.inner_text()) and pg.locator('[data-testid=room-flow] > [data-testid=room-said]').filter(has_text='甲家的交期').count() == 0, [to(71)[-1], flat(card.inner_text())])
        T(card, 'room-aside-open').click(); whole = [flat(t) for t in card.locator('li').all_inner_texts()]; T(card, 'room-aside-open').click()
        check('点开看得到聊了什么，一句不落', len(whole) == 2 and '甲家的交期写进单子里。' in whole[0] and '写进去了，在第三列。' in whole[1], whole)
        ctl(say=[71, 'they', '别处说的：先把去年的旧单归档。']); answers(71, '旧单归档好了。'); pg.wait_for_timeout(7_000)
        check('它在别处聊的，不带进这间房', '归档' not in T(pg, 'room').inner_text() and '归档' not in pane.inner_text(), [flat(pane.inner_text())[-200:]])
        pg.reload(); T(pg, 'room-talk').wait_for(timeout=20_000); kept = until(pg, lambda: '写进去了，在第三列。' in T(pg, 'room-talk').inner_text()); T(pg, 'room-back').click(); gone = until(pg, lambda: T(pg, 'room-talk').count() == 0 and 'with=' not in pg.url)
        check('刷新以后这一栏还开着、话还在；回到房间就关上', kept and gone, [kept, pg.url])

    @part
    def stops():
        '停下它手上这一轮'
        say(pg, '把标签按货架重排一遍。', 72); until(pg, lambda: len(to(72)) == 1); state(72, 'running'); until(pg, lambda: '在工作' in trip(pg, '按货架重排'))
        T(said(pg, '按货架重排'), 'room-do-talk').click(); T(pg, 'room-stop').click(); stop = until(pg, lambda: [x['id'] for x in got('stop')] == [SESSION(72)]); state(72, 'idle'); over = until(pg, lambda: '没做完' in trip(pg, '按货架重排') and T(pg, 'room-stop').count() == 0, 20_000)
        check('从那一句点进去，停得下它：那台收到一次，这一句写着没做完、被停下了', stop and over and '被停下了' in trip(pg, '按货架重排'), [got('stop'), trip(pg, '按货架重排')]); T(pg, 'room-back').click()

    @part
    def offline():
        '那台没连上'
        one = page(clock=True); opened(one); ctl(down='甲'); W1, W2 = '库里没有的那 3 样先记下来。', '先问两家有没有现货。'
        say(one, W1, 73); lost = until(one, lambda: '还没送到：那台电脑没连上。' in trip(one, W1)); told = trip(one, W1), buttons(said(one, W1)); shot(one, 'down-1366')
        check('那台没连上：话留着，写明连上以后自己送进去、不用再说一遍，撤得回', lost and '有一个市场的页面开着，就自己送进去，不用再说一遍。' in told[0] and told[1] == ['撤回'], told)
        T(said(one, W1), 'room-do-back').click(); back = until(one, lambda: T(one, 'room-words').input_value() == W1 and T(one, 'room-said').filter(has_text=W1).count() == 0); chosen = T(one, 'room-to').filter(has_text=NAMES[73]).get_attribute('aria-checked')
        check('撤回来：字回到框里，还是说给那一位', back and chosen == 'true', [T(one, 'room-words').input_value(), chosen])
        T(one, 'room-words').fill(W2); T(one, 'room-send').click(); until(one, lambda: '还没送到' in trip(one, W2)); number = said(one, W2).get_attribute('data-said'); ctl(up='甲'); had = len([x for x in to(73) if x['text'] == W2])
        for _ in range(8):
            one.clock.fast_forward(31_000); one.wait_for_timeout(700)
            if '已收到 ' in trip(one, W2): break
        tries = [x['request_id'] for x in to(73) if x['text'] == W2]; log = one.evaluate("""async (s) => { const all = []; for (const { id, paired } of (await (await fetch('/api/node-sessions')).json()).nodes) if (paired) { const r = await fetch(`/api/node-sessions/messages?node=${id}&session=${s}&limit=100`); if (r.ok) all.push(...(await r.json()).events) } return all.map((e) => JSON.stringify(e)) }""", SESSION(73))
        check('那台连上了：这一页自己把它送进去，用的还是那个编号，那个会话里只有一句；撤回的那一句没有进去', '已收到 ' in trip(one, W2) and set(tries) == {number} and len(tries) > had and sum(W2 in e for e in log) == 1 and sum(W1 in e for e in log) == 0, [trip(one, W2), number, tries, had, [e[:200] for e in log if W1 in e or W2 in e]]); one.context.close()

    @part
    def between():
        '几间房之间'
        answers(73, '两家都有现货。\n\n先问价，还是先定？回「先问价」或「先定」。'); until(pg, lambda: '等你定 1 件' in main(pg)[0], 20_000); room_row(pg, NIGHT).click(); until(pg, lambda: T(pg, 'room').locator('h2').inner_text() == NIGHT); T(pg, 'room-words').fill('今晚谁值'); chip = until(pg, lambda: texts(pg, 'rooms-many') == [f'{ROOM}：等你定 1 件']); shot(pg, 'night-1366')
        T(pg, 'rooms-many').get_by_role('button').click(); seen = until(pg, lambda: pg.locator('.looked').count() == 1 and '先问价，还是先定' in pg.locator('.looked').inner_text()) and pg.locator('.looked').evaluate("(e) => { const a = e.getBoundingClientRect(), b = e.closest('[data-testid=room-flow]').getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1 }")
        check('看着别的房，这一间在等他的写在页头；点一下到这一间，那一句就在眼前', chip and seen, [texts(pg, 'rooms-many'), seen])
        room_row(pg, NIGHT).click(); kept = until(pg, lambda: T(pg, 'room').locator('h2').inner_text() == NIGHT and T(pg, 'room-words').input_value() == '今晚谁值')
        pg.locator('[data-testid=wm-side] a[href="/"]').filter(has_text='全景').click(); T(pg, 'home-summary').wait_for(); pg.locator('[data-testid=wm-side] a[href="/rooms"]').click(); T(pg, 'room').wait_for(); room_row(pg, NIGHT).click(); still = until(pg, lambda: T(pg, 'room-words').input_value() == '今晚谁值'); T(pg, 'room-words').fill('')
        check('换一间、换一页再回来，写了一半的字还在', kept and still, [kept, still])
        T(pg, 'rooms-others').locator('summary').click(); room_row(pg, FOUR).click(); link = until(pg, lambda: T(pg, 'room').locator('h2').inner_text() == FOUR and T(pg, 'room-member').count() == 4); pg.wait_for_timeout(300)
        check('「其他」里的也点得进去说话，开着的这一行看得见；四位都说得进话', link and T(pg, 'room-shut').count() == 0 and room_row(pg, FOUR).is_visible() and room_row(pg, FOUR).get_attribute('aria-current') == 'true', [link, main(pg)])

    @part
    def plain():
        '它写的不当真'
        opened(pg); ctl(say=[71, 'they', '无关的一句']); say(pg, '把图纸的地址给我。', 74); until(pg, lambda: len(to(74)) == 1); answers(74, '在[这里](javascript:alert(1))，也在[那里](https://far.synthetic.invalid/x)。<img src="https://far.synthetic.invalid/y.png" onerror="alert(1)">\n\n![图](https://far.synthetic.invalid/z.png)'); there = until(pg, lambda: T(pg, 'room-said').filter(has_text='也在').count() == 1); it = said(pg, '也在').locator('.wm-rm-words')
        links = it.locator('a').evaluate_all('(all) => all.map((a) => [a.textContent, a.href, a.target, a.rel])')
        check('它写的：能跑的链接只剩字，网址点了另开一页、不带来历；图片不去取，标签不画', there and links == [['那里', 'https://far.synthetic.invalid/x', '_blank', 'noopener noreferrer']] and it.locator('img').count() == 0 and '在这里，也在那里' in flat(it.inner_text()) and outside == [], [it.inner_html()[:600], outside])

    @part
    def fits():
        '放得下、点得中、看得清'
        for w, h, dark in ((1366, 768, False), (1093, 614, False), (1093, 614, True)):
            one = page(w, h, dark); opened(one); until(one, lambda: T(one, 'room-member').count() == 4); one.wait_for_timeout(400); size = f'{w}×{h}{"深色" if dark else ""}'; seen = one.evaluate(SEEN); shot(one, f'room-{w}{"-dark" if dark else ""}')
            check(f'{size}：两间房、负责人、十位，一屏都看得到；不横滚，按钮都点得中', seen == 10 and wide(one) <= 0 and one.evaluate(SMALL, '.wm-rm') == [], [seen, wide(one), one.evaluate(SMALL, '.wm-rm')])
            if not dark: check(f'{size}：深浅两色都看得清', pale_in_both(one, '.wm-rm') == [], pale_in_both(one, '.wm-rm'))
            member(one, 71).get_by_role('button').click(); T(one, 'room-talk').locator('[data-chat-flow-kind=assistant-step]').first.wait_for(); one.wait_for_timeout(600); shot(one, f'both-{w}{"-dark" if dark else ""}')
            box = one.evaluate("""() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), head = r('[data-testid=room-talk] .wm-ss-head'), back = r('[data-testid=room-back]'), flow = r('[data-testid=room-flow]'); return { head: Math.round(head.height), right: Math.round(head.right - back.right), flow: Math.round(flow.height), name: [document.querySelector('[data-testid=room-talk] h2')].map((e) => e.scrollWidth - e.clientWidth)[0] } }""")
            check(f'{size}：开着单独聊，两栏都放得下；「回到房间」在右上角，名字写得全，房里还看得到几行', wide(one) <= 0 and one.evaluate(SMALL, '.wm-rm') == [] and box['head'] <= 64 and box['right'] <= 20 and box['name'] <= 0 and box['flow'] >= 180, [box, wide(one), one.evaluate(SMALL, '.wm-rm')])
            if not dark: check(f'{size}：单独聊的一栏深浅两色都看得清', pale_in_both(one, '[data-testid=room-talk]') == [], pale_in_both(one, '[data-testid=room-talk]'))
            one.context.close()

    @part
    def empty():
        '一间都没有'
        org(*LINKS); one = page(1093, 614)
        for _ in range(8):
            one.goto(M + '/rooms'); until(one, lambda: T(one, 'rooms-none').count() == 1 and '还没有队' in T(one, 'rooms-none').inner_text(), 4_000)
            if T(one, 'rooms-none').count(): break
        how = flat(T(one, 'rooms-none').inner_text()); canvas = T(one, 'rooms-none').get_by_role('link').evaluate_all('(all) => all.map((a) => [a.getAttribute("href"), a.target, a.rel])'); shot(one, 'none-1093')
        check('一间都没有：写明一间房是什么、到哪台的画布上去建，按钮打开那台的画布；直接连着的几个在左边', '一间房就是网络上的一个队' in how and '左边「其他」里的 5 个是直接连着的' in how and [cfg['sites']['甲'] + '/__dsh_a2a_nexus/', '_blank', 'noopener noreferrer'] in canvas and one.evaluate(SMALL, '.wm-rm') == [] and wide(one) <= 0, [how, canvas]); one.context.close(); org(*CANVAS, *LINKS)

    @part
    def person():
        '普通员工'
        one = page(who=cfg['person']); one.goto(M + '/'); T(one, 'home-summary').wait_for(); menu = one.locator('[data-testid=wm-side] a[href="/rooms"]').count(); one.goto(M + '/rooms'); until(one, lambda: T(one, 'rooms-problem').count() == 1); shot(one, 'person-1366')
        asked = one.evaluate("""async (n) => { const post = (body) => fetch('/api/node-sessions/rooms/says', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status); return [await fetch('/api/node-sessions/rooms?node=' + n).then((r) => r.status), await fetch(`/api/node-sessions/rooms/says?node=${n}&team=overhaul`).then((r) => r.status), await post({ node: n, team: 'overhaul', action: 'say', to: 'dsh/00000071', text: '好', request_id: 'a'.repeat(32), own: true })] }""", pg.evaluate("fetch('/api/node-sessions').then((r) => r.json()).then((d) => d.nodes.find((n) => n.paired).id)"))
        check('普通员工：菜单里没有，地址打开也只写着不给看，一间房、一位都不露；自己去问接口，读和说都不给', menu == 0 and T(one, 'room-row').count() == 0 and T(one, 'room').count() == 0 and not any(x in one.inner_text('body') for x in (ROOM, NIGHT, NAMES[71])) and asked == [403, 403, 403], [menu, texts(one, 'rooms-problem'), asked]); one.context.close()

    check('别处的地址一次也没去连，页面没有出错', outside == [] and all(x.errors == [] for x in every), [outside[:3], [x.errors[:2] for x in every if x.errors]])
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception: fail += 1; traceback.print_exc()
print(f'\nsession-rooms-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
