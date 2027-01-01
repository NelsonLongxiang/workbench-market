# -*- coding: utf-8 -*-
"""会话页里换模型和思考等级、那台还没开通的先开通（只给市场属主）浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-model-browser.py
  · 没开通的：「发出」旁边写着在用哪个，点「开通换模型」，要他点的几样、各管什么、要对的短码都写明；去那台自己的页面上点「允许」，回来自己就好，打了一半的字还在；
  · 点了「拒绝」的写明，能再要一次；都点了小窗自己收起来；小窗先关了、过一会儿才点的也算；
  · 换：只列放行的那一家，能选档的选档；换成了写明几时起算、还改了什么；在干活的也能换；没换成的写为什么，写着的还是原来那个；
  · 答复丢在半路的不会换两遍；在它自己那边换过的，这里跟着改；那台收回了，又回到「开通换模型」；
  · 别家的只写着在用哪个；那台版本旧的写明要升级，别的几样不去要；两档桌面视口都点得中、看得清；
  · 别的电脑上开着的 Claude Code 窗口：还换不了的点开写着为什么、去哪换；能换的和自己的会话一样点一下就换，头一次从这个浏览器去换的要他先在那台点「允许」；写明多花多少、几时起用；在那边换过的这里跟着改。"""
import json, sys, time, traceback, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M, JIA = cfg['base'], cfg['sites']['甲']
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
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

NIGHT, STORE, ROUND, STOCK, CODEX = '夜班交接记录', '备件领用登记', '巡检记录整理', '备件库存核对', '巡检脚本复核'   # 甲的 41、42、正在干活的 1；乙（旧版）的一个；另一台的 Codex
CHAT = 'codex:019b67d2-1071-70a6-b254-0123456789ab'
AFTER = '从它下一次请求起生效，这台以后新开的会话也用它'
UPGRADE = '那台的 A2A-NET 还没升级，还给不了这一样'
def uses(n, model=None, effort=None, provider='workshop'): ctl(uses=[n, model and {'provider': provider, 'model': model, **({'effort': effort} if effort else {})}])
changes = lambda: [x for x in ctl()['made'] if 'provider' in x]
asked = lambda: ctl()['wanted']

def walk(p):
    b = p.chromium.launch(); outside = []
    def page(who, w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', JIA + '/__dsh_a2a_nexus/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.clock.install()
        pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg
    row = lambda pg, name: pg.get_by_test_id('session-row').filter(has=pg.locator('b', has_text=name)).first
    box, seat, trigger = lambda pg: pg.locator('[data-composer-input]').first, lambda pg: pg.get_by_test_id('seat-conversation-model'), lambda pg: pg.locator('[data-composer-card] button[aria-haspopup=menu]')
    menu, dialog, rows = lambda pg: pg.locator('[role=menu]').first, lambda pg: pg.get_by_role('dialog'), lambda pg: pg.get_by_test_id('open-hands-row')
    states = lambda pg: rows(pg).evaluate_all('(all) => all.map((e) => e.dataset.state)')
    note, go = lambda pg: ' '.join(pg.get_by_test_id('seat-conversation-receipt').all_inner_texts()), lambda pg: pg.get_by_test_id('open-hands-go')
    label = lambda pg: ' '.join(trigger(pg).inner_text().split()) if trigger(pg).count() else ''
    toasts = lambda pg: ' '.join(pg.locator('.ant-message-notice').all_inner_texts())
    def at(pg, name):
        """点开一个会话，等它的输入框和模型那一处都摆好"""
        row(pg, name).click(); until(pg, lambda: pg.locator('.wm-ss-head h2').all_inner_texts() == [name] and box(pg).count() == 1); until(pg, lambda: seat(pg).count() + trigger(pg).count() == 1, 3000); pg.wait_for_timeout(200)
    def ticks(pg, ms=2_600): pg.wait_for_timeout(150); pg.clock.fast_forward(ms); pg.wait_for_timeout(500)
    def there(pg, *what):
        """去那台自己的页面，照先后点「允许」「拒绝」；回去的时候关掉"""
        with pg.context.expect_page() as other: go(pg).click()
        its = other.value; its.wait_for_load_state(); first = its.inner_text('body')
        for one in what: its.get_by_text(one, exact=True).first.click(); its.wait_for_load_state()
        its.close(); return first
    def pick(pg, *names):
        """点开菜单，一层一层点下去"""
        fold(pg); trigger(pg).click(); menu(pg).wait_for()
        for name in names: menu(pg).locator('button').filter(has_text=name).first.click(); pg.wait_for_timeout(150)
    lines = lambda pg: [x for x in menu(pg).inner_text().split('\n') if x]
    fold = lambda pg: menu(pg).count() and (trigger(pg).click(), until(pg, lambda: menu(pg).count() == 0), pg.wait_for_timeout(200))
    ctl(asks=True, chats=True, native=True, live=[CHAT, {'state': 'working', 'model': 'gpt-synthetic-5', 'effort': 'xhigh'}]); uses(41, 'pump-3', 'high'); uses(1, 'pump-3', 'low')

    # —— 还没开通 ——
    pg = page(cfg['owner']); pg.goto(M + '/sessions'); pg.get_by_test_id('session-row').first.wait_for(); at(pg, NIGHT)
    send = pg.locator('[data-composer-card] [aria-label*=发送]:visible').bounding_box(); mine = seat(pg).locator('button').bounding_box(); start = len(asked())
    check('没开通的：「发出」旁边写着它在用哪个模型、哪一档，边上是「开通换模型」；看一眼不去要什么', seat(pg).inner_text().split('\n') == ['pump-3 · high', '开通换模型'] and trigger(pg).count() == 0 and mine['height'] >= 32 and abs(mine['y'] + mine['height'] / 2 - send['y'] - send['height'] / 2) < 6 and mine['x'] + mine['width'] <= send['x'] and start == 2, [seat(pg).all_inner_texts(), mine, send, asked()])
    box(pg).click(); pg.keyboard.type('先别动三号泵'); box(pg).evaluate('(e) => { e.mark = 1 }'); seat(pg).locator('button').click(); until(pg, lambda: states(pg) == ['waiting'] * 3); text = dialog(pg).inner_text(); cards = [x.inner_text().split('\n') for x in rows(pg).all()]
    check('点开写明要他点哪几样、各管什么、要对的短码；十分钟内有效、管一年、到哪里收回；向那台要的就是这三样，都是一年', cards == [['你本人说话、换模型、重置会话', '只有你登录着的时候能用', 'P3WD-6JYB', '等你点'], ['看会话文件夹里的文件', '只能看，不能改也不能删', 'H8LF-5ZSU', '等你点'], ['看会话、替人发话', '早就开着的，这次续到一年', '7KQM-2HXA', '等你点']]
          and '开通换模型 · ' in text and '十分钟内点有效' in text and '开通以后都管一年' in text and '「已签发的属主委托」里点「吊销」' in text
          and asked()[start:] == [{'name': '工作台市场：你本人说话、换模型、重置会话', 'scope': ['session.owner-voice', 'session.model', 'session.reset'], 'days': 365}, {'name': '工作台市场：看会话文件夹里的文件，只能看', 'scope': ['session.files'], 'days': 365}, {'name': 'WorkBench Market seat sessions', 'scope': ['session.list', 'session.read', 'session.prompt', 'session.stop'], 'days': 365}], [cards, text, asked()[start:]])
    link = go(pg).get_attribute('href'); its = there(pg, '允许'); ticks(pg); one = states(pg)
    check('「去那台点「允许」」开的是那台自己的页面，短码对得上；点了第一样，回来就写着开通了，菜单马上能用，打了一半的字还在、窗口没有重来', link.startswith(JIA + '/__dsh_a2a_nexus/?pairing=') and all(c in its for c in ('P3WD-6JYB', 'H8LF-5ZSU', '7KQM-2HXA')) and one == ['approved', 'waiting', 'waiting'] and until(pg, lambda: label(pg) == 'Pump 3 High') and seat(pg).count() == 0
          and box(pg).inner_text() == '先别动三号泵' and box(pg).evaluate('(e) => e.mark') == 1, [link, its, one, label(pg), box(pg).inner_text()])
    there(pg, '拒绝'); ticks(pg); two = states(pg), rows(pg).nth(1).inner_text().split('\n'); n = len(asked()); rows(pg).nth(1).get_by_role('button', name='再要一次').click(); until(pg, lambda: states(pg) == ['approved', 'waiting', 'waiting']); again = asked()[n:]
    check('点了「拒绝」的写明没有允许，能再要一次，只要这一样；开通了的那一样照旧', two == (['approved', 'denied', 'waiting'], ['看会话文件夹里的文件', '在那边点了「拒绝」。', '再要一次', '没有允许']) and [x['scope'] for x in again] == [['session.files']], [two, again, states(pg)])
    there(pg, '允许', '允许'); ticks(pg); shut = until(pg, lambda: dialog(pg).count() == 0); word = toasts(pg); node = next(x for x in pg.evaluate("fetch('/api/node-sessions').then((r) => r.json())")['nodes'] if x['url'] == JIA)
    check('都点了，小窗自己收起来，说一句怎么换；早就开着的那份从现在起也管一年', shut and '开通了。点「发出」旁边的模型名字，就能换。' in word and node['hands'] and node['files'] and node['voice'] and node['until'] is not None, [shut, word, node])

    # —— 换 ——
    trigger(pg).click(); menu(pg).wait_for(); root = lines(pg); menu(pg).get_by_role('menuitem').first.click(); pg.wait_for_timeout(200); models = lines(pg); fold(pg)
    check('菜单里先是模型和思考等级两行，写明换了几时起算、还改了什么；往里只列放行的那一家', root == ['模型', 'Pump 3', '思考等级', 'High', '换了' + AFTER] and models == ['workshop', 'Pump 3', 'Pump 3 mini'], [root, models])
    n = len(changes()); pick(pg, '思考等级', 'Max'); done = until(pg, lambda: note(pg) != ''); sent = changes()[n:]
    check('换一档：那边收到的就是这一档，算他本人点的；写明换成了什么、几时起算；菜单收起来，写着的跟着变，打了一半的字还在', done and note(pg) == f'换好了，现在用 Pump 3 · Max。{AFTER}。' and label(pg) == 'Pump 3 Max' and menu(pg).count() == 0 and box(pg).inner_text() == '先别动三号泵'
          and len(sent) == 1 and [sent[0][k] for k in ('id', 'provider', 'model', 'effort')] == [cfg['talk'][:-2] + '41', 'workshop', 'pump-3', 'max'] and sent[0]['speaker']['kind'] == 'owner', [note(pg), label(pg), sent])
    n = len(changes()); pick(pg, '模型', 'Pump 3 mini'); until(pg, lambda: label(pg) == 'Pump 3 mini'); sent = changes()[n:]; trigger(pg).click(); menu(pg).wait_for(); flat = lines(pg); fold(pg)
    check('换成不分档的那个：不带档；菜单里也就没有思考等级那一行', len(sent) == 1 and sent[0]['model'] == 'pump-3-mini' and 'effort' not in sent[0] and '现在用 Pump 3 mini。' in note(pg) and '思考等级' not in flat, [sent, flat, note(pg)])
    ctl(refusals=[[409, 'model-unavailable']]); pick(pg, '模型', 'Pump 3'); no = until(pg, lambda: note(pg) == '模型没有换：那台现在用不了这个模型。'); pg.wait_for_timeout(400)
    check('没换成的：为什么写在输入框上面，写着的还是原来那个', no and label(pg) == 'Pump 3 mini', [note(pg), label(pg)]); fold(pg)
    ctl(refusals=['lost']); n = len(changes()); pick(pg, '模型', 'Pump 3')
    for _ in range(4): ticks(pg, 3_100)
    sent = changes()[n:]; back = until(pg, lambda: label(pg) == 'Pump 3 High')
    check('换成了、答复丢在半路：拿同一个编号再问，不会换两遍，写着的是那台答的', back and len(sent) >= 2 and len({x['request_id'] for x in sent}) == 1 and note(pg).startswith('换好了，现在用 Pump 3 · High。'), [sent, note(pg), label(pg)])
    uses(41, 'pump-3', 'low'); ticks(pg, 31_000); far = until(pg, lambda: label(pg) == 'Pump 3 Low')
    check('在它自己那边换过的，这里跟着改', far, [label(pg)])
    at(pg, ROUND); busy = '在干活' in pg.locator('.wm-ss-head').inner_text(); n = len(changes()); pick(pg, '思考等级', 'High'); made = until(pg, lambda: label(pg) == 'Pump 3 High'); sent = changes()[n:]
    check('在干活的也能换', busy and made and [x['id'] for x in sent] == [cfg['talk']] and f'{AFTER}。' in note(pg), [busy, label(pg), sent, note(pg)])
    uses(42, 'rotor-9', None, 'elsewhere'); at(pg, STORE); was = label(pg); pick(pg, '模型'); listed = lines(pg); menu(pg).get_by_title('Pump 3', exact=True).click(); until(pg, lambda: label(pg) == 'Pump 3 High'); pick(pg, '模型'); left = lines(pg); fold(pg)
    check('它现在用着没放行的那一家：照实写着是哪个；换走以后，菜单里就没有那一家了', was == 'rotor-9' and listed == ['workshop', 'Pump 3', 'Pump 3 mini', 'elsewhere', 'rotor-9'] and left == ['workshop', 'Pump 3', 'Pump 3 mini'], [was, listed, left])

    late, hold = [], [1]; at(pg, NIGHT); pg.route('**/api/node-sessions/model?*', lambda r: late.append(r) if hold else r.fallback()); at(pg, STORE); trigger(pg).click(); card = pg.locator('[id$="-menu"]'); card.wait_for(); early = [label(pg), card.inner_text()]
    hold.clear(); [r.continue_() for r in late]; came = until(pg, lambda: menu(pg).is_visible() and 'Pump 3' in menu(pg).inner_text()); listed = lines(pg); menu(pg).get_by_title('Pump 3 mini', exact=True).click(); made = until(pg, lambda: label(pg) == 'Pump 3 mini')
    check('有哪些还没读到就点开的：先写着正在读；读到了自己列出来，点一个就换', len(late) > 0 and all('正在' in x for x in early) and came and listed == ['workshop', 'Pump 3', 'Pump 3 mini'] and made, [len(late), early, listed, label(pg)])

    # —— 收回了；先关小窗、过一会儿才点 ——
    at(pg, NIGHT); ctl(voice=False); pick(pg, '思考等级', 'Max'); no = until(pg, lambda: note(pg) == '这台还没开通换模型，或者收回了。没有换。'); back = until(pg, lambda: seat(pg).count() == 1 and '开通换模型' in seat(pg).inner_text())
    check('在那台上收回了：写明没有换，旁边又是「开通换模型」，写着在用哪个', no and back and trigger(pg).count() == 0 and seat(pg).inner_text().split('\n')[0] == 'pump-3 · low', [note(pg), seat(pg).all_inner_texts()])
    ctl(asks=False); ctl(voice=True); ctl(asks=True); seat(pg).locator('button').click(); until(pg, lambda: states(pg) == ['waiting']); one = rows(pg).count(); href = go(pg).get_attribute('href'); dialog(pg).get_by_role('button', name='先不开').click(); gone = until(pg, lambda: dialog(pg).count() == 0); ticks(pg); still = seat(pg).count() == 1
    its = pg.context.new_page(); its.goto(href); its.get_by_text('允许', exact=True).click(); its.wait_for_load_state(); its.close(); ticks(pg); late = until(pg, lambda: label(pg) == 'Pump 3 Low')
    check('只再要收回的那一样；小窗先关了，过一会儿才去点的也算，菜单自己回来', one == 1 and gone and still and late, [one, gone, still, label(pg)])

    # —— 别家的；那台版本旧 ——
    at(pg, CODEX); word = seat(pg).inner_text(); why = seat(pg).locator('span').get_attribute('title')
    check('别家的只写着在用哪个，没有按钮，悬停写着去哪里换', word == 'gpt-synthetic-5 · xhigh' and why == 'gpt-synthetic-5 · xhigh。要换，在它自己的窗口里换' and seat(pg).locator('button').count() == 0 and trigger(pg).count() == 0, [word, why])
    at(pg, STOCK); word = seat(pg).inner_text(); seat(pg).locator('button').click(); until(pg, lambda: states(pg) == ['failed']); card = rows(pg).first.inner_text().split('\n'); off = go(pg).is_disabled() or go(pg).get_attribute('href') is None
    check('那台版本旧、说不出用哪个的，只有按钮；点了写明那台要升级，别的几样不去要，没有白跑一趟的链接', word == '开通换模型' and card == ['你本人说话、换模型、重置会话', UPGRADE, '再要一次', '没要成'] and rows(pg).count() == 1 and off, [word, card, rows(pg).count(), off])
    dialog(pg).get_by_role('button', name='关掉').click(); until(pg, lambda: dialog(pg).count() == 0)
    check('没有脚本错误，没有往外面去的请求', not pg.errors and outside == [], [pg.errors, outside]); pg.context.close()

    # —— 两档桌面视口：小窗、那一处、菜单 ——
    CALM = "() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity)"
    IN = "(e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }"
    WIDE = "() => [...document.querySelectorAll('.wm-main, .wm-ss-chat, [data-composer-card], .ant-modal-body')].every((e) => e.scrollWidth <= e.clientWidth)"
    for w, h in [(1366, 768), (1093, 614)]:
        ctl(voice=False); pg = page(cfg['owner'], w, h); pg.goto(f"{M}/sessions?node={node['id']}&s={cfg['talk'][:-2]}41"); pg.get_by_test_id('session-row').first.wait_for(); at(pg, NIGHT); until(pg, lambda: seat(pg).count() == 1); ctl(asks=False); ctl(voice=True); ctl(asks=True)
        until(pg, lambda: pg.evaluate(CALM)); closed = pg.evaluate(SMALL, '.wm-ss-chat'), pale_in_both(pg, '.wm-ss-chat'), pg.evaluate(WIDE); seat(pg).locator('button').click(); until(pg, lambda: states(pg) == ['waiting']); pg.wait_for_timeout(400); until(pg, lambda: pg.evaluate(CALM))
        small, pale, fits, wide = pg.evaluate(SMALL, '.ant-modal'), pale_in_both(pg, '.ant-modal'), dialog(pg).locator('.ant-modal-content').evaluate(IN), pg.evaluate(WIDE)
        check(f'{w}×{h}：「开通换模型」和小窗都点得中，整个看得见，不横着滚，浅色深色都看得清', closed[0] == small == [] and closed[1] == pale == [] and fits and closed[2] and wide, [closed, small[:5], pale[:5], fits, wide])
        there(pg, '允许'); ticks(pg); named = until(pg, lambda: dialog(pg).count() == 0 and label(pg) == 'Pump 3 Low'); pg.wait_for_timeout(400); trigger(pg).click(); menu(pg).wait_for(); pg.wait_for_timeout(300); until(pg, lambda: pg.evaluate(CALM)); root = lines(pg); fits = [menu(pg).evaluate(IN)]; small, pale = pg.evaluate(SMALL, '[role=menu]'), pale_in_both(pg, '[role=menu]')
        check(f'{w}×{h}：打开这个会话的时候那台已经收回了、没读到的，点了「允许」，写着的自己变成它在用的那个，菜单点开是模型和思考等级两行', named and root[:4] == ['模型', 'Pump 3', '思考等级', 'Low'], [named, label(pg), root])
        menu(pg).get_by_role('menuitem').first.click(); pg.wait_for_timeout(250); fits.append(menu(pg).evaluate(IN)); pale += pale_in_both(pg, '[role=menu]'); fold(pg); line = [trigger(pg).bounding_box(), pg.locator('[data-composer-card] [aria-label*=发送]:visible').bounding_box(), box(pg).bounding_box()]
        check(f'{w}×{h}：菜单整个看得见、点得中、看得清；模型名字、输入框、「发出」在一行里', all(fits) and small == [] and pale == [] and line[0]['height'] >= 32 and line[2]['x'] + line[2]['width'] <= line[0]['x'] + 1 and line[0]['x'] + line[0]['width'] <= line[1]['x'] + 1 and abs(line[0]['y'] - line[1]['y']) < 8, [fits, small[:5], pale[:5], line])
        check(f'{w}×{h}：没有脚本错误，没有往外面去的请求', not pg.errors and outside == [], [pg.errors, outside]); pg.context.close()

    # —— 别的电脑上开着的 Claude Code 窗口 ——
    PLAN, C4, COST = '装配图校对', 'claude-code:c4', '换模型的话，下一句会把整段对话重新读一遍，慢一些、多用额度。'
    THERE = '现在就要换：去它自己的窗口里打 /model，模型和思考等级都在那里选。'
    ABLE = ['read', 'say', 'steer', 'queue', 'stop']
    def window(*can, **more): ctl(away={'state': 'idle', 'can': [*ABLE, *can], **more})
    def holds(kind, effort, writes=None): ctl(uses=[C4, {'provider': 'claude-code', 'model': kind, 'name': f'{kind.capitalize()} 9.1', **({'effort': effort} if effort else {}), 'writes': writes or f'claude-{kind}-9-1'}])
    why, line, quit = lambda pg: pg.get_by_test_id('seat-conversation-model-why'), lambda pg: pg.get_by_test_id('seat-conversation-confirm'), lambda pg: line(pg).get_by_role('button', name='不等了')
    def look(pg):
        """开着会话页，数一数为模型问过市场几次"""
        pg.goto(M + '/sessions'); pg.get_by_test_id('session-row').first.wait_for(); looks = []; pg.on('request', lambda r: '/api/node-sessions/model' in r.url and looks.append(r.method)); at(pg, PLAN); return looks
    ctl(touches=[]); holds('opus', 'medium')
    for w, h in [(1366, 768), (1093, 614)]:
        window(cannot={'model': 'older'}); pg = page(cfg['owner'], w, h); looks = look(pg); sign = seat(pg).locator('button'); until(pg, lambda: seat(pg).inner_text() == 'Opus 9.1 · medium'); word = [seat(pg).inner_text(), sign.get_attribute('aria-expanded'), trigger(pg).count()]
        sign.click(); why(pg).wait_for(); said = why(pg).inner_text().split('\n'); shows = [why(pg).evaluate(IN), pg.evaluate(SMALL, '.wm-ss-chat'), pale_in_both(pg, '.wm-chat-model-why'), pg.evaluate(WIDE), sign.get_attribute('aria-expanded')]
        above = why(pg).bounding_box()['y'] + why(pg).bounding_box()['height'] <= sign.bounding_box()['y']; box(pg).click(); gone = until(pg, lambda: why(pg).count() == 0)
        check(f'{w}×{h}：那台还没升级的窗口，按钮照样在，写着在用哪个；点开写明要等升级、现在要换去哪；整个看得见、点得中、看得清，点别处就收；一次都没去问那台', word == ['Opus 9.1 · medium', 'false', 0] and [x for x in said if x] == ['要等那台电脑升级，才能从这里换。', THERE] and shows == [True, [], [], True, 'true'] and above and gone and looks == [], [word, said, shows, above, gone, looks])
        window('model'); ticks(pg, 31_000); turned = until(pg, lambda: label(pg) == 'Opus 9.1 medium') and seat(pg).count() == 0; pg.wait_for_timeout(300); trigger(pg).click(); menu(pg).wait_for(); pg.wait_for_timeout(300); until(pg, lambda: pg.evaluate(CALM)); root = lines(pg)
        fits, small, pale, wide = [menu(pg).evaluate(IN)], pg.evaluate(SMALL, '[role=menu]'), pale_in_both(pg, '[role=menu]'), menu(pg).evaluate('(e) => e.scrollWidth <= e.clientWidth')
        menu(pg).get_by_role('menuitem').first.click(); pg.wait_for_timeout(250); kinds = lines(pg); fits.append(menu(pg).evaluate(IN)); fold(pg)
        check(f'{w}×{h}：那台升级了，按钮自己变成菜单：能换的几种，在用的那个写着是哪一版；点之前写明只换这一个、换模型多花多少；整个看得见、点得中、看得清', turned and root == ['模型', 'Opus 9.1', '思考等级', 'medium', '只换这一个会话。' + COST] and kinds == ['Claude Code', 'Opus 9.1', 'Fable', 'Sonnet'] and all(fits) and small == [] and pale == [] and wide, [turned, root, kinds, fits, small[:5], pale[:5], wide])
        check(f'{w}×{h}：窗口这一段没有脚本错误，没有往外面去的请求', not pg.errors and outside == [], [pg.errors, outside])
        if w == 1366: pg.context.close()
    # 头一次从这个浏览器去换：先不等，再换一次、去那台点了「允许」
    n, sent = len(changes()), lambda: changes()[n:]
    box(pg).click(); pg.keyboard.type('先别动三号泵'); pick(pg, '思考等级', 'high'); line(pg).wait_for(); asks = ' '.join(line(pg).inner_text().split()); shut = until(pg, lambda: menu(pg).count() == 0); shows = [line(pg).evaluate(IN), pg.evaluate(SMALL, '.wm-chat-confirm'), pale_in_both(pg, '.wm-chat-confirm')]
    check('头一次从这个浏览器去换那个窗口：写明要在那台点「允许」、短码是什么、点了模型自动换好；菜单收起来不盖着它，打了一半的字还在', asks == '第一次从这个浏览器给它换模型，要你点一下：那台电脑上弹出了一个框，短码是 HKMQ 就点「允许」，模型自动换好 不等了' and shut and shows == [True, [], []] and box(pg).inner_text() == '先别动三号泵', [asks, shut, shows, box(pg).inner_text()])
    quit(pg).click(); no = until(pg, lambda: note(pg) == '没有再等，没有换。'); pg.wait_for_timeout(300); one = len({x['request_id'] for x in sent()})
    check('点「不等了」：写明没有换，写着的还是原来那个，不再去问', no and line(pg).count() == 0 and label(pg) == 'Opus 9.1 medium' and one == 1, [note(pg), line(pg).count(), label(pg), sent()])
    n = len(changes()); pick(pg, '思考等级', 'high'); line(pg).wait_for(); ctl(allow=True); ticks(pg, 3_100); done = until(pg, lambda: label(pg) == 'Opus 9.1 high'); got = sent()
    check('在那台点了「允许」：不用再点，自己换好；写明现在用哪个；那台收到的是同一下，写着是他本人、是哪个浏览器', done and note(pg) == '换好了，现在用 Opus 9.1 · high。' and line(pg).count() == 0 and len(got) >= 2 and len({x['request_id'] for x in got}) == 1 and [got[-1][k] for k in ('id', 'provider', 'model', 'effort')] == [C4, 'claude-code', 'opus', 'high'] and got[-1]['speaker']['kind'] == 'owner' and got[-1]['browser']['name'], [note(pg), label(pg), got])
    window('model', state='working'); ticks(pg, 31_000); n = len(changes()); pick(pg, '模型', 'Fable'); done = until(pg, lambda: label(pg) == 'Fable 9.1 high'); got = sent()
    check('它在忙的时候换模型：点一下就换，不再问「允许」；写明从它的下一步起用新的，思考等级没变就不提', done and note(pg) == '换好了，换成 Fable 9.1 · high：从它的下一步起用新的。' and len(got) == 1, [note(pg), label(pg), got])
    looks = []; pg.on('request', lambda r: r.method == 'GET' and '/api/node-sessions/model' in r.url and looks.append(r.url)); ticks(pg, 16_000); calm = [label(pg), len(looks)]; holds('fable', 'high'); ticks(pg, 16_000); pg.wait_for_timeout(300); calm += [label(pg), len(looks)]
    check('刚换完，窗口里只写着名字：和写着的一样，不去多问；它答过一句、写成全的编号，还是这一个', calm[:2] == ['Fable 9.1 high', 0] and calm[2] == 'Fable 9.1 high' and calm[3] <= 1, calm)
    holds('opus', None); ticks(pg, 16_000); bare = until(pg, lambda: label(pg) == 'Opus 9.1 默认'); n = len(changes()); pick(pg, '思考等级', 'medium'); done = until(pg, lambda: label(pg) == 'Opus 9.1 medium'); got = sent()
    check('在那边刚换了模型、还没说在用哪一档的：写「默认」，不写成默认的是哪一档；点的正是那一档，也真的去换', bare and done and len(got) == 1 and got[0]['effort'] == 'medium', [bare, label(pg), note(pg), got])
    holds('sonnet', 'max'); ticks(pg, 16_000); far = until(pg, lambda: label(pg) == 'Sonnet 9.1 max')
    check('在它自己的窗口里换过的，这里跟着改', far, [label(pg)])
    window('model'); ticks(pg, 31_000); ctl(refusals=[[409, 'window', {'why': 'draft'}]]); pick(pg, '模型', 'Opus'); no = until(pg, lambda: note(pg) == '那个窗口里有你打了一半没发的字，先去发掉或删掉。没有换。'); pg.wait_for_timeout(400)
    check('那个窗口这会儿动不了：写明为什么、没有换，写着的还是原来那个', no and label(pg) == 'Sonnet 9.1 max', [note(pg), label(pg)]); fold(pg)
    until(pg, lambda: toasts(pg) == '', 8000); ctl(refusals=[[503, 'model-unconfirmed']]); holds('opus', 'max'); pick(pg, '模型', 'Opus'); said = until(pg, lambda: note(pg) == '按了换，还没看到它换过来。看看写着的是哪个，没变就再点一次。'); real = until(pg, lambda: label(pg) == 'Opus 9.1 max')
    check('键按下去了、没读回来的：不说换了也不说没换，菜单收起来，不弹「操作失败」；马上再问一遍，写着的是它现在用的', said and real and menu(pg).count() == 0 and '失败' not in toasts(pg), [note(pg), label(pg), toasts(pg)])
    until(pg, lambda: toasts(pg) == '', 8000); window(cannot={'model': 'dialog'}); pick(pg, '思考等级', 'low'); no = until(pg, lambda: note(pg).endswith('没有换。')); turned = until(pg, lambda: seat(pg).count() == 1); at_once = [note(pg), seat(pg).all_inner_texts()]; seat(pg).locator('button').click(); why(pg).wait_for(); said = why(pg).inner_text(); box(pg).click(); until(pg, lambda: why(pg).count() == 0)
    check('窗口里弹着框的时候去换：写明没有换；菜单马上变成写着为什么的那一处，不用等下一轮清单；点开写先答了它，不叫人去打 /model', no and turned and at_once[1] == ['Opus 9.1 · max'] and '框' in at_once[0] and said == '它的窗口里弹着一道题，或者一个要你点的框。先答了它，就能从这里换。', [at_once, said])
    window('model'); ctl(touches=['open', 'new']); ticks(pg, 31_000); until(pg, lambda: trigger(pg).count() == 1); at(pg, NIGHT); at(pg, PLAN); until(pg, lambda: label(pg) == 'Opus 9.1 max'); trigger(pg).click(); menu(pg).wait_for(); more = lines(pg)[-1]; fold(pg)
    check('换了还动到别的，点之前写明动到哪些', more == '换了以后，这台电脑以后新开的会话也用它，这台电脑上别的开着的会话也跟着换。' + COST, more)
    check('别的电脑上的窗口走完：没有脚本错误，没有往外面去的请求', not pg.errors and outside == [], [pg.errors, outside]); pg.context.close()

    pg = page(cfg['person']); pg.goto(M + '/'); pg.get_by_test_id('home-summary').wait_for(); no = [pg.evaluate("([to, body]) => fetch(to, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status)", x) for x in
        [[f"/api/node-sessions/model?node={node['id']}&session={cfg['talk']}", None], ['/api/node-sessions/model', {'node': node['id'], 'session': cfg['talk'], 'provider': 'workshop', 'model': 'pump-3', 'own': True, 'request_id': 'a' * 32}], [f"/api/node-sessions/model?node={node['id']}&session={C4}", None], ['/api/node-sessions/model', {'node': node['id'], 'session': C4, 'provider': 'claude-code', 'model': 'opus', 'own': True, 'request_id': 'b' * 32}], ['/api/node-sessions/pair', {'action': 'start', 'use': 'hands', 'node': node['id']}]]]
    check('普通员工：看不到、换不了，也要不来', no == [403] * 5, no)
    b.close()
try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nsession-model-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
