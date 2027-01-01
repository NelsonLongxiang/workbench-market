# -*- coding: utf-8 -*-
"""会话页的「定时」和全景上「要看一眼的定时」：各台机器上设了哪些定时。只看，没有开关，只给市场属主。浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-timers-browser.py
  · 在用的各台合在一起，照下次几点排；停着的、已结束的每台收成一行，点了才摊开，停着几十条也不挤掉在用的；写着几点、多久一次、哪一台、送进哪个会话；定时要说的那段话，页面上、接口里一个字都没有；
  · 该跑没跑的、刚被停下的摆在最上面，按钮上写着几条；点「知道了」收走，能撤回，刷新也不回来；下一次又晚了，是另一件，再提醒；
  · 送进的会话在清单里的，点一下在中间打开，这一格不关；归档了的点不动，写明送不到，单独一组；开、关这一格，正往上看着的那一行不动；
  · 开着这一格，中间窄了：那个会话的名字认得出，标题栏上哪个按钮都没被切掉；
  · 没开通他本人的话的那台写明看不到，一条请求都不发；没读成的留着上次读到的，写明是几点读到的；没装的、还是旧版的各写各的；
  · 全景上只摆要看一眼的几条，页头那句写着几条；「去看」到会话页，这一格开着；两处的「知道了」是同一件；
  · 打开读一遍，五分钟以后再读；换一页不从头再问；
  · 两档桌面视口、深浅两色：放得下、点得中、看得清；普通员工看不到，一次都不去问。TIMERS_SHOT_DIR 写了就存图。"""
import json, os, re, sys, time, traceback, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M, SHOTS = cfg['base'], os.environ.get('TIMERS_SHOT_DIR', '')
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

MIN, HOUR, DAY = 60_000, 3_600_000, 86_400_000
def till(h, m=0, days=1):
    """离北京时间的下一个（days 是 0 的，上一个）几点几分还有几毫秒：图上「每天 09:00」的下次就真是 09:00"""
    now = int(time.time() * 1000) + 8 * HOUR
    return ((h * 60 + m) * MIN - now % DAY) % DAY + (days - 1) * DAY
SECRET = '合成口令：把夜班的抄表数写进汇总'
ZONE = {'timeZone': 'Asia/Shanghai'}
def daily(): return {'id': 's-day', 'title': '早班点检提醒', 'kind': 'daily', 'time': '09:00:00.000', **ZONE, 'next': till(9), 'last': till(9, days=0), 'due': till(9, days=0), 'updated': -20 * DAY, 'session': 1, 'sessionName': '巡检记录整理', 'prompt': SECRET}
RUN = {'id': 's-run', 'title': '库存核对', 'running': True, 'kind': 'every', 'everySeconds': 1800, 'next': 20 * MIN, 'last': -10 * MIN, 'due': -10 * MIN, 'updated': -9 * DAY, 'session': 42, 'sessionName': '备件领用登记'}
def late(hours=3): return {'id': 's-late', 'title': '夜班记录归档', 'kind': 'every', 'everySeconds': 3600, 'next': -hours * HOUR, 'last': -(hours + 1) * HOUR, 'due': -(hours + 1) * HOUR, 'updated': -6 * DAY, 'session': 41, 'sessionName': '夜班交接记录'}
STOPPED = {'id': 's-stop', 'title': '周报催办', 'status': 'paused', 'kind': 'weekly', 'time': '17:30:00.000', 'weekdays': [5], **ZONE, 'last': -5 * DAY, 'due': -5 * DAY, 'updated': -5 * HOUR, 'session': 42, 'sessionName': '备件领用登记'}
RESTING = {'id': 's-rest', 'title': '旧盘点表清理', 'status': 'paused', 'kind': 'cron', 'expression': '0 8 * * 1-5', **ZONE, 'updated': -9 * DAY, 'target': 'new'}
SHUT = {'id': 's-shut', 'title': '月末对数', 'kind': 'cron', 'expression': '0 20 28 * *', **ZONE, 'next': 6 * DAY, 'updated': -40 * DAY, 'session': 'session-00000000-0000-4000-8000-000000000777', 'sessionName': '上半年对数', 'archived': True}
DONE = {'id': 's-done', 'title': '搬库房那天的提醒', 'status': 'ended', 'kind': 'at', 'last': -12 * DAY, 'due': -12 * DAY, 'updated': -12 * DAY, 'session': 42, 'sessionName': '备件领用登记'}
def many(hours=3): return [daily(), RUN, late(hours), STOPPED, RESTING, SHUT, DONE]
TIME = r'(\d+月\d+日 )?\d\d:\d\d'
SESSION = lambda n: f'session-00000000-0000-4000-8000-{n:012d}'
# 对话里头一处写着这几个字的，离这一栏的顶上多高
TOP = """(has) => { const box = document.querySelector('[data-conversation-scroll]'), all = document.createTreeWalker(box ?? document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = all.nextNode());) { const i = n.data.indexOf(has), r = document.createRange(); if (i < 0) continue; r.setStart(n, i); r.setEnd(n, i + has.length); return r.getBoundingClientRect().top - (box ?? document.body).getBoundingClientRect().top } return null }"""

def walk(p):
    b = p.chromium.launch(); outside = []; every = []
    def page(w=1366, h=768, dark=False, who=cfg['owner'], clock=False):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        if dark: ctx.add_init_script("localStorage.setItem('wm.theme', 'dark')")
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.errors = []; pg.asks = []; pg.flying = {}; every.append(pg); pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        if clock: pg.clock.install()
        pg.on('request', lambda r: '/node-sessions/schedules' in r.url and pg.asks.append(r.url.split('node=')[1]))
        pg.on('request', lambda r: '/api/' in r.url and pg.flying.__setitem__(r, time.time())); [pg.on(end, lambda r: pg.flying.pop(r, None)) for end in ('requestfinished', 'requestfailed')]
        return pg
    T = lambda pg, name: pg.get_by_test_id(name)
    flat = lambda text: ' '.join(text.split())
    texts = lambda pg, name: [flat(t) for t in T(pg, name).all_inner_texts()]
    button = lambda pg: T(pg, 'sessions-schedules-toggle')
    badge = lambda pg: (texts(pg, 'schedules-badge'), T(pg, 'schedules-badge').first.get_attribute('data-tone') if T(pg, 'schedules-badge').count() else None)
    places, used = lambda pg: T(pg, 'schedules-machine'), lambda pg: T(pg, 'schedules-on')
    site = re.compile('\\.1:' + cfg['sites']['甲'].rsplit(':', 1)[1] + '(?!\\d)'); yard = lambda pg: places(pg).filter(has_text=site)   # 甲节点那一行：几台照地址先后摆，哪台在前说不准
    titles = lambda at: [flat(t) for t in at.get_by_test_id('schedule-row').locator('b').all_inner_texts()]
    row = lambda at, title: at.get_by_test_id('schedule-row').filter(has=at.page.locator('b', has_text=re.compile(f'^{title}$')))
    said = lambda at, title: flat(row(at, title).first.inner_text())
    toasts = lambda pg: ' '.join(flat(t) for t in pg.locator('.ant-message-notice').all_inner_texts())
    wide = lambda pg: pg.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth')
    def quiet(pg): until(pg, lambda: pg.locator('.ant-message-notice').count() == 0, 12_000)
    def shot(pg, name):
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'))
    def listed(pg, path='/sessions'): pg.goto(M + path); until(pg, lambda: T(pg, 'session-row').count() > 0 and button(pg).count() == 1, 30_000)   # 窄的时候开着这一格，左边的清单让开了：在就行，不要求看得见
    def home(pg): pg.goto(M + '/'); until(pg, lambda: T(pg, 'home-summary').count() == 1 and T(pg, 'home-summary').get_attribute('aria-busy') == 'false', 12_000)
    def fresh(pg): n = len(pg.asks); T(pg, 'schedules-refresh').click(); until(pg, lambda: len(pg.asks) > n and pg.locator('[data-testid=schedules-refresh].ant-btn-loading').count() == 0)

    pg = page()
    def part(run):
        """一段没走完，记一处不过，后面的照走：一次看全哪几处不对"""
        global fail
        try: run()
        except Exception:
            fail += 1; print('  ✗', f'「{run.__doc__}」这一段没走完'); traceback.print_exc()
            for k, open_ in enumerate(x for x in every if not x.is_closed()): shot(open_, f'broken-{run.__name__}-{k}')

    @part
    def calm():
        '都照平常跑着：按钮上没有数，点开一台一组'
        ctl(ticks=[daily()]); listed(pg); read = until(pg, lambda: len(pg.asks) == 1); pg.wait_for_timeout(400); plain = flat(button(pg).inner_text()), badge(pg), button(pg).get_attribute('aria-pressed')
        button(pg).click(); until(pg, lambda: places(pg).count() == 2 and row(pg.locator('body'), '早班点检提醒').count() == 1); first, other = flat(yard(pg).inner_text()), flat(places(pg).filter(has_not_text=site).inner_text()); shot(pg, 'calm-1366')
        check('都照平常跑着：「定时」按钮上没有数；点开了靠右一格，先是在用的，下面每台一行', read and plain == ('定时', ([], None), 'false') and button(pg).get_attribute('aria-pressed') == 'true' and [flat(t) for t in T(pg, 'schedules').locator('h2').all_inner_texts()] == ['定时', '在用的 1', '各台机器'], [plain, first, other, [flat(t) for t in T(pg, 'schedules').locator('h2').all_inner_texts()]])
        line = said(used(pg), '早班点检提醒')
        check('一条写着：叫什么、下次几点、多久跑一次、上次几点、哪一台、送进哪个会话；照平常跑着的没有签', re.fullmatch(f'早班点检提醒 下次 {TIME} · 每天 09:00 · 上次 {TIME} (\\S+) · 送进 巡检记录整理', line) is not None and first == re.search(r'(\S+) · 送进', line)[1] + ' 1 条在用' and '有 1 台看不到，见最下面' in flat(used(pg).inner_text()), [line, first])
        edge = pg.evaluate("() => { const p = document.querySelector('.wm-mp > .wm-ss-scroll'); return [...p.querySelectorAll('h2, p, li')].map((e) => { const r = document.createRange(); r.selectNodeContents(e); return Math.round(r.getBoundingClientRect().left - p.getBoundingClientRect().left); }); }")
        check('写的字都不贴着边', len(edge) >= 4 and min(edge) >= 12, edge)
        check('没开通他本人的话的那台：写明看不到，一条请求都不发', '还没开通你本人的话，看不到它的定时。' in other and len(set(pg.asks)) == 1, [other, pg.asks])
        got = pg.evaluate("(n) => fetch('/api/node-sessions/schedules?node=' + n).then((r) => r.text())", pg.asks[0]); acts = [flat(t) for t in T(pg, 'schedules').get_by_role('button').all_inner_texts()]
        check('只看：这一格里没有开关，按钮只有「刷新」「关闭」和打开那个会话；定时要说的那段话，页面上、接口里都没有', acts == ['刷新', '关闭', line] and T(pg, 'schedules').locator('[role=switch], input, textarea').count() == 0 and SECRET[:4] not in got + pg.content() and '早班点检提醒' in got, [acts, got[:300]])

    if not button(pg).count(): return b.close()   # 还没有「定时」的旧页面：后面每一段都只会等到超时

    @part
    def reading():
        '还没读到有哪些机器'
        one = page(); hold, kept = [True], []; one.route(re.compile('/api/node-sessions$'), lambda r: kept.append(r) if hold else r.continue_())
        one.goto(M + '/sessions?timers=1'); T(one, 'schedules').wait_for(); until(one, lambda: kept); one.wait_for_timeout(400); before = flat(T(one, 'schedules').inner_text())
        hold.clear(); [r.continue_() for r in kept]; after = until(one, lambda: places(one).count() == 2, 30_000)
        check('还没读到有哪些机器的时候，写的是「正在读」，不写「还没有接通的机器」；读到了就摆出来', '正在读…' in before and '还没有接通' not in before and after, [before, after]); one.context.close()

    @part
    def notices():
        '该跑没跑的、刚被停下的摆在最上面'
        ctl(ticks=many(), ticksAlso={'total': 9, 'unread': 2}); fresh(pg); two = until(pg, lambda: badge(pg) == (['2'], 'danger')); top, mine, shut = T(pg, 'schedules-notices'), yard(pg), T(pg, 'schedules-shut'); shot(pg, 'notices-1366')
        check('有该跑没跑的：按钮上写着几条，是红的；最上面先摆晚了的，再摆刚停下的，各带一个「知道了」', two and titles(top) == ['夜班记录归档', '周报催办'] and top.get_by_test_id('schedule-told').count() == 2, [badge(pg), titles(top)])
        a, z = said(top, '夜班记录归档'), said(top, '周报催办')
        check('晚了的写着晚了多久、该在几点跑；停下的写着几时停的，谁停的没有记录；都写着是哪一台的', re.search(f'^夜班记录归档 晚了 3 小时 该在 {TIME} 跑 · 每 1 小时 · 上次 {TIME} .+ · 送进 夜班交接记录 知道了$', a) is not None and re.search(f'^周报催办 已暂停 {TIME} 停的或改的，谁停的没有记录 · 每周五 17:30 · 上次 {TIME} .+ · 送进 备件领用登记 知道了$', z) is not None, [a, z])
        order = pg.evaluate("() => [...document.querySelectorAll('[data-testid=schedules] section[data-testid]')].map((e) => e.dataset.testid)")
        check('往下先是到点也送不到的，单独一组；再是在用的，正在跑的在前，别的照下次几点；最下面每台一行。摆在上面的，下面不再摆一遍', order == ['schedules-notices', 'schedules-shut', 'schedules-on', 'schedules-places', 'schedules-machine', 'schedules-machine'] and titles(shut) == ['月末对数'] and titles(used(pg)) == ['库存核对', '早班点检提醒'], [order, titles(shut), titles(used(pg))])
        check('送不到的写明那个会话归档了，点不动；在跑的写着在跑', said(shut, '月末对数').startswith('月末对数 送不到 下次 ') and said(shut, '月末对数').endswith('送进 上半年对数，它已经归档了') and shut.get_by_role('button').count() == 0 and said(used(pg), '库存核对').startswith('库存核对 在跑 每 30 分钟'), [said(shut, '月末对数'), said(used(pg), '库存核对')])
        kept = mine.locator('details'); one = flat(kept.locator('summary').inner_text()); rest = lambda: [t for t in ('周报催办', '旧盘点表清理', '搬库房那天的提醒') if row(mine, t).is_visible()]; folded = rest(); shot(pg, 'places-1366'); kept.locator('summary').click(); until(pg, lambda: len(rest()) == 3); open_ = titles(mine); kept.scroll_into_view_if_needed(); shot(pg, 'places-open-1366')
        check('停着的、已结束的每台收成一行，写着那台一共各几条；点一下才摊开，停着的在前，刚停下的也在里头；没列全的、看不懂的，写明各几条', one.endswith(' 3 条在用，1 条送不到，2 条停着，1 条已结束') and folded == [] and open_ == ['周报催办', '旧盘点表清理', '搬库房那天的提醒'] and said(mine, '旧盘点表清理').endswith('每次新开一个会话') and '还有 2 条没列出来，有 2 条读不懂，要去那台上看。' in flat(mine.inner_text()), [one, folded, open_, flat(mine.inner_text())[-160:]])

    @part
    def told():
        '「知道了」：收走、撤回、刷新、再晚一次'
        top = T(pg, 'schedules-notices'); quiet(pg); row(top, '夜班记录归档').get_by_test_id('schedule-told').click(); gone = until(pg, lambda: titles(top) == ['周报催办']), badge(pg), until(pg, lambda: '知道了，收起来了' in toasts(pg)), until(pg, lambda: titles(used(pg))[:1] == ['夜班记录归档'])
        check('点「知道了」：从上面收走，回到在用的里头，排在最前，还写着晚了；按钮上的数跟着少，剩下停着的，不再是红的', gone == (True, (['1'], 'warn'), True, True) and '晚了 3 小时' in said(used(pg), '夜班记录归档'), [gone, titles(top), titles(used(pg))])
        pg.locator('.ant-message-notice').get_by_role('button', name='撤回').click(); back = until(pg, lambda: titles(top) == ['夜班记录归档', '周报催办']) and badge(pg) == (['2'], 'danger')
        check('点错了能撤回', back, [titles(top), badge(pg)])
        quiet(pg); [t.click() or pg.wait_for_timeout(250) for t in (row(top, '夜班记录归档').get_by_test_id('schedule-told'), row(top, '周报催办').get_by_test_id('schedule-told'))]; none = until(pg, lambda: T(pg, 'schedules-notices').count() == 0 and badge(pg)[0] == [])
        n = len(pg.asks); listed(pg); until(pg, lambda: len(pg.asks) > n); pg.wait_for_timeout(500)
        check('都点过了，上面那一组收走；刷新页面也不回来', none and badge(pg)[0] == [], [none, badge(pg)])
        ctl(ticks=many(1)); button(pg).click(); fresh(pg); pg.wait_for_timeout(300); same = badge(pg); again = {**late(), 'next': 100, 'last': -HOUR, 'due': -HOUR}
        check('刚才说「知道了」以前就该跑的，不再提醒', same[0] == [], same)
        # 知道了以后，下一次又该跑没跑：那台的钟往后走三个钟头
        ctl(ticks=[again, STOPPED]); pg.wait_for_timeout(200); ctl(ahead=3 * HOUR); fresh(pg); more = until(pg, lambda: titles(T(pg, 'schedules-notices')) == ['夜班记录归档']); shot(pg, 'again-1366'); ctl(ahead=0)
        check('下一次又该跑没跑：是另一件，再提醒一次；早先停下的那条照旧不提', more and badge(pg) == (['1'], 'danger'), [titles(T(pg, 'schedules-notices')), badge(pg)])

    @part
    def plenty():
        '停着的有几十条：一打开先看到的是在用的'
        ctl(ticks=[{**RESTING, 'id': f's-off-{i}', 'title': f'旧排班 {i}'} for i in range(40)] + [{**DONE, 'id': f's-end-{i}', 'title': f'过期提醒 {i}'} for i in range(3)]
            + [{'id': f's-on-{i}', 'title': f'巡检第 {i} 路', 'kind': 'every', 'everySeconds': (i + 1) * 3600, 'next': (9 - i) * HOUR, 'last': -HOUR, 'due': -HOUR, 'updated': -9 * DAY, 'session': 42, 'sessionName': '备件领用登记'} for i in range(9)])
        # 这一格不往下翻，整条都露着的
        first = "() => { const box = document.querySelector('[data-testid=schedules] .wm-ss-scroll').getBoundingClientRect(); return [...document.querySelectorAll('[data-testid=schedules] [data-testid=schedule-row]')].filter((e) => { const r = e.getBoundingClientRect(); return r.height && r.top >= box.top - 1 && r.bottom <= box.bottom + 1 }).map((e) => e.querySelector('b').textContent) }"
        for w, h, least in ((1366, 768, 6), (1093, 614, 4)):
            one = page(w, h); listed(one, '/sessions?timers=1'); until(one, lambda: used(one).count() == 1 and len(titles(used(one))) == 9); seen = one.evaluate(first); shot(one, f'plenty-{w}')
            fold = yard(one).locator('details'); line = flat(fold.locator('summary').inner_text()); hid = [row(fold, t).is_visible() for t in ('旧排班 0', '过期提醒 0')]; fold.locator('summary').click(); out = until(one, lambda: row(fold, '旧排班 39').is_visible() and len(titles(fold)) == 43)
            check(f'{w}×{h}：停着四十条，一打开整屏都是在用的，下次几点近的在前；停着的在下面收成一行，点了才摊开', len(seen) >= least and seen == [f'巡检第 {8 - i} 路' for i in range(len(seen))] and line.endswith(' 9 条在用，40 条停着，3 条已结束') and hid == [False, False] and out and wide(one) <= 0, [seen, line, hid, out]); one.context.close()

    @part
    def opens():
        '点一条，在中间打开它送进的会话'
        ctl(ticks=many()); fresh(pg); mine = used(pg); row(mine, '早班点检提醒').get_by_role('button').click()
        looks = lambda: pg.locator('.wm-ss-two[data-place]').count(); on = until(pg, lambda: flat(pg.locator('.wm-ss-head h2').first.inner_text()) == '巡检记录整理'), T(pg, 'schedules').count(), until(pg, lambda: row(mine, '早班点检提醒').locator('[aria-current=true]').count() == 1); held = [looks()]; shot(pg, 'opened-1366')
        check('点一条，中间打开它送进的那个会话；这一格不关，认得出是哪一条', on == (True, 1, True), on)
        T(pg, 'sessions-machines-toggle').click(); swapped = until(pg, lambda: T(pg, 'schedules').count() == 0 and pg.locator('.wm-mp').count() == 1), button(pg).get_attribute('aria-pressed'); button(pg).click(); back = until(pg, lambda: T(pg, 'schedules').count() == 1 and pg.locator('.wm-mp').count() == 1)
        T(pg, 'schedules-close').click(); shut = until(pg, lambda: pg.locator('.wm-mp').count() == 0), button(pg).get_attribute('aria-pressed')
        check('右边只有一格：点「机器」，换成机器；再点「定时」，换回来；「关闭」关得上', swapped == (True, 'false') and back and shut == (True, 'false'), [swapped, back, shut])
        held.append(looks()); check('开着的时候标着他正看着，页面不自己换到新版；关上就去掉', held == [1, 0], held)

    @part
    def steady():
        '开、关这一格，正看着的那一行不动'
        for n in range(1, 13): ctl(say=[42, 'they' if n % 2 else 'it', f'第{n}段。' + '这一批的读数都核过了，和上一批对得上，差的几处写在表里。' * 8, *(['user'] if n % 2 else [])])
        one = page(); listed(one, '/sessions?s=' + SESSION(42)); at = lambda: one.evaluate(TOP, '第7段。'); until(one, lambda: at() is not None); one.locator('[data-conversation-scroll]').hover()
        one.evaluate("(by) => { document.querySelector('[data-conversation-scroll]').scrollTop += by }", at() - 150 + 30); one.mouse.wheel(0, -30); one.wait_for_timeout(700); width = lambda: one.locator('[data-conversation-scroll]').evaluate('(e) => e.clientWidth')
        # 量的是它在屏幕上的高度：标题栏多了一行，对话那一块矮下来，这一行也不跟着动
        high = lambda: at() + one.locator('[data-conversation-scroll]').evaluate('(e) => e.getBoundingClientRect().top')
        ys, ws, first = [high()], [width()], at()
        for _ in range(2): button(one).click(); one.wait_for_timeout(900); ys.append(high()); ws.append(width())
        check('往上翻着的时候开、关这一格：中间窄了、又宽了，正看着的那一行还在原来的高度', abs(first - 150) < 4 and ws[1] < ws[0] - 60 and ws[2] == ws[0] and max(ys) - min(ys) < 3, [ys, ws]); one.context.close()

    @part
    def refused():
        '读不成的几种'
        button(pg).click(); fresh(pg); mine = yard(pg); had = titles(used(pg)); ctl(noTicks=[502, {'code': 'schedules-failed'}]); fresh(pg); word = until(pg, lambda: re.search(f'那台没读成，过一会儿再看。下面是 {TIME} 读到的。', flat(mine.inner_text())) is not None); shot(pg, 'failed-1366')
        check('这一次没读成：写明没读成，上次读到的还摆着，写着是几点读到的', word and titles(used(pg)) == had and len(had) >= 3, [flat(mine.inner_text())[:200], had])
        seen = []
        for answer in ([501, {'code': 'no-schedules', 'why': 'absent'}], [501, {'code': 'no-schedules', 'why': 'version'}], [404, {}]):
            ctl(noTicks=answer); fresh(pg); pg.wait_for_timeout(200); seen.append([flat(mine.locator('p').first.inner_text()), used(pg).count(), titles(T(pg, 'schedules')), badge(pg)[0]])
        check('没装的、版本不对的、还是旧版的，各写各的；上次读到的不再摆，按钮上也没有数；一台都看不到，不说没有在用的', seen == [['那台没装定时。', 0, [], []], ['那台的定时版本不对，读不出来。', 0, [], []], ['那台的 A2A-NET 还没升级，还看不到它的定时', 0, [], []]], seen)
        ctl(noTicks=None, ticks=[], ticksAlso={}); fresh(pg)
        check('一条都没设的：写明没有', until(pg, lambda: '没有设定时。' in flat(mine.inner_text())) and '没有在用的定时。' in flat(used(pg).inner_text()), [flat(mine.inner_text()), used(pg).count()])
        ctl(ticks=[{**late(), 'id': 's-else', 'title': '周末盘点'}]); fresh(pg); only = until(pg, lambda: '除了上面的，没有别的在用的。' in flat(used(pg).inner_text()))
        check('在用的都摆在上面了：写明没有别的，不写一条都没有', only, flat(used(pg).inner_text()))

    @part
    def front():
        '全景：只摆要看一眼的'
        ctl(ticks=many(1)); own = page(); home(own); lines = texts(own, 'home-timer'); summary = flat(T(own, 'home-summary').inner_text()); shot(own, 'home-1366')
        check('全景上只摆要看一眼的两条，写着出了什么事、哪一台、该在几点；页头那句写着几条', len(lines) == 2 and lines[0].startswith('晚了 1 小时') and '夜班记录归档：该跑没跑' in lines[0] and '周报催办：停下了' in lines[1] and '2 条定时要看一眼' in summary, [lines, summary])
        T(own, 'home-timer-told').nth(1).click(); less = until(own, lambda: len(texts(own, 'home-timer')) == 1), '1 条定时要看一眼' in flat(T(own, 'home-summary').inner_text()); n = len(own.asks)
        T(own, 'home-timer-go').first.click(); there = until(own, lambda: T(own, 'schedules').count() == 1 and titles(T(own, 'schedules-notices')) == ['夜班记录归档']), badge(own); shot(own, 'went-1366')
        check('全景上点了「知道了」，收走一条；「去看」到会话页，这一格开着，刚才收走的这里也不再提', less == (True, True) and there == (True, (['1'], 'danger')), [less, there, own.url])
        check('换一页接着用刚才读到的，不从头再问', len(own.asks) == n, [n, own.asks]); own.context.close()

    @part
    def rhythm():
        '隔多久读一遍'
        one = page(clock=True)
        def settled(): until(one, lambda: not [1 for t in one.flying.values() if time.time() - t < 3]); one.wait_for_timeout(60)
        listed(one); until(one, lambda: len(one.asks) == 1); settled(); counts = [len(one.asks)]
        for ms in (120_000, 120_000, 70_000): one.clock.fast_forward(ms); settled(); one.wait_for_timeout(200); settled(); counts.append(len(one.asks))
        check('打开读一遍；四分钟里不再问，过了五分钟再读一遍', counts == [1, 1, 1, 2], counts); one.context.close()

    @part
    def fits():
        '放得下、点得中、看得清'
        ctl(ticks=many(1), ticksAlso={'total': 9, 'unread': 2}); pg.context.close()
        for w, h, dark in ((1366, 768, False), (1366, 768, True), (1093, 614, False), (1093, 614, True)):
            one = page(w, h, dark); listed(one, '/sessions?timers=1'); until(one, lambda: T(one, 'schedules-notices').count() == 1); one.wait_for_timeout(300); size = f'{w}×{h}{"深色" if dark else ""}'
            head = one.evaluate(SMALL, '[data-testid=schedules]') + [x for x in one.evaluate(SMALL, '.wm-page') if x[1] < 32 or x[2] < 32]; cut = T(one, 'schedules').evaluate('(e) => [e, ...e.querySelectorAll("*")].filter((x) => x.scrollWidth - x.clientWidth > 1 && getComputedStyle(x).overflowX !== "visible").map((x) => x.className)')
            check(f'{size}：页头和这一格放得下，不横滚，按钮都点得中', wide(one) <= 0 and head == [] and cut == [] and one.evaluate("document.documentElement.dataset.theme || 'light'") == ('dark' if dark else 'light'), [wide(one), head, cut]); shot(one, f'pane-{w}{"-dark" if dark else ""}')
            if not dark:
                top = one.evaluate('() => [document.querySelector(".wm-top").offsetHeight, document.querySelectorAll("[data-testid=sessions-many] > button").length]')
                check(f'{size}：页头多了「定时」和它的件数，还是一行，不占下面的地方', top[0] <= 60 and top[1] >= 3, top)
                check(f'{size}：深浅两色都看得清', pale_in_both(one, '[data-testid=schedules]') == [], pale_in_both(one, '[data-testid=schedules]'))
                left = one.locator('[aria-label=会话清单]').is_visible(); T(one, 'schedules-close').click(); back = until(one, lambda: one.locator('[aria-label=会话清单]').is_visible())
                check(f'{size}：{"左边的清单还在" if w > 1280 else "窄的时候左边的清单让开，关上就回来"}', left == (w > 1280) and back, [left, back])
            home(one); T(one, 'home-timer').last.scroll_into_view_if_needed(); one.wait_for_timeout(200); level = one.evaluate("() => [...document.querySelectorAll('[data-testid=home-timer] .wm-talk-who')].map((e) => { const mid = [...e.children].map((x) => { const r = x.getBoundingClientRect(); return (r.top + r.bottom) / 2 }); return Math.round((Math.max(...mid) - Math.min(...mid)) * 10) / 10 })")
            if not dark: check(f'{size}：全景那一行里，签、图标、来源、哪一台，在一条线上', len(level) == 2 and max(level) <= 1.5, level)
            check(f'{size}：全景那一块放得下、点得中{"" if dark else "，深浅两色都看得清"}', T(one, 'home-timer').count() == 2 and wide(one) <= 0 and one.evaluate(SMALL, '[data-testid=home-timers]') == [] and (dark or pale_in_both(one, '[data-testid=home-timers]') == []), [texts(one, 'home-timer'), wide(one), one.evaluate(SMALL, '[data-testid=home-timers]')]); shot(one, f'home-{w}{"-dark" if dark else ""}'); one.context.close()

    @part
    def crowded():
        '开着这一格，中间会话的标题栏'
        can = ['read', 'say', 'stop', 'steer', 'queue', 'recall', 'rename', 'model', 'goal', 'lets']; far = 'claude-code:c4'
        ctl(ticks=many(1), chats=True, native=True, heard=True, lets=True, away={'state': 'working', 'can': can, 'mtimeMs': int(time.time() * 1000)}, live=[far, {'state': 'working'}])
        for w, h in ((1366, 768), (1280, 720), (1440, 900), (1093, 614)):
            for sid, least in ((far, 5), (SESSION(1), 4)):
                one = page(w, h); listed(one, '/sessions?timers=1&s=' + sid); T(one, 'session-pin').wait_for(); T(one, 'session-stop').wait_for(); one.wait_for_timeout(400)
                it = one.evaluate("""() => { const h = document.querySelector('.wm-ss-head'), box = h.getBoundingClientRect(), name = h.querySelector('h2'), all = [...h.querySelectorAll('button, a.ant-btn')].filter((b) => b.getBoundingClientRect().width);
                  return { n: all.length, cut: all.filter((b) => { const r = b.getBoundingClientRect(); return r.left < box.left || r.right > box.right || r.bottom > box.bottom || b.scrollWidth > b.clientWidth + 1 }).map((b) => b.innerText), name: [name.clientWidth, name.scrollWidth] } }""")
                check(f'{w}×{h} 开着这一格，{"别的电脑上的窗口" if sid == far else "DSH 的会话"}在干活：名字认得出，标题栏上的按钮一个都没被切掉', it['n'] >= least and it['cut'] == [] and it['name'][0] >= min(it['name'][1], 96) and one.evaluate(SMALL, '.wm-ss-head') == [] and wide(one) <= 0, [it, one.evaluate(SMALL, '.wm-ss-head')]); shot(one, f'crowded-{w}-{"far" if sid == far else "dsh"}'); one.context.close()

    @part
    def person():
        '普通员工'
        one = page(who=cfg['person']); one.goto(M + '/'); T(one, 'home-summary').wait_for(); one.wait_for_timeout(1200); at_home = T(one, 'home-timers').count(); one.goto(M + '/sessions?timers=1'); one.wait_for_timeout(1500); node = every[0].asks[0]
        no = one.evaluate("(n) => fetch('/api/node-sessions/schedules?node=' + n).then((r) => r.status)", node)
        check('普通员工：全景、会话页都没有这一块，页面一次都不去问；自己去问接口，不给', at_home == 0 and button(one).count() == 0 and T(one, 'schedules').count() == 0 and [a for a in one.asks if a != node] == [] and len(one.asks) == 1 and no == 403, [at_home, button(one).count(), one.asks, no]); one.context.close()
    check('别处的地址一次也没去连，页面没有出错', outside == [] and all(x.errors == [] for x in every), [outside[:3], [x.errors[:2] for x in every if x.errors]])
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception: fail += 1; traceback.print_exc()
print(f'\nsession-timers-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
