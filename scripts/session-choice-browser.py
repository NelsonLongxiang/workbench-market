# -*- coding: utf-8 -*-
"""会话停下来让他选的几题，在页面上点了就真的答上（全景、会话页，只给市场属主）浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-choice-browser.py
  · 只有一题、只选一样的：题目、选项、说明、它推荐哪样、还剩多久都在卡上，点一样就答；几秒内能撤回，那边收到的就是点的那一样；
  · 几题一起的：能选几样的选几样，都不合适的自己写一句，一次交齐，没选的写明跳过；去会话里看一眼再回来，选的还在；
  · 头一次从这个浏览器往别的电脑上答的，写明短码，选的一样不丢，点过「允许」再答一次就成；没答上的答复正赶上清单重画，也不丢；
  · 问了没停手的（Codex）：几件分开摆、分开答，没给选项的直接写，写明几时看得到；不想管的跳过；
  · 题弹在别的电脑的窗口里、没替他按进去的：照那台说的原因写，去哪答、要不要再点都写明，选的不丢；
  · 在它自己的窗口里答过了、到点了：写明过去了，不让卡片悄悄没了；快到点的不留撤回，马上交；
  · 在会话的窗口里：两档桌面视口题目都看得到、按钮一直在、对话也还露着；停在题上时不摆那排现成的话，答完再摆；点得中，浅色深色都看得清；
  · 那台不认他本人的授权了：写明，不再给选项；普通员工什么都看不到。"""
import json, re, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M = cfg['base']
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
def talk(*all):
    for n, who, text, *more in all: ctl(say=[n, who, text, *more]); time.sleep(.02)

NIGHT, STORE, WALL, CODEX = '夜班交接记录', '备件领用登记', '装配图校对', '巡检脚本复核'   # 会话 41、42，办公室电脑上的 Claude Code 窗口，另一台的 Codex
FAR, CHAT = 'claude-code:c4', 'codex:019b67d2-1071-70a6-b254-0123456789ab'
MIN = 60_000
clock = [0]   # 节点的钟比真的快多少毫秒：页面往前拨，它跟着走，只往前、不往回
def keep(ms=0): clock[0] = max(clock[0], ms); ctl(ahead=clock[0], heard=True)
now = lambda ms=0: time.time() * 1000 + clock[0] + ms
def asked(key, questions, **more): return {'key': key, 'what': questions[0]['question'], 'since': now(-2 * MIN), 'questions': questions, **more}
def option(label, description=None): return {'label': label, **({'description': description} if description else {})}
def row_of(where, **more): ctl(row=['甲', where, more])
def stops(n, *all): row_of(n, status='idle', waiting=list(all))   # 那台自己的会话：有题在等，就是停在那里
def window(*all, **more): row_of(FAR, **({'state': 'stopped', 'why': 'dialog'} if all else {'state': 'idle', 'why': None}), waiting=list(all), mtimeMs=now(), **more)
made = lambda: ctl()['made']

WHEN = '三号泵哪个时段停下来检查？'
PUMP = [{'id': 'when', 'question': WHEN, 'options': [option('今晚 20:00（推荐）', '维修班在岗，备件已经到现场。'), option('明早 6:00', '多转一夜，每小时看一次温度。'), option('先不停')]}]
SHELF = [{'id': '0', 'header': '货架', 'question': '旧货架拆掉还是留着？', 'options': [option('拆掉（推荐）', '腾出来放滤芯，拆下来的卖废铁。'), option('留着', '明年和新库一起换。')]},
         {'id': '1', 'question': '哪几天方便关库？', 'multiSelect': True, 'options': [option('周六'), option('周日'), option('元旦')]},
         {'id': '2', 'question': '新标签用哪种？', 'options': [option('白底黑字', '库里现成的，还有两卷。'), option('黄底黑字', '远处看得清，要买。')]}]
OWN = '都不合适，自己写一句'
# 把答题的答复扣住，等左边清单换上这个新名字、画完还没收尾的时候才给页面：两样撞在同一刻，平时几百次才有一次
CLASH = '''(name) => {
  const real = window.fetch, text = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue');
  let give = null; window.clash = 'none';
  window.fetch = async (...all) => {
    const r = await real(...all);
    if (!String(all[0]).endsWith('/permits')) return r;
    const body = await r.json(), waits = new Promise((on) => { give = on; }); window.clash = 'held';
    await waits;
    return { status: r.status, json: async () => body };
  };
  Object.defineProperty(Node.prototype, 'nodeValue', { ...text, set(to) {
    text.set.call(this, to);
    if (!give || to !== name || !this.parentElement?.closest('.wm-ss-scroll')) return;
    const on = give; give = null; window.fetch = real; Object.defineProperty(Node.prototype, 'nodeValue', text);
    for (let i = 0, end = performance.now() + 20; i < 5e6 && performance.now() < end; i++);
    window.clash = 'met'; on();
  } });
}'''

def walk(p):
    b = p.chromium.launch(); outside = []
    def page(who, w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.clock.install(time=time.time() + clock[0] / 1000); keep()
        pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg
    def look(pg, ms=31_000):
        """过了半分钟：清单重读一遍。节点的钟一起走"""
        pg.clock.fast_forward(ms); keep(pg.evaluate('Date.now()') - time.time() * 1000); pg.wait_for_timeout(600)
    def land(pg, path='/'):
        pg.goto(M + path); until(pg, lambda: pg.get_by_test_id('home-summary').count() == 1 and pg.get_by_test_id('home-summary').get_attribute('aria-busy') == 'false', 9000)
    named = lambda loc, pg, name: loc.filter(has=pg.locator('b', has_text=re.compile(f'^{name}$')))
    item, row = lambda pg, name: named(pg.get_by_test_id('home-todo-item'), pg, name), lambda pg, name: named(pg.get_by_test_id('session-row'), pg, name).first
    options = lambda loc: [t.split('\n') for t in loc.get_by_test_id('choose-option').all_inner_texts()]
    pressed = lambda loc: [i for i, x in enumerate(loc.get_by_test_id('choose-option').all()) if x.get_attribute('aria-pressed') == 'true']
    chosen = lambda loc: [pressed(loc), *[x.input_value() for x in loc.get_by_test_id('choose-words').all()]]
    acts = lambda loc: loc.locator('.wm-decision-actions .ant-btn').all_inner_texts()
    toasts = lambda pg: ' '.join(pg.locator('.ant-message-notice').all_inner_texts())
    total = lambda pg: int(pg.get_by_test_id('home-todo-n').inner_text())
    opened = lambda pg, name: pg.locator('.wm-ss-head h2').all_inner_texts() == [name]
    strip, phrases = lambda pg: pg.get_by_test_id('session-todo'), lambda pg: pg.get_by_test_id('session-phrases')
    sent = lambda pg, n: until(pg, lambda: len(made()) > n) and [made()[-1].get(k) for k in ('id', 'key', 'answers')]
    ctl(tells={1: {}}, chats=True, away={'can': ['read', 'say'], 'waiting': []}, heard=True); talk((FAR, 'they', '先问供方。', 'user'), (FAR, 'it', '供方说按总图改。墙量过了，长 6 米 4，高 2 米 8，改之前有三样要你定。'))

    # —— 只有一题、只选一样的：点一样就答 ——
    stops(41, asked('k-1', PUMP, until=now(20 * MIN))); pg = page(cfg['owner']); land(pg); up = until(pg, lambda: item(pg, NIGHT).count() == 1); card = item(pg, NIGHT); was = total(pg)
    check('停在一道题上的：题目、几样选项、说明、它推荐哪样都在卡上，还剩多久也写着；点一样就答，不用再点一次「发出」', up and options(card) == [['今晚 20:00它推荐', '维修班在岗，备件已经到现场。'], ['明早 6:00', '多转一夜，每小时看一次温度。'], ['先不停']] and card.locator('.wm-decision-title').inner_text() == WHEN
          and re.search(r'还剩 1\d 分钟', card.inner_text()) is not None and '停着等你' in card.inner_text() and card.get_by_test_id('choose-own').inner_text() == OWN and acts(card) == ['去会话里看', '跳过，让它自己定'], [card.inner_text(), acts(card)])
    n = len(made()); card.get_by_test_id('choose-option').nth(1).click(); away = until(pg, lambda: item(pg, NIGHT).count() == 0 and f'这就答给「{NIGHT}」：明早 6:00' in toasts(pg)); quiet = len(made()) == n
    pg.get_by_test_id('undo-last').click(); back = until(pg, lambda: item(pg, NIGHT).count() == 1) and pressed(item(pg, NIGHT)) == []; pg.clock.fast_forward(6_000); pg.wait_for_timeout(400); still = len(made()) == n
    check('点了先收走、写明答的是哪一样，几秒内能撤回；撤回了，那边什么都没收到', away and quiet and back and still, [away, quiet, back, still, toasts(pg)])
    item(pg, NIGHT).get_by_test_id('choose-option').nth(1).click(); pg.wait_for_timeout(300); pg.clock.fast_forward(5_100); got = sent(pg, n); body = made()[-1]; said = until(pg, lambda: f'「{NIGHT}」收下了，接着往下做。' in toasts(pg)); look(pg)
    check('那边收到的就是点的那一样、照选项的原文，算他本人答的；那个会话接着干活，单子上少一件', got == [cfg['talk'][:-2] + '41', 'k-1', [{'id': 'when', 'selected': ['明早 6:00']}]] and body['speaker']['kind'] == 'owner' and 'browser' not in body and said and item(pg, NIGHT).count() == 0 and total(pg) == was - 1, [body, toasts(pg), was, total(pg)])

    # —— 几题一起：选上再交；去会话里看一眼再回来，选的还在 ——
    window(asked('k-3', SHELF)); look(pg); until(pg, lambda: item(pg, WALL).count() == 1); wall = item(pg, WALL); first = wall.get_by_test_id('choose-send').is_disabled(); tap = lambda loc, i: loc.get_by_test_id('choose-option').nth(i).click()
    tap(wall, 0); tap(wall, 2); tap(wall, 3); part = acts(wall); wall.get_by_test_id('todo-talk').click(); until(pg, lambda: opened(pg, WALL) and strip(pg).get_by_test_id('choose').count() == 1); kept = pressed(strip(pg)); quiet = phrases(pg).count()
    check('几题一起的：一样都没选，还不能交；选到一半写明还有几题跳过；点「去会话里看」，窗口最上面是同一张，选的还在', first and '有 3 题等你选' in strip(pg).inner_text() and part[0] == '就这样答，还有 1 题跳过' and kept == [0, 2, 3] and quiet == 0, [first, part, kept, quiet, strip(pg).inner_text()])
    here = strip(pg); tap(here, 3); here.get_by_test_id('choose-own').nth(2).click(); here.get_by_test_id('choose-words').fill('蓝底白字，和二号库一样'); full = acts(here); n = len(made()); here.get_by_test_id('choose-send').click(); told = until(pg, lambda: '货架：拆掉；哪几天方便关库？：周六；新标签用哪种？：「蓝底白字，和二号库一样」' in toasts(pg)); pg.wait_for_timeout(300); pg.clock.fast_forward(5_100)
    stop = sent(pg, n) and until(pg, lambda: '（短码 HKMQ），再点一次' in toasts(pg)) and until(pg, lambda: strip(pg).get_by_test_id('choose').count() == 1); same = chosen(strip(pg))
    check('头一次从这个浏览器往那台电脑上答：没答上，写明去点「允许」、短码是哪个；选的、写的一样不丢', full[0] == '就这样答' and told and stop and same == [[0, 2], '蓝底白字，和二号库一样'], [full, told, stop, same, toasts(pg)])
    pg.evaluate(CLASH, '巡检记录再理一遍'); clash = lambda: pg.evaluate('window.clash'); n = len(made()); strip(pg).get_by_test_id('choose-send').click(); pg.wait_for_timeout(300); pg.clock.fast_forward(5_100); held = until(pg, lambda: clash() == 'held'); out = strip(pg).get_by_test_id('choose').count(); row_of(1, name='巡检记录再理一遍'); look(pg)
    met = until(pg, lambda: clash() == 'met'); back = until(pg, lambda: strip(pg).get_by_test_id('choose').count() == 1); same = chosen(strip(pg))
    check('没答上的答复，正好赶上左边清单重画：选的、写的照样一样不丢，不说那道题过去了', held and out == 0 and met and back and same == [[0, 2], '蓝底白字，和二号库一样'] and '已经过去了' not in toasts(pg), [held, out, clash(), back, same, toasts(pg)]); row_of(1, name='巡检记录整理')
    ctl(allow=True); pg.wait_for_timeout(700); n = len(made()); strip(pg).get_by_test_id('choose-send').click(); pg.wait_for_timeout(300); soon = [strip(pg).get_by_test_id('choose').count(), phrases(pg).count(), row(pg, WALL).inner_text().count('等你'), len(made()) - n]; pg.clock.fast_forward(5_100); got = sent(pg, n); body = made()[-1]; gone = until(pg, lambda: strip(pg).get_by_test_id('choose').count() == 0 and phrases(pg).count() == 1)
    check('点过「允许」再答一次就成：能选几样的几样都到，自己写的那句也到；点下去那张卡就收走，那排现成的话又摆出来，清单上也不再写等你', soon == [0, 1, 0, 0] and got == [FAR, 'k-3', [{'id': '0', 'selected': ['拆掉（推荐）']}, {'id': '1', 'selected': ['周六']}, {'id': '2', 'selected': [], 'custom': '蓝底白字，和二号库一样'}]] and body['browser']['id'] and gone, [soon, body, gone, toasts(pg)])

    # —— 问了没停手的：几件分开答，答案排着 ——
    OLD, SEC = '脚本里那段旧的重试要不要删？', '新的超时写多少秒？'
    row_of(CHAT, state='working', waiting=[asked('k-c1', [{'id': 'old', 'question': OLD, 'options': [option('删'), option('留着，加一句说明')]}]), asked('k-c2', [{'id': 'sec', 'question': SEC}])]); land(pg); until(pg, lambda: item(pg, CODEX).count() == 2)
    of = lambda what: item(pg, CODEX).filter(has_text=what); titles = lambda: item(pg, CODEX).locator('.wm-decision-title').all_inner_texts(); both = sorted(titles()), [x.count('在干活') for x in item(pg, CODEX).all_inner_texts()]; dumb = of(SEC).get_by_test_id('choose-send').is_disabled(); of(SEC).get_by_test_id('choose-words').fill('30 秒，超过就报出来')
    n = len(made()); of(SEC).get_by_test_id('choose-send').click(); pg.wait_for_timeout(300); pg.clock.fast_forward(5_100); got = sent(pg, n); late = until(pg, lambda: f'「{CODEX}」在忙，手上这一轮完了就看到。' in toasts(pg))
    check('问了没停手的：几件各是一张卡，签上写着在干活；没给选项的直接写，写了才能交；写明几时看得到，另一件还在', both == (sorted([OLD, SEC]), [1, 1]) and dumb and got == [CHAT, 'k-c2', [{'id': 'sec', 'selected': [], 'custom': '30 秒，超过就报出来'}]] and late and until(pg, lambda: titles() == [OLD]), [both, dumb, got, toasts(pg), titles()])
    pg.wait_for_timeout(700); n = len(made()); of(OLD).get_by_test_id('choose-skip').click(); pg.wait_for_timeout(300); word = toasts(pg); pg.clock.fast_forward(5_100); got = sent(pg, n)
    check('不想管的点「跳过，让它自己定」：那边知道这一题跳过了', '跳过，让它自己定' in word and got == [CHAT, 'k-c1', [{'id': 'old', 'selected': []}]] and until(pg, lambda: titles() == []), [word, got, titles()])

    # —— 题弹在窗口里，没替他按进去的 ——
    NOT_IN = [('draft', '你在那个窗口里已经答了一半，没有答上。去那个窗口里答完。'), ('view', '在这里答不了这道题，去那个窗口里答。'), ('unsent', '按下去了，看不出它收下没有。去那个窗口看一眼，先别再点。'), ('off', '那台电脑上没开「替你打字」，没有答上。'), ('window', '它不在能代打的窗口里，没有答上。要答，去它自己的窗口里答。'),
              ('exited', '它没开着，没有答上。'), ('access', '那台 Mac 的「终端」现在不收字，屏幕上可能有个框在等你点，没有答上。'), ('closed', '那个会话已经不在它的窗口里了，没有答上。'), ('new-one', '没有答上，去那个窗口里答。')]
    window(asked('k-w', SHELF[:2]), harness='antigravity', mute='dialog', can=['read']); look(pg); until(pg, lambda: item(pg, WALL).count() == 1); wall = item(pg, WALL); tap(wall, 0); tap(wall, 3)
    for why, words in NOT_IN:
        n = len(made()); ctl(misses=[[409, 'window', {'why': why}]]); wall.get_by_test_id('choose-send').click(); pg.wait_for_timeout(300); pg.clock.fast_forward(5_100); tried = until(pg, lambda: len(made()) == n + 1); told = until(pg, lambda: f'「{WALL}」{words}' in toasts(pg), 3000); says = toasts(pg)
        check(f'没按进它的窗口（{why}）：写明「{words[:14]}…」，卡片还在、选的不丢', tried and told and '再点一次' not in says and until(pg, lambda: item(pg, WALL).count() == 1) and pressed(wall) == [0, 3], [tried, says, item(pg, WALL).count(), pressed(wall)]); pg.clock.fast_forward(9_000); pg.wait_for_timeout(300)
    n = len(made()); wall.get_by_test_id('choose-send').click(); pg.wait_for_timeout(300); pg.clock.fast_forward(5_100); got = sent(pg, n); check('那边让开了，在这里再交一次就答上', got == [FAR, 'k-w', [{'id': '0', 'selected': ['拆掉（推荐）']}, {'id': '1', 'selected': ['周日']}]] and until(pg, lambda: f'「{WALL}」收下了，接着往下做。' in toasts(pg)) and item(pg, WALL).count() == 0, [got, toasts(pg), item(pg, WALL).count()]); row_of(FAR, harness='claude-code', mute=None, can=['read', 'say'])

    # —— 过去了的、快到点的 ——
    stops(42, asked('k-5', SHELF[:2])); look(pg); until(pg, lambda: item(pg, STORE).count() == 1); tap(item(pg, STORE), 0); stops(42); look(pg)
    check('选到一半，它在自己的窗口里答过了：卡片收走，写明选了一半的没有交', until(pg, lambda: item(pg, STORE).count() == 0 and f'「{STORE}」问的那道题已经过去了，你选了一半的没有交。' in toasts(pg)), [item(pg, STORE).count(), toasts(pg)])
    stops(42, asked('k-6', PUMP)); look(pg); until(pg, lambda: item(pg, STORE).count() == 1); stops(42); n = len(made()); tap(item(pg, STORE), 0); pg.wait_for_timeout(300); pg.clock.fast_forward(5_100); sent(pg, n)
    check('点的时候那边刚好答过了：写明已经过去，卡片不再回来', until(pg, lambda: '这道题已经过去了：在它那边答了，或者它已经自己往下做了。' in toasts(pg)) and item(pg, STORE).count() == 0, [toasts(pg), item(pg, STORE).count()])
    stops(42, asked('k-7', PUMP, until=now(34_000))); look(pg); until(pg, lambda: item(pg, STORE).count() == 1); n = len(made()); tap(item(pg, STORE), 0); fast = sent(pg, n)
    check('快到点的不留撤回，点了马上交', fast and fast[1:] == ['k-7', [{'id': 'when', 'selected': ['今晚 20:00（推荐）']}]] and pg.get_by_test_id('undo-last').count() == 0, [fast, toasts(pg)])
    stops(42, asked('k-8', PUMP, until=now(60_000))); look(pg); until(pg, lambda: item(pg, STORE).count() == 1); pg.clock.fast_forward(40_000); pg.wait_for_timeout(300)
    check('到点了还没答：写明它可能已经自己往下做了；过没过去听那台的，还列着就还能点', until(pg, lambda: '时间到了，它可能已经自己往下做了。' in item(pg, STORE).inner_text()) and len(options(item(pg, STORE))) == 3, [item(pg, STORE).all_inner_texts()]); stops(42); pg.context.close()

    # —— 在它的窗口里：两档桌面视口 ——
    CALM = "() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity)"
    FITS = """() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), strip = r('[data-testid=session-todo]'), acts = r('[data-testid=session-todo] .wm-decision-actions'), chat = r('.wm-ss-chat'), seat = r('[data-composer-seat]');
        return { strip: Math.round(strip.height), acts: acts.top >= strip.top && acts.bottom <= strip.bottom + 1, talk: Math.round(seat.top - chat.top), wide: [...document.querySelectorAll('.wm-main, .wm-ss-todo')].every((e) => e.scrollWidth <= e.clientWidth) }; }"""
    keep()
    for w, h in [(1366, 768), (1093, 614)]:
        window(asked(f'k-{w}', SHELF)); pg = page(cfg['owner'], w, h); land(pg); until(pg, lambda: item(pg, WALL).count() == 1); pg.wait_for_timeout(200); until(pg, lambda: pg.evaluate(CALM)); small, pale = pg.evaluate(SMALL, '.wm-main'), pale_in_both(pg, '.wm-main')
        # 让消息稍后到达，分别检查加载中和已打开的布局。输入框和消息预览不是同时就绪的。
        pending, released = [], False
        pg.route('**/api/node-sessions/messages?*', lambda r: r.fallback()
                 if released or FAR not in urllib.parse.unquote(r.request.url) else pending.append(r))
        item(pg, WALL).get_by_test_id('todo-talk').click()
        until(pg, lambda: opened(pg, WALL) and strip(pg).get_by_test_id('choose').count() == 1)
        pg.locator('[data-composer-seat]').wait_for()
        pg.get_by_test_id('session-first').wait_for()
        pg.get_by_test_id('conversation-loading').wait_for()
        held = until(pg, lambda: bool(pending))
        loading = pg.evaluate(FITS)
        check(f'{w}×{h}：等待对话时也能看题、点操作、看上次回复', held and loading['strip'] >= (300 if h > 700 else 200)
              and loading['acts'] and loading['talk'] >= 60 and loading['wide'], loading)
        released = True
        for r in pending:
            r.fallback()
        pg.get_by_test_id('conversation-loading').wait_for(state='hidden')
        pg.get_by_test_id('session-first').wait_for(state='hidden')
        fits = pg.evaluate(FITS)
        strip(pg).evaluate('(e) => { e.scrollTop = e.scrollHeight }')
        end = pg.evaluate(FITS)
        until(pg, lambda: pg.evaluate(CALM))
        tight, faint = pg.evaluate(SMALL, '.wm-ss-todo'), pale_in_both(pg, '.wm-ss-todo')
        check(f'{w}×{h}：窗口里先看得到题，滚到哪按钮都在；对话也还露着；两页都点得中、不横着滚，浅色深色都看得清', fits['strip'] >= (300 if h > 700 else 200) and all(f['acts'] and f['talk'] >= 60 and f['wide'] for f in (fits, end)) and small == tight == [] and pale == faint == [], [fits, end, small[:5], tight[:5], pale[:5], faint[:5]])
        check(f'{w}×{h}：没有脚本错误，没有往外面去的请求', not pg.errors and outside == [], [pg.errors, outside]); pg.context.close()
    window()

    # —— 窗口里先摆着别的，它又停在一道题上 ——
    LATER, NEXT = {'what': '旧螺栓是退库还是报废？', 'since': now(-9 * MIN)}, [{'id': 'next', 'question': '货架先拆哪一边？', 'options': [option('东边'), option('西边')]}]
    heads = lambda pg: [t.split('\n')[0] for t in strip(pg).locator('.wm-decision-title').all_inner_texts()]; first = lambda pg, words, n: until(pg, lambda: len(heads(pg)) == n and words in heads(pg)[0])
    row_of(FAR, state='working', why=None, waiting=[LATER]); pg = page(cfg['owner'], 1093, 614); pg.goto(M + '/sessions'); row(pg, WALL).click(); alone = until(pg, lambda: opened(pg, WALL)) and first(pg, LATER['what'], 1)
    window(LATER, asked('k-p', PUMP)); look(pg); led = first(pg, WHEN, 2), heads(pg), strip(pg).evaluate('(e) => e.scrollTop')
    strip(pg).hover(); window(LATER, asked('k-p', PUMP), asked('k-n', NEXT)); look(pg); under = until(pg, lambda: len(heads(pg)) == 3) and heads(pg)
    check('窗口里先摆着一件，它又停在一道题上：那道题摆到最前，不用滚就看得到；鼠标正停在这几张卡上的时候又来一道，接在后面，手上正要点的不挪', alone and led[0] and led[2] == 0 and LATER['what'] in led[1][1] and under and [WHEN in under[0], LATER['what'] in under[1], NEXT[0]['question'] in under[2]] == [True] * 3, [alone, led, under])
    window(); pg.context.close()

    # —— 那台不认他本人了；普通员工 ——
    stops(41, asked('k-9', PUMP)); ctl(voice=False); pg = page(cfg['owner']); land(pg); until(pg, lambda: item(pg, NIGHT).count() == 1); n = len(made()); tap(item(pg, NIGHT), 0); pg.wait_for_timeout(300); pg.clock.fast_forward(5_100); shut = until(pg, lambda: '没有' in toasts(pg) or '重新配对' in toasts(pg)); word = toasts(pg); look(pg)
    plain = until(pg, lambda: item(pg, NIGHT).count() == 1 and item(pg, NIGHT).get_by_test_id('choose').count() == 0 and '去' in item(pg, NIGHT).inner_text())
    check('那台不认他本人的授权了：写明没答上，以后不再给选项，带他去会话里看', shut and plain and WHEN in item(pg, NIGHT).inner_text(), [word, item(pg, NIGHT).all_inner_texts()]); ctl(voice=True); pg.context.close()
    pg = page(cfg['person']); asks = []; pg.on('request', lambda r: '/node-sessions' in r.url and asks.append(r.url)); pg.goto(M + '/'); pg.get_by_test_id('home-summary').wait_for(); pg.clock.fast_forward(31_000); pg.wait_for_timeout(500)
    check('普通员工：看不到这些题，一次都不去问', asks == [] and pg.get_by_test_id('choose').count() == 0, asks)
    b.close()
try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nsession-choice-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
