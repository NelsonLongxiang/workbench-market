# -*- coding: utf-8 -*-
"""「聊天室」：一间房就是网络上的一个队，名单只有网络那一份。浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-rooms-browser.py
  · 从菜单进来，头一间真房间自己打开；十位一屏摆得下，说得进话的四位在前，说不了的六位收在一起，为什么只写一遍；只为直接连着的队收在「其他」里，不和房间混着排；
  · 名字开头大家都一样的那一截不写，留下看得出是谁的；全名悬停就有；
  · 右边是选中那一位的真实会话，和「会话」页打开它是同一块：别处说的、它正在做的步骤都在，自己往下走；会话页上点得了的这里都点得了；藏着的那几位不去读；
  · 右边直接跟它说、撤回、停下、答它的选择题、换模型、点开它写着的文件，都不离开这一页；两个框没发完的字各存各的；
  · 点左边一位、点「说给」那排，右边跟着换成它；往上翻着看的，来了新的不拉回底下，换了人再回来还在原处；
  · 框里写了一半换了人：字留着，写明是写给谁的、现在会发给谁，点一下换回去；
  · 房里一句话点「看它怎么做的」，右边翻到那一轮、步骤展开、亮一下，以后不再拉他；很早以前的，自己往前读着找；
  · 那台换上新版、窗口报上来自己是哪个会话的：不用谁动手就看得到、说得了；排着的那句右边看得到，在那里撤得回来，房里那一句跟着收掉；
  · 右边那一栏收得起、拖得宽，刷新以后还是那样；窄的屏幕两个页签换着看；还看不到会话的，写明为什么；它停在题上，就在右边答；
  · 说一句：原话一字不差送进那一个会话，只送一次，别的几位不叫醒；看得到已收到、在工作、回执；
  · 它问他定的：清单上、房里都写「等你定」；点一下留几秒收得回，送出去的写明答的是哪一件，看到以后要改只能再说一句；
  · 它在别处聊的，不进房里的话；在右边停下它，房里那一句写着没做完；以前单独聊过的，照旧收成一张；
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
NAMES = {71: '滨海车间--巡检组--夜班点检--排班', 72: '滨海车间--仓库--备件盘点', 73: '滨海车间--巡检组--滤芯对照', 74: '滨海车间--仓库--润滑油用量', 75: '夜班记录', 76: '交接核对'}
SHORT = {71: '夜班点检--排班', 72: '备件盘点', 73: '滤芯对照', 74: '润滑油用量', 75: '夜班记录', 76: '交接核对'}   # 房里写的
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
def steps(n, *jobs):
    for k, job in enumerate(jobs): key = f'room-{n}-{now()}-{k}'; ctl(say=[n, 'it', '', {'calls': [[key, 'run_code', {'description': job, 'code': 'return check()'}]]}]); ctl(say=[n, 'back', key, '对得上'])
got = lambda what='prompt': [g['body'] for g in ctl()['got'] if g['path'].endswith('/' + what)]
to = lambda n: [b for b in got() if b['id'] == SESSION(n)]
# 右边露着的那个窗口：顶上露着的是哪一条、它离顶边多高、下面还有多长没看到
WHERE = """() => { const b = document.querySelector('.wm-rm-window[data-on] [data-conversation-scroll]'), top = b.getBoundingClientRect().top, row = [...b.querySelectorAll('[data-chat-node-key]')].find((e) => e.getClientRects().length && e.getBoundingClientRect().bottom > top + 40); return [row.dataset.chatNodeKey, Math.round(row.getBoundingClientRect().top - top), Math.round(b.scrollHeight - b.scrollTop - b.clientHeight)] }"""
ROWS = "(all) => all.filter((e) => e.getClientRects().length).map((e) => [e.dataset.chatNodeKey, e.innerText.replace(/\\s+/g, ' ').trim()])"
# 左边那一栏里，十位都在看得见的地方
SEEN = """() => { const box = document.querySelector('[data-testid=rooms-side] .wm-ss-scroll').getBoundingClientRect(); return [...document.querySelectorAll('[data-testid=room-member], [data-testid=room-shut] > ul > li')].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0 && r.top >= box.top && r.bottom <= Math.min(box.bottom, innerHeight) + 1).length }"""

def walk(p):
    b = p.chromium.launch(); outside = []; every = []
    def page(w=1366, h=768, dark=False, who=cfg['owner'], clock=False):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        if dark: ctx.add_init_script("localStorage.setItem('wm.theme', 'dark')")
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.errors = []; pg.flying = set(); pg.read = []; every.append(pg); pg.on('request', lambda r: '/node-sessions/messages?' in r.url and pg.read.append(urllib.parse.parse_qs(urllib.parse.urlparse(r.url).query)['session'][0])); pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        if clock: pg.clock.install()
        pg.on('request', lambda r: '/api/' in r.url and pg.flying.add(r)); [pg.on(end, lambda r: pg.flying.discard(r)) for end in ('requestfinished', 'requestfailed')]
        return pg
    T = lambda at_, name: at_.get_by_test_id(name)
    flat = lambda text: ' '.join(text.split())
    texts = lambda at_, name: [flat(t) for t in T(at_, name).all_inner_texts()]
    buttons = lambda at_: [flat(t) for t in at_.get_by_role('button').all_inner_texts()]
    main = lambda pg: [flat(t) for t in pg.locator('[data-testid=rooms-side] > .wm-ss-scroll > section').first.locator('[data-testid=room-row]').all_inner_texts()]
    room_row = lambda pg, name: T(pg, 'room-row').filter(has=pg.locator('b', has_text=re.compile(f'^{name}$')))
    member = lambda pg, n: T(pg, 'room-member').filter(has_text=SHORT[n])
    chip = lambda pg, n: T(pg, 'room-to').filter(has_text=SHORT[n])
    chosen = lambda pg: [k for k in SHORT if chip(pg, k).count() and chip(pg, k).get_attribute('aria-checked') == 'true']
    session = lambda pg: T(pg, 'room-session')
    whose = lambda pg: session(pg).locator('.wm-rm-window[data-on] h2').inner_text()
    pane = lambda pg: session(pg).locator('.wm-rm-window[data-on]')
    words = lambda pg: pane(pg).locator('[data-composer-input]')
    def write(pg, text): words(pg).click(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.press('Backspace'); pg.wait_for_timeout(100); words(pg).fill(text); pg.wait_for_timeout(150)
    send = lambda pg: pane(pg).locator('[data-composer-card] [aria-label*=发送]:visible').click()
    toasts = lambda pg: ' '.join(pg.locator('.ant-message-notice').all_inner_texts())
    rows = lambda pg: pg.locator('[data-testid=session-conversation]:visible [data-chat-node-key]').evaluate_all(ROWS)
    def see(pg, n): member(pg, n).get_by_role('button').click(); return until(pg, lambda: whose(pg) == SHORT[n] and len(rows(pg)) > 0)
    def where(pg):
        was = pg.evaluate(WHERE)
        for _ in range(40):
            pg.wait_for_timeout(100); at_ = pg.evaluate(WHERE)
            if at_ == was: break
            was = at_
        return was
    # 只数房里这几位的：清单在后台看别的会话停在哪，和右边无关
    ours = lambda pg: [x for x in pg.read if x in {SESSION(n) for n in NAMES}]
    def wheel(pg, by): box = pg.locator('.wm-rm-window[data-on]').bounding_box(); pg.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2); pg.mouse.wheel(0, by); return where(pg)
    said = lambda pg, has: T(pg, 'room-said').filter(has_text=has).last
    trip = lambda pg, has: ' '.join(texts(said(pg, has), 'room-trip'))
    wide = lambda pg: pg.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth')
    def shot(pg, name):
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'))
    def opened(pg, query=''): pg.goto(M + '/rooms' + query); T(pg, 'room').wait_for(timeout=20_000); until(pg, lambda: T(pg, 'room-words').count() == 1 and '正在读' not in T(pg, 'room-flow').inner_text())
    def say(pg, text, n=None):
        if n: chip(pg, n).click()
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
    ctl(say=[71, 'they', '先把去年的旧单归档。']); steps(71, '翻出去年的旧单'); ctl(say=[71, 'it', '旧单归档好了，一共 86 张。'])
    for k in range(1, 15): ctl(say=[72, 'they', f'第 {k} 排的呢？']); ctl(say=[72, 'it', f'第 {k} 排核过了，和单子对得上。这一排一共 {6 + k} 样，有 {k % 3} 样换了位置，单子上已经改好。'])
    pg = page(); ASK = '单子列好了，一共 14 样，3 样库里没有。\n\n两家都能供，差在交期：甲家 6 天、贵 8%，乙家 12 天。\n\n选哪家？回「按推荐」就选甲家，回「选乙家」就选便宜的。'

    @part
    def later():
        '那台换上新版，窗口报上来自己是哪个会话'
        name = WINS[6][0]; seat = lambda id_, called, harness, **more: {'handle': id_, 'name': called, 'harness': harness, 'joined': True, 'live': True, **more}
        shelf = 'codex:0c0de0c0-5e1f-4a11-9a11-00000000c0de'; ctl(allow=True, addRow=['甲', {'id': shelf, 'name': name, 'harness': 'codex', 'machine': {'id': 'm-shelf', 'name': '合成货架电脑', 'seenAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}, 'state': 'working', 'can': ['read', 'say', 'steer', 'queue', 'stop', 'recall'], 'mtimeMs': now()}],
            teams=[{'name': 'shelves', 'team': 'dsh/canvas/shelves', 'label': '货架换新', 'members': [seat(win(6), name, 'codex', session=shelf), seat(win(1), WINS[1][0], 'claude-code'), seat(at(75), NAMES[75], 'dsh', session=SESSION(75))]}])
        one = page(); opened(one); sees = until(one, lambda: whose(one) == name and len(rows(one)) > 0, 20_000); left = flat(T(one, 'room-shut').inner_text())
        check('那台给得出名单、窗口报上了自己是哪个会话的：不用谁动手就说得了，右边就是它的会话；还没报上来的照旧写着为什么', sees and '一切正常，已就绪。' in session(one).inner_text() and left.startswith('另 1 位先说不了：那台换上新版就能说。') and WINS[1][0] in left and [flat(t) for t in one.locator('[data-testid=room-to]').all_inner_texts()] == [f'{name} 牵头', NAMES[75]], [whose(one), left, texts(one, 'room-to')])
        T(one, 'room-words').fill('第 4 层也点一遍。'); T(one, 'room-send').click(); dock = session(one).locator('[data-queue-dock]'); waits = until(one, lambda: dock.count() == 1 and '第 4 层也点一遍。' in dock.inner_text(), 20_000); shot(one, 'queued-1366')
        check('它忙着，那句还没看到：右边看得到排着的是哪一句，撤得回；房里那一句写着它做完手上这一步就看到', waits and T(dock, 'seat-conversation-recall').count() == 1 and '做完手上这一步就看到' in flat(said(one, '第 4 层也点一遍').inner_text()), [flat(dock.inner_text()) if dock.count() else '', dock.get_by_role('button').count(), flat(said(one, '第 4 层也点一遍').inner_text())])
        ctl(say=[shelf, 'back', 'shelf-1', '点到第 3 层']); went = until(one, lambda: dock.count() == 0 and any('第 4 层也点一遍' in t for _, t in rows(one)), 30_000); seen = until(one, lambda: '已收到' in trip(one, '第 4 层也点一遍'), 20_000)
        check('它看到了：排着的那一行收掉，那句进了它的会话，房里写着已收到', went and seen, [went, seen, [t for _, t in rows(one)][-3:]])
        T(one, 'room-words').fill('第 5 层先不点。'); T(one, 'room-send').click(); state_ = lambda: ctl(row=['甲', shelf, {'state': 'working', 'mtimeMs': now()}]); state_(); until(one, lambda: dock.count() == 1 and '第 5 层先不点' in dock.inner_text(), 20_000); T(dock, 'seat-conversation-recall').first.click(); off = until(one, lambda: T(one, 'room-said').filter(has_text='第 5 层先不点').count() == 0, 20_000) and until(one, lambda: dock.count() == 0); shot(one, 'recalled-1366')
        check('从右边撤回刚才从中间说的那一句：那台收掉了，房里的那一句也跟着收掉，不留一句「没送到」', off and '没送到' not in T(one, 'room-flow').inner_text(), [texts(one, 'room-said'), toasts(one)]); ctl(teams=None)
        # 名单市场留十秒：等它照回名片上的，后面几段才看得到那几间
        for _ in range(20):
            opened(one)
            if any(t.startswith(ROOM) for t in main(one)): break
            one.wait_for_timeout(1_000)
        one.context.close()

    @part
    def opens():
        '从菜单进来'
        pg.goto(M + '/'); side = T(pg, 'wm-side'); side.wait_for(); menu = [flat(t) for t in side.locator('a').all_inner_texts()]
        side.locator('a[href="/rooms"]').click(); T(pg, 'room').wait_for(timeout=20_000); until(pg, lambda: T(pg, 'room-member').count() == 4 and '还没说过话' in T(pg, 'room-flow').inner_text()); shot(pg, 'open-1366')
        others = T(pg, 'rooms-others')
        check('菜单里「聊天室」紧挨在「会话」下面；点开，头一间真房间自己打开', menu.index('聊天室') == menu.index('会话') + 1 and T(pg, 'room').locator('h2').inner_text() == ROOM and [t.split()[0] for t in main(pg)] == [ROOM, NIGHT], [menu, main(pg)])
        check('只有两位的、名字里写明直连的，收在「其他」里，先合着，写着几个', others.get_attribute('open') is None and flat(others.locator('summary').inner_text()) == '其他 6 只为说得上话' and [flat(t) for t in others.locator('[data-testid=room-row] b').all_text_contents()] == [FOUR, *[x[0] for x in PAIRS]], flat(others.inner_text()))
        shut = flat(T(pg, 'room-shut').inner_text()) if T(pg, 'room-shut').count() == 1 else ''
        check('十位都列着：说得进话的四位在前，能点；六个窗口收在一起，为什么只写一遍，写明牵头的是谁、哪两个不在线', [flat(t) for t in pg.locator('[data-testid=room-member] b').all_inner_texts()] == [SHORT[n] for n in (71, 72, 73, 74)] and shut.startswith('另 6 位先说不了：那台换上新版就能说。') and all(name in shut for name, *_ in WINS.values()) and WINS[1][0] + ' 牵头' in re.sub(r'[· ]+', ' ', shut) and shut.count('不在线') == 2, [texts(pg, 'room-member'), shut])
        picks = [(flat(x.inner_text()), x.get_attribute('aria-checked')) for x in T(pg, 'room-to').all()]; until(pg, lambda: '旧单归档好了' in session(pg).inner_text())
        check('没点名的先给头一位说得进去的，只有这四位能选；右边已经是它的会话，左边也标着它；一个字没写，发不出去', picks == [(SHORT[71], 'true'), *[(SHORT[n], 'false') for n in (72, 73, 74)]] and whose(pg) == SHORT[71] and member(pg, 71).get_by_role('button').get_attribute('aria-current') == 'true' and flat(T(pg, 'room-send').inner_text()) == f'发给{SHORT[71]}' and not T(pg, 'room-send').is_enabled(), [picks, whose(pg)])
        full = [member(pg, 71).get_by_role('button').get_attribute('title').split('\n')[0], chip(pg, 71).get_attribute('title'), session(pg).locator('.wm-rm-window[data-on] h2').get_attribute('title'), T(pg, 'room-send').get_attribute('title')]
        check('名字只写看得出是谁的那一截，四处一个叫法，全名悬停就有', full == [NAMES[71]] * 4 and '滨海车间' not in T(pg, 'rooms-side').inner_text() + T(pg, 'room').inner_text() + session(pg).locator('.wm-ss-head').inner_text(), full)
        same = rows(pg); door = T(pg, 'room-session-open').get_attribute('href'); two = page(); two.goto(M + door); until(two, lambda: len(rows(two)) >= len(same)); there = rows(two); title = two.locator('.wm-ss-title h2').first.inner_text(); two.context.close()
        check('右边和「会话」页打开它看到的是同一份：别处说的、它做的都在，一条不差；右上角点得过去', len(same) >= 2 and there == same and any('先把去年的旧单归档' in t for _, t in same) and door.startswith('/sessions?') and title == NAMES[71], [same, there, title])
        PARTS = "(all) => all.filter((e) => e.checkVisibility({ visibilityProperty: true })).map((e) => e.dataset.testid)"; here = {'session-more', 'session-phrases', 'seat-conversation-model'}; shown = set(pane(pg).locator('[data-testid]').evaluate_all(PARTS)); T(pane(pg), 'session-more').click(); until(pg, lambda: pg.locator('.wm-ss-more:visible').count() == 1); pg.wait_for_timeout(500); more = [flat(t) for t in pg.locator('.wm-ss-more:visible button').all_inner_texts()]; shot(pg, 'more-1366'); T(pane(pg), 'session-more').click(); until(pg, lambda: pg.locator('.wm-ss-more:visible').count() == 0)
        check('右边就是会话页那一块：说话的框、换模型、现成的话都在，不常用的收在「更多」里；框里写明是直接跟谁说；它在别处聊的，不进房里的话', words(pg).count() == 1 and here <= shown and more == ['帮我盯', '钉住', '重置'] and texts(pane(pg), 'session-hint') == [f'直接跟「{SHORT[71]}」说'] and T(pg, 'room-words').get_attribute('placeholder') == '对房里说' and '归档' not in T(pg, 'room').inner_text(), [sorted(shown), more, T(pg, 'room-words').get_attribute('placeholder')])
        check('写明他们互相说的还看不到、哪台给不出名单；房里没说过话的写着怎么用', texts(pg, 'room-ledger') == ['他们互相说的话还看不到：那台换上新版，这里自己就有。'] and len(texts(pg, 'rooms-silent')) == 1 and '那台的版本还给不出队的名单' in texts(pg, 'rooms-silent')[0] and '在下面说一句' in T(pg, 'room-flow').inner_text(), [texts(pg, 'room-ledger'), texts(pg, 'rooms-silent')])

    SAY = '把三号线这次要换的件列成一张单，\n写明哪几样库里没有。'
    @part
    def speaks():
        '说一句，走到回执'
        n = len(got()); say(pg, SAY); went = until(pg, lambda: len(to(71)) == 1); one = to(71)[0]; here = until(pg, lambda: '已收到' in trip(pg, '写明哪几样') and '已收到 ' in trip(pg, '写明哪几样')); row = said(pg, '写明哪几样')
        check('说一句：原话一字不差，只送进这一个会话、只送一次，算他本人说的；框空了，房里马上有这一句', went and here and one['text'] == SAY and one['speaker']['kind'] == 'owner' and len(got()) == n + 1 and T(pg, 'room-words').input_value() == '' and row.get_attribute('data-said') == one['request_id'] and '说给 ' + SHORT[71] in flat(row.inner_text()), [one, flat(row.inner_text()), len(got())])
        seen = until(pg, lambda: '写明哪几样库里没有' in session(pg).inner_text()); state(71, 'running'); steps(71, '核三号泵的滤芯'); live = until(pg, lambda: session(pg).get_by_text('核三号泵的滤芯').count() > 0 and session(pg).get_by_text('核三号泵的滤芯').first.is_visible()); works = until(pg, lambda: '在工作' in trip(pg, '写明哪几样') and pg.locator('[data-testid=room-trip] [data-on=now]').count() == 1 and '在干活' in flat(member(pg, 71).inner_text()) and '1 个在干活' in main(pg)[0]); there = buttons(row); shot(pg, 'working-1366')
        check('它在做：那一句写着在工作几分钟、点得到它怎么做的；名单、房间清单上也写着', works and there == ['看它怎么做的'], [trip(pg, '写明哪几样'), there, main(pg)])
        check('右边自己往下走：他刚说的那句、它正在做的那一步，不用点就看得到', seen and live, [seen, live, [t for _, t in rows(pg)][-4:]])
        answers(71, ASK); back = until(pg, lambda: T(pg, 'room-said').count() == 2 and '回执' in trip(pg, '写明哪几样') and T(pg, 'room-ask').count() == 1); reply = said(pg, '单子列好了'); head = flat(reply.locator('.wm-rm-who').inner_text()); done = trip(pg, '写明哪几样')
        check('做完了：它的收尾写着回执、回的是哪一句、点得到它怎么做的；他那一句写着几时收到、干了多久、几时收的尾', back and re.match(SHORT[71] + r' 回执 \d\d:\d\d 回「把三号线这次要换的件列成一张单.*」 看它怎么做的$', head) is not None and re.match(r'已收到 \d\d:\d\d 干了 不到 1 分钟 回执 \d\d:\d\d$', done) is not None and buttons(row) == [], [head, done, buttons(row)])
        check('回的是哪一句点得到；它写的分段照样分段', reply.locator('.wm-rm-re').count() == 2 and reply.locator('.wm-rm-words p').count() == 3, flat(reply.inner_text()))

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
    def sees():
        '点谁，右边就是谁'
        moved = see(pg, 72); tail = until(pg, lambda: '第 14 排核过了' in session(pg).inner_text()); shot(pg, 'other-1366')
        check('点左边一位：右边换成它的会话，停在最新的；「说给」、发出的按钮、左边标着的、地址里写着的，都是它', moved and tail and chosen(pg) == [72] and flat(T(pg, 'room-send').inner_text()) == f'发给{SHORT[72]}' and member(pg, 72).get_by_role('button').get_attribute('aria-current') == 'true' and 'with=' in pg.url, [whose(pg), chosen(pg), pg.url])
        up = wheel(pg, -700); ctl(say=[72, 'they', '第 15 排的呢？']); answers(72, '第 15 排核过了，和单子对得上。'); more = until(pg, lambda: any('第 15 排核过了' in t for _, t in rows(pg)), 20_000); stays = where(pg)
        check('他往上翻着看，来了新的：眼前那一条不动，不拉回底下', more and up[2] > 300 and stays[:2] == up[:2] and stays[2] > up[2], [more, up, stays])
        see(pg, 71); del pg.read[:]; pg.wait_for_timeout(5_000); only = set(ours(pg)); floor = where(pg)[2]; see(pg, 72); again = where(pg)
        check('换去看别的一位，再换回来：还停在原来看的地方；藏着的那几位不去读', again[:2] == stays[:2] and only == {SESSION(71)}, [stays, again, sorted(only)])
        see(pg, 71); ctl(say=[71, 'they', '别处说的：把旧单的目录也发我。']); answers(71, '目录发过去了，在附件里。'); follows = until(pg, lambda: any('目录发过去了' in t for _, t in rows(pg)), 20_000); low = where(pg)[2]
        check('停在最底下的，新来的自己露出来；别处说的右边有，房里没有', floor <= 2 and follows and low <= 2 and '别处说的' in session(pg).inner_text() and '目录' not in T(pg, 'room').inner_text(), [floor, low])

    @part
    def turns():
        '写了一半换了人'
        words = T(pg, 'room-words'); quiet = T(pg, 'room-for').count(); words.fill('第 3 排再数一遍'); chip(pg, 72).click(); told = until(pg, lambda: T(pg, 'room-for').count() == 1) and flat(T(pg, 'room-for').inner_text()); lit = T(pg, 'room-send').locator('b').get_attribute('data-turned'); moved = until(pg, lambda: whose(pg) == SHORT[72]); shot(pg, 'stray-1366')
        check('字留着，写明是写给谁的、现在会发给谁；发出的按钮上那个名字亮一下；右边也换了', quiet == 0 and words.input_value() == '第 3 排再数一遍' and told == f'框里有写给「{SHORT[71]}」的话，现在会发给「{SHORT[72]}」。 换回去' and flat(T(pg, 'room-send').inner_text()) == f'发给{SHORT[72]}' and lit == 'true' and moved, [told, lit, whose(pg)])
        T(pg, 'room-for').get_by_role('button').click(); home = until(pg, lambda: chosen(pg) == [71] and whose(pg) == SHORT[71] and T(pg, 'room-for').count() == 0), words.input_value()
        check('点「换回去」：又说给原来那一位，右边也回来，那一行收掉，字还在', home == (True, '第 3 排再数一遍'), [home, chosen(pg), whose(pg)])
        words.fill(''); see(pg, 72); none = T(pg, 'room-for').count(); pg.reload(); kept = until(pg, lambda: T(pg, 'room-session').count() == 1 and session(pg).locator('.wm-rm-window[data-on] h2').count() == 1 and whose(pg) == SHORT[72] and chosen(pg) == [72] and len(rows(pg)) > 0, 20_000)
        check('框里没字的，换了就换了；刷新以后，还是看着、说给这一位', none == 0 and kept, [none, whose(pg), chosen(pg)])

    LIT = "() => { const e = document.querySelector('.wm-rm-window[data-on] [data-wm-looked]'); if (!e) return null; const b = e.closest('[data-conversation-scroll]').getBoundingClientRect(), r = e.getBoundingClientRect(); return [Math.round(r.top - b.top), e.innerText.replace(/\\s+/g, ' ').trim()] }"
    EARLIER = re.compile(r'/node-sessions/messages\?.*\bbefore=')   # 往前读的那几趟
    def jumps(pg, has):
        T(said(pg, has), 'room-do-how').click(); lit = []
        until(pg, lambda: lit.append(pg.evaluate(LIT)) or lit[-1] is not None, 15_000); return lit[-1]
    @part
    def how():
        '看它怎么做的'
        step = lambda: session(pg).locator('[data-chat-turn]:visible').filter(has_text='运行了代码').first; lit = jumps(pg, '单子列好了'); open_ = until(pg, lambda: step().is_visible()); shot(pg, 'how-1366'); pg.wait_for_timeout(2_000)
        check('房里那一句点「看它怎么做的」：右边换成它，翻到那一轮的开头，亮一下就灭，收着的步骤展开了', lit is not None and 0 <= lit[0] <= 40 and '写明哪几样库里没有' in lit[1] and whose(pg) == SHORT[71] and chosen(pg) == [71] and open_ and pg.evaluate(LIT) is None, [lit, whose(pg), open_])
        off = wheel(pg, -260); answers(71, '附件也补上了。'); more = until(pg, lambda: any('附件也补上了' in t for _, t in rows(pg)), 20_000); pg.wait_for_timeout(2_500); still = where(pg)
        check('去过一回就不再动：他翻到别处去了，来了新的也不把他拉回那一轮', more and off[:2] != [lit[0], 0] and still[:2] == off[:2], [more, off, still])
        ctl(work=[71, 70]); [(ctl(say=[71, 'they', f'第 {k} 张单呢？']), ctl(say=[71, 'it', f'第 {k} 张单核过了。'])) for k in range(1, 71)]; state(71, 'idle'); fresh = lambda: (pg.reload(), until(pg, lambda: T(pg, 'room-said').filter(has_text='单子列好了').count() == 1 and any('第 70 张单核过了' in t for _, t in rows(pg)), 20_000), pg.wait_for_timeout(1_000), any('写明哪几样' in t for _, t in rows(pg)))[-1]; before = fresh(); lit = jumps(pg, '单子列好了'); there = until(pg, lambda: step().is_visible())
        check('很早以前的一轮，不在手上：自己往前读着找到它', not before and lit is not None and 0 <= lit[0] <= 40 and '写明哪几样库里没有' in lit[1] and there, [before, lit, there])
        before = fresh(); pg.route(EARLIER, lambda r: r.fulfill(status=502, json={'error': '合成：没读成'})); T(said(pg, '单子列好了'), 'room-do-how').click(); note = until(pg, lambda: texts(pg, 'room-seek') == ['这里没翻到那一轮，再往前翻就有。']); pg.unroute(EARLIER); lit = jumps(pg, '单子列好了')
        check('没翻到的写明去哪看；再点一次接着找', not before and note and lit is not None and until(pg, lambda: T(pg, 'room-seek').count() == 0), [before, note, lit, texts(pg, 'room-seek')])

    @part
    def column():
        '右边那一栏'
        side = lambda: pg.evaluate("() => ['.wm-rm-room', '.wm-rm-side'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().width))"); both = side(); at_ = where(pg); T(pg, 'room-session-shut').click(); shut = until(pg, lambda: not session(pg).is_visible()); alone = side(); show = texts(pg, 'room-session-show'); shot(pg, 'shut-1366'); pg.reload(); kept = until(pg, lambda: texts(pg, 'room-session-show') == show, 20_000) and not session(pg).is_visible()
        check('收起来：中间占满，写着点哪里看它的会话；刷新以后还收着', shut and alone[0] >= both[0] + both[1] and show == [f'看「{SHORT[71]}」的会话'] and kept, [both, alone, show, kept])
        T(pg, 'room-session-show').click(); back = until(pg, lambda: session(pg).is_visible() and len(rows(pg)) > 0) and side(); up = wheel(pg, -600); T(pg, 'room-session-shut').click(); pg.wait_for_timeout(300); T(pg, 'room-session-show').click(); same = where(pg)
        check('再打开，还是原来那么宽；收起来之前看到哪，打开还在哪', back == both and same[:2] == up[:2], [both, back, up, same])
        def drag(by):
            box = T(pg, 'room-edge').bounding_box(); x, y = box['x'] + box['width'] / 2, box['y'] + 200; pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x + by / 2, y); pg.mouse.move(x + by, y); pg.mouse.up(); pg.wait_for_timeout(200); return side()
        wider = drag(-30); held = where(pg); pg.reload(); until(pg, lambda: len(rows(pg)) > 0, 20_000); later = side(); shot(pg, 'wider-1366')
        check('拖着中间那条边改宽窄：拖多少宽多少，看着的那一条不动；刷新以后还是这么宽', abs(wider[1] - both[1] - 30) <= 2 and abs(wider[0] - both[0] + 30) <= 2 and later == wider and abs(held[1] - same[1]) <= 2 and held[0] == same[0], [both, wider, later, same, held])
        most = drag(-400); least = drag(600)
        check('使劲拖也挤不坏：两边都留得出读字的宽，不横滚', most[0] >= 370 and most[1] > wider[1] and least[1] >= 370 and least[0] > both[0] and wide(pg) <= 0, [most, least, wide(pg)]); drag(both[0] - least[0])

    @part
    def blind():
        '看不到的、停着的'
        one = T(pg, 'room-shut').get_by_role('button').filter(has_text=WINS[3][0]); one.click(); why = until(pg, lambda: T(pg, 'room-session-none').count() == 1) and flat(T(pg, 'room-session-none').inner_text()); T(pg, 'room-words').fill('在吗'); mute = flat(T(pg, 'room-mute-one').inner_text()); shot(pg, 'blind-1366')
        check('窗口那几位点得到：右边写明为什么看不到、几时就有；中间写明先说不了，写了字也发不出去', why == '它还没报上来自己是哪个会话，所以在这里看不到它在做什么。那台换上新版，这里自己就有，不用你做什么。' and whose(pg) == WINS[3][0] and T(pg, 'room-session-open').count() == 0 and mute == f'「{WINS[3][0]}」先说不了：那台换上新版就能说。要说给别人，点上面一位。' and chosen(pg) == [] and not T(pg, 'room-send').is_enabled(), [why, mute, chosen(pg)])
        ctl(row=['甲', 74, {'status': 'idle', 'waiting': [{'key': 'k-oil', 'what': '用哪一种油？', 'since': now(), 'questions': [{'id': 'oil', 'question': '用哪一种油？', 'options': [{'label': '32 号'}, {'label': '46 号'}]}]}]}]); T(pg, 'room-words').fill(''); chip(pg, 74).click(); ask = T(pane(pg), 'session-todo'); up = until(pg, lambda: T(ask, 'choose-option').count() == 2, 40_000); shot(pg, 'halt-1366'); said_ = flat(ask.inner_text()) if up else ''; n = len(ctl()['made']); T(ask, 'choose-option').nth(1).click(); told = until(pg, lambda: len(ctl()['made']) == n + 1, 15_000); body = ctl()['made'][-1] if told else {}
        check('它停在一道题上：题目和选项就在右边，点一样就答，送到的是点的那一样、算他本人答的，没离开这一页', up and '用哪一种油？' in said_ and told and [body.get(k) for k in ('id', 'key', 'answers')] == [SESSION(74), 'k-oil', [{'id': 'oil', 'selected': ['46 号']}]] and body['speaker']['kind'] == 'owner' and '/rooms' in pg.url, [said_, body, toasts(pg)]); ctl(row=['甲', 74, {'waiting': []}])

    @part
    def stops():
        '停下它手上这一轮'
        say(pg, '把标签按货架重排一遍。', 72); until(pg, lambda: len(to(72)) == 1); state(72, 'running'); until(pg, lambda: '在工作' in trip(pg, '按货架重排'))
        halt = T(pane(pg), 'session-stop'); halt.wait_for(timeout=20_000); shot(pg, 'busy-1366'); halt.click(); ask = T(pg, 'dsh-conversation-stop-submit')
        if until(pg, lambda: ask.count() == 1, 2_000): ask.click()
        stop = until(pg, lambda: [x['id'] for x in got('stop')] == [SESSION(72)]); state(72, 'idle'); over = until(pg, lambda: '没做完' in trip(pg, '按货架重排'), 20_000)
        check('在右边点「停下」：那台收到一次；没离开这一页，房里那一句写着没做完、被停下了', stop and over and '被停下了' in trip(pg, '按货架重排') and whose(pg) == SHORT[72] and '/rooms' in pg.url, [got('stop'), trip(pg, '按货架重排'), whose(pg)])

    @part
    def direct():
        '在右边直接跟它说'
        see(pg, 72); T(pg, 'room-words').fill('房里写了一半'); write(pg, '单独问一句：第 7 排谁数的？'); both = T(pg, 'room-words').input_value(), words(pg).inner_text(); see(pg, 73); other = T(pg, 'room-words').input_value(), words(pg).inner_text().strip(); see(pg, 72); home = words(pg).inner_text()
        check('两个框没发完的字各存各的：换一位，右边是那一位自己的框，换回来还在', both == ('房里写了一半', '单独问一句：第 7 排谁数的？') and other == ('房里写了一半', '') and home == both[1], [both, other, home])
        n, m = len(got()), T(pg, 'room-said').count(); send(pg); went = until(pg, lambda: len(got()) == n + 1); one = to(72)[-1]; inside = until(pg, lambda: any('第 7 排谁数的' in t for _, t in rows(pg))); shot(pg, 'direct-1366')
        check('在右边说一句：原话送进这一个会话，只送一次，算他本人说的；框空了，中间写了一半的还在', went and inside and one['text'] == '单独问一句：第 7 排谁数的？' and one['speaker']['kind'] == 'owner' and words(pg).inner_text().strip() == '' and T(pg, 'room-words').input_value() == '房里写了一半', [one, words(pg).inner_text()]); T(pg, 'room-words').fill(''); answers(72, '夜班数的。')

    @part
    def models():
        '在右边换模型'
        ctl(uses=[72, {'provider': 'workshop', 'model': 'pump-3', 'effort': 'high'}]); one = page(); opened(one, '?' + pg.url.split('?')[1]); trigger = pane(one).locator('[data-composer-card] button[aria-haspopup=menu]'); until(one, lambda: T(pane(one), 'seat-conversation-model').locator('button').count() == 1, 20_000); shot(one, 'grant-1366'); T(pane(one), 'seat-conversation-model').locator('button').click(); ready = until(one, lambda: trigger.count() == 1, 20_000); one.wait_for_timeout(800); menu = one.locator('[role=menu]').first; trigger.click(); menu.wait_for(); shot(one, 'model-1366')
        for name in ('思考等级', 'Max'): menu.locator('button').filter(has_text=name).first.click(); one.wait_for_timeout(200)
        note = lambda: ' '.join(T(pane(one), 'seat-conversation-receipt').all_inner_texts()); done = until(one, lambda: '换好了，现在用 Pump 3 · Max。' in note())
        check('在右边换一档思考等级：写明换成了什么，没离开这一页', ready and done and '/rooms' in one.url, [ready, note(), one.url]); one.context.close()

    @part
    def files():
        '点开它写着的文件'
        ctl(files={'/合成/巡检/备件清单.md': {'text': '# 备件清单\n\n滤芯 6 只，油封 12 只。'}}); ctl(say=[72, 'they', '单子呢？']); answers(72, '写在 `/合成/巡检/备件清单.md` 里了。'); one = page(); opened(one, '?' + pg.url.split('?')[1]); link = pane(one).get_by_text('备件清单.md').last; until(one, lambda: link.count() == 1 and link.is_visible(), 20_000); one.wait_for_timeout(600)
        spot = lambda: one.evaluate("() => ['.wm-rm-side', '.wm-rm-flow'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)] })"); was = spot(), where(one); link.click(); pane_ = T(one, 'file-pane'); up = until(one, lambda: pane_.count() == 1 and '油封 12 只' in pane_.inner_text(), 20_000); now_ = spot(), where(one); cover = one.evaluate("() => { const f = document.querySelector('.wm-rm-grid > .wm-fp').getBoundingClientRect(), s = document.querySelector('.wm-rm-side').getBoundingClientRect(); return [Math.round(f.width), Math.round(s.left - f.right)] }") if up else None; hidden = lambda: one.evaluate("() => ['[data-testid=room-words]', '[data-testid=room-member]'].filter((s) => document.querySelector(s).checkVisibility({ visibilityProperty: true }))"); until(one, lambda: not hidden(), 3_000); covered = hidden(); shot(one, 'file-1366')
        check('点开它写着的文件：打开在左边，它的会话不挪、不变宽窄，看着的那一条不动', up and now_ == was and cover[0] >= 560 and 0 <= cover[1] <= 24 and not covered, [up, was, now_, cover, covered]); T(one, 'file-close').click(); shut = until(one, lambda: pane_.count() == 0 and T(one, 'room-words').is_visible())
        check('关了，清单和房里的话都还在原处', shut and spot() == was[0], [shut, spot(), was]); one.context.close()

    @part
    def before():
        '以前单独聊过的'
        sent = pg.evaluate("""async ({ to, id }) => { const at = new URLSearchParams(location.search).get('room'), cut = at.indexOf(':'), r = await fetch('/api/node-sessions/rooms/says', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ node: at.slice(0, cut), team: at.slice(cut + 1), action: 'say', to, text: '甲家的交期写进单子里。', aside: true, request_id: id, own: true, time_zone: 'Asia/Shanghai' }) }); return r.status }""", {'to': at(73), 'id': 'b' * 32})
        until(pg, lambda: len(to(73)) == 1); answers(73, '写进去了，在第三列。'); card = T(pg, 'room-aside'); listed = until(pg, lambda: card.count() == 1 and f'和 {SHORT[73]} · 2 句' in flat(card.inner_text()), 40_000); T(card, 'room-aside-open').click(); whole = [flat(t) for t in card.locator('li').all_inner_texts()]; T(card, 'room-aside-open').click()
        check('以前点进去单独聊的一段，照旧收成一张，点开一句不落', sent == 200 and listed and len(whole) == 2 and '甲家的交期写进单子里。' in whole[0] and '写进去了，在第三列。' in whole[1], [sent, whole])

    @part
    def offline():
        '那台没连上'
        one = page(clock=True); opened(one); ctl(down='甲'); W1, W2 = '库里没有的那 3 样先记下来。', '先问两家有没有现货。'
        say(one, W1, 73); lost = until(one, lambda: '还没送到：那台电脑没连上。' in trip(one, W1)); told = trip(one, W1), buttons(said(one, W1)); shot(one, 'down-1366')
        check('那台没连上：话留着，写明连上以后自己送进去、不用再说一遍，撤得回', lost and '有一个市场的页面开着，就自己送进去，不用再说一遍。' in told[0] and told[1] == ['撤回'], told)
        T(said(one, W1), 'room-do-back').click(); back = until(one, lambda: T(one, 'room-words').input_value() == W1 and T(one, 'room-said').filter(has_text=W1).count() == 0); picked = chosen(one)
        check('撤回来：字回到框里，还是说给那一位', back and picked == [73] and T(one, 'room-for').count() == 0, [T(one, 'room-words').input_value(), picked])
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
        for w, h, dark in ((1366, 768, False), (1366, 768, True), (1093, 614, False), (1093, 614, True)):
            one = page(w, h, dark); opened(one); until(one, lambda: T(one, 'room-member').count() == 4); one.wait_for_timeout(400); size, tail = f'{w}×{h}{"深色" if dark else ""}', f'{w}{"-dark" if dark else ""}'; seen = one.evaluate(SEEN); tabs = one.locator('[data-testid=room-tabs]:visible'); still = lambda on: until(one, lambda: [one.locator(f'.wm-rm-{box} [data-testid=room-tabs]:visible').count() for box in ('room', 'side')] == [int(on == 'says'), int(on == 'session')]); wall = one.locator('.wm-rm-grid').get_attribute('data-side')
            if w > 1200: until(one, lambda: len(rows(one)) > 0); one.wait_for_timeout(400)
            shot(one, f'room-{tail}'); boxes = lambda: one.evaluate("() => Object.fromEntries(['.wm-rm-room', '.wm-rm-side', '.wm-rm-flow', '.wm-rm-window[data-on]', '.wm-rm-say textarea'].map((s) => [s, document.querySelector(s)]).map(([s, e]) => { const r = e?.getBoundingClientRect(); return [s, r ? [Math.round(r.width), Math.round(r.height)] : null] }))")
            size_ = boxes(); check(f'{size}：两间房、负责人、十位，一屏都看得到；不横滚，按钮都点得中', seen == 10 and '负责人：你' in T(one, 'rooms-side').inner_text() and wide(one) <= 0 and one.evaluate(SMALL, '.wm-rm') == [], [seen, wide(one), one.evaluate(SMALL, '.wm-rm')])
            if w > 1200: check(f'{size}：三栏并排，房里的话和它的会话都读得舒服，说话的框占满一行', wall == 'open' and tabs.count() == 0 and size_['.wm-rm-room'][0] >= 400 and size_['.wm-rm-side'][0] >= 400 and size_['.wm-rm-flow'][1] >= 420 and size_['.wm-rm-window[data-on]'][1] >= 540 and size_['.wm-rm-say textarea'][0] >= 360, [wall, size_])
            else:
                del one.read[:]; one.wait_for_timeout(3_000); idle = ours(one); first = [flat(t) for t in tabs.locator('.ant-segmented-item').all_inner_texts()]; see(one, 72); still('session'); one.wait_for_timeout(500); shot(one, f'session-{tail}'); inside = boxes(); gone = T(one, 'room-words').is_visible(); ends = one.evaluate("() => { const r = (s) => [...document.querySelectorAll(s)].find((e) => e.checkVisibility({ visibilityProperty: true })).getBoundingClientRect(), b = r('.wm-rm-side'), a = r('[data-testid=room-session-open]'); return Math.round(b.right - a.right) }")
                check(f'{size}：放不下三栏，中间和右边用两个页签换着看，不挤成窄条；没看着它的会话时不去读', wall == 'says' and first == ['房里的话', f'{SHORT[71]}的会话'] and size_['.wm-rm-room'][0] >= 500 and size_['.wm-rm-flow'][1] >= 260 and idle == [], [wall, first, size_, idle])
                check(f'{size}：点左边一位，直接换到它的会话那一页，右上角去得了会话页', not gone and inside['.wm-rm-side'][0] >= 500 and inside['.wm-rm-window[data-on]'][1] >= 380 and 0 <= ends <= 24 and wide(one) <= 0 and one.evaluate(SMALL, '.wm-rm') == [], [gone, inside, ends, one.evaluate(SMALL, '.wm-rm')])
                if not dark: check(f'{size}：它的会话深浅两色都看得清', pale_in_both(one, '.wm-rm') == [], pale_in_both(one, '.wm-rm'))
                up = wheel(one, -400); tabs.get_by_text('房里的话').click(); back = still('says') and until(one, lambda: T(one, 'room-words').is_visible() and chosen(one) == [72]); tabs.get_by_text('的会话').click(); still('session'); same = where(one)
                check(f'{size}：换回房里，说给的还是这一位；再换过去，停在原来看的地方', back and same[:2] == up[:2], [back, up, same]); tabs.get_by_text('房里的话').click(); still('says')
            if not dark: check(f'{size}：深浅两色都看得清', pale_in_both(one, '.wm-rm') == [], pale_in_both(one, '.wm-rm'))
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
        check('普通员工：菜单里没有，地址打开也只写着不给看，一间房、一位都不露；自己去问接口，读和说都不给', menu == 0 and T(one, 'room-row').count() == 0 and T(one, 'room').count() == 0 and not any(x in one.inner_text('body') for x in (ROOM, NIGHT, SHORT[71])) and asked == [403, 403, 403], [menu, texts(one, 'rooms-problem'), asked]); one.context.close()

    check('别处的地址一次也没去连，页面没有出错', outside == [] and all(x.errors == [] for x in every), [outside[:3], [x.errors[:2] for x in every if x.errors]])
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception: fail += 1; traceback.print_exc()
print(f'\nsession-rooms-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
