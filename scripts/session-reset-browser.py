# -*- coding: utf-8 -*-
"""会话页里原地重置一个会话（只给市场属主）浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-reset-browser.py
  · 没开通的先开通，点完「允许」回来，重置的小窗自己打开；看一眼、点「先不重置」，那台一下都没动；
  · 会动到什么写成三行；办的时候写着到哪一步；办完说一声，窗口里马上是新的记录，打了一半的字还在；排着的话放回去还是撤掉，各有一个按钮；
  · 在干活的先停下再重置；现在不能重置的写为什么、怎么办，叫不醒的不引他去打开它；
  · 挂着定时、那台又旧的：先说重置不了、要等那台升级，在干活的也不叫他停；那台升级了自己放开。两次卡在同一处的，给他另一条路；
  · 答复丢在半路的不会重置两遍；收起小窗、换一个会话也照样办完；没放回去的几样摆出来，能再说一遍的放进输入框；没办成的写明记录动没动；
  · 清空以后就看不到的（等他答的几件、上一次没放回去的）先说；重置以后它再问的，照样看得到；
  · 那台收回了，又回到开通；别家的没有这个按钮；那台版本旧的写明要升级；两档桌面视口都点得中、看得清。"""
import json, sys, traceback, urllib.request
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
def hold(pg, url):
    """扣住这个地址的请求；返回的两个函数：扣住了几条、放它们走"""
    late, go = [], []
    pg.route(url, lambda r: r.fallback() if go else late.append(r))
    return lambda: len(late), lambda: (go.append(1), [r.fallback() for r in late])

NIGHT, STORE, ROUND, STOCK, CODEX = '夜班交接记录', '备件领用登记', '巡检记录整理', '备件库存核对', '巡检脚本复核'   # 甲的 41、42、正在干活的 1；乙（旧版）的一个；另一台的 Codex
HALF, WORDS = '先别动三号泵', ['合成：先核一遍泵号', '合成：再把 4 号点补上']
KEEPS = ['清空', '留给它', '照旧']
nth = lambda n: f"{cfg['talk'][:-2]}{n}"
sent = lambda n=0: [x for x in ctl()['made'] if x.get('reset')][n:]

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
    box, dialog, key = lambda pg: pg.locator('[data-composer-input]').first, lambda pg: pg.get_by_role('dialog'), lambda pg: pg.get_by_test_id('session-reset')
    body, talk = lambda pg: dialog(pg).locator('.ant-modal-body').inner_text(), lambda pg: pg.locator('.wm-ss-chat').inner_text()
    go, step, parts = lambda pg: pg.get_by_test_id('reset-go'), lambda pg: pg.get_by_test_id('reset-step'), lambda pg: pg.get_by_test_id('reset-missing')
    toasts, title = lambda pg: ' '.join(pg.locator('.ant-message-notice').all_inner_texts()), lambda pg: pg.locator('.wm-ss-head h2').all_inner_texts()
    facts = lambda pg: dict(zip(pg.locator('.wm-reset-facts dt').all_inner_texts(), pg.locator('.wm-reset-facts dd').all_inner_texts()))
    foot = lambda pg: [(x.inner_text(), x.is_enabled()) for x in dialog(pg).locator('.ant-modal-footer button').all()]
    def at(pg, name):
        row(pg, name).click(); until(pg, lambda: title(pg) == [name] and box(pg).count() == 1); pg.wait_for_timeout(250)
    def turn(pg, test, times=12):
        """那台每看一次往下走一步，一秒看一次：把页面的钟往前拨，走到了为止"""
        for _ in range(times):
            if test(): return True
            pg.clock.fast_forward(1_000); pg.wait_for_timeout(150)
        return until(pg, test, 1500)
    def look(pg, name=None):
        """点开「重置」，等到看完"""
        if name: at(pg, name)
        key(pg).click(); return until(pg, lambda: dialog(pg).count() == 1 and dialog(pg).locator('.ant-skeleton').count() == 0)
    def shut(pg, word='先不重置'): dialog(pg).locator('.ant-modal-footer').get_by_role('button', name=word).click(); return until(pg, lambda: dialog(pg).count() == 0)
    node = lambda pg: next(x['id'] for x in pg.evaluate("fetch('/api/node-sessions').then((r) => r.json())")['nodes'] if x['url'] == JIA)
    def quiet(pg): until(pg, lambda: pg.locator('.ant-message-notice').count() == 0 or bool(pg.clock.fast_forward(7_000)), 4000)
    ctl(asks=True, chats=True, native=True, uses=[42, {'provider': 'workshop', 'model': 'pump-3', 'effort': 'high'}])

    # —— 还没开通 ——
    pg = page(cfg['owner']); pg.goto(M + '/sessions'); pg.get_by_test_id('session-row').first.wait_for(); at(pg, STORE)
    box(pg).click(); pg.keyboard.type(HALF); box(pg).evaluate('(e) => { e.mark = 1 }'); key(pg).click(); until(pg, lambda: pg.get_by_test_id('open-hands-row').count() == 3 and pg.get_by_test_id('open-hands-go').get_attribute('href')); name = dialog(pg).locator('.ant-modal-title').inner_text()
    with pg.context.expect_page() as other: pg.get_by_test_id('open-hands-go').click()
    its = other.value; its.wait_for_load_state()
    for _ in range(3): its.get_by_text('允许', exact=True).first.click(); its.wait_for_load_state()
    its.close(); turn(pg, lambda: dialog(pg).locator('.wm-reset-facts').count() == 1); word = toasts(pg)
    check('没开通的：点「重置」先是「开通重置会话」；在那台点了「允许」回来，重置的小窗自己打开，这时候一下都没重置', name.startswith('开通重置会话 · ') and '开通了。' in word and dialog(pg).locator('.ant-modal-title').inner_text() == f'重置「{STORE}」' and sent() == [], [name, word, dialog(pg).all_inner_texts(), sent()])
    check('会动到什么写成三行：清空几轮、留几轮几句、哪几样照旧；左边是「先不重置」，右边是「重置」', facts(pg) == {'清空': '现在的 1 轮。全文在那台上另存一份', '留给它': '最近 1 轮里说过的 2 句话，写成一份交接', '照旧': '编号、名字、模型（pump-3 · high）'} and foot(pg) == [('先不重置', True), ('重置', True)], [facts(pg), foot(pg)])
    gone = shut(pg); pg.wait_for_timeout(300)
    check('点「先不重置」：小窗收起来，那台一下都没动，记录还在，打了一半的字也在', gone and sent() == [] and '结果在台上' in talk(pg) and box(pg).inner_text() == HALF, [gone, sent(), box(pg).inner_text()])

    # —— 重置 ——
    old = lambda: '结果在台上' in row(pg, STORE).inner_text(); quiet(pg); ctl(reset=[42, {'stay': 'log'}]); look(pg); had = old(); go(pg).click(); mid = turn(pg, lambda: '正在清空记录、写交接' in step(pg).inner_text()), body(pg), foot(pg)
    late, let_go = hold(pg, '**/api/node-sessions?node=*'); ctl(reset=[42, None]); done = turn(pg, lambda: '重置好了。' in toasts(pg)); made = sent(); until(pg, lambda: late() > 0 and not old(), 1500); at_once = [had, late() > 0, old()]; let_go()
    check('点「重置」：写着到哪一步了，关掉小窗也会接着办；那边收到的是这一个会话、算他本人点的，没有排着的话就不带那一样', mid[0] and '关掉这个小窗，那台也会接着办' in mid[1] and mid[2] == [('关掉', True)] and len(made) == 1 and made[0]['id'] == nth(42) and made[0]['speaker']['kind'] == 'owner' and 'queue' not in made[0], [mid, made])
    fresh = until(pg, lambda: '结果在台上' not in talk(pg)); head = title(pg); line = turn(pg, lambda: '结果在台上' not in row(pg, STORE).inner_text(), 5) and STORE in row(pg, STORE).inner_text()
    check('办完了说一声，小窗自己收起来；窗口里马上是新的记录：原来的话没有了，交接收在宿主的提示里；清单上那一行也不再写着原来的最后一句；名字不变，打了一半的字还在、窗口没有重来', done and dialog(pg).count() == 0 and fresh and line and head == [STORE] and '原地重置生成的历史交接记录' not in talk(pg) and box(pg).inner_text() == HALF and box(pg).evaluate('(e) => e.mark') == 1, [done, fresh, row(pg, STORE).inner_text(), talk(pg)[:600], box(pg).inner_text()])
    check('清单还没重读回来的那一会儿，那一行也不写着原来的最后一句', at_once == [True, True, False], at_once)
    ctl(say=[42, 'it', '合成：台账补到昨天了。要不要把上周的也补上？']); seen = turn(pg, lambda: '要不要把上周的也补上' in talk(pg), 40)
    check('重置以后它再说的，窗口里照样看得到', seen, talk(pg)[-300:])

    # —— 排着没读的话 ——
    quiet(pg); ctl(queue=[42, WORDS]); look(pg); card, both = body(pg), foot(pg); n = len(sent()); pg.get_by_test_id('reset-go-drop').click(); turn(pg, lambda: '重置好了。' in toasts(pg)); drop = sent(n); left = talk(pg)
    check('有话排着没读：写明几句；放回去、撤掉各有一个按钮，写着动的是哪几句；撤掉的，那边收到的是撤掉，新的记录里没有它们', '它还有 2 句排着没读。' in card and both == [('先不重置', True), ('重置，2 句撤掉', True), ('重置，2 句放回去', True)] and [x.get('queue') for x in drop] == ['drop'] and not any(w in left for w in WORDS), [card, both, drop, left[-300:]])
    quiet(pg); ctl(queue=[42, WORDS]); look(pg); n = len(sent()); go(pg).click(); turn(pg, lambda: '重置好了。' in toasts(pg)); keep = sent(n); kept = until(pg, lambda: all(w in talk(pg) for w in WORDS))
    check('放回去的，那边收到的是放回去，新的记录里接着就是这两句', [x.get('queue') for x in keep] == ['keep'] and kept, [keep, talk(pg)[-300:]])
    quiet(pg); look(pg); n = len(sent()); ctl(queue=[42, WORDS[:1]]); go(pg).click(); until(pg, lambda: '没有重置' in body(pg)); again = body(pg), foot(pg)
    check('点下去的时候刚好又排进来一句：没有重置，说为什么，摆出来的已经是现在的样子', '刚才又有话排进来了，没有重置。' in again[0] and '它还有 1 句排着没读。' in again[0] and again[1][-1] == ('重置，1 句放回去', True) and len(sent(n)) == 1, again); shut(pg); ctl(queue=[42, []])

    # —— 在干活的；现在不能重置的 ——
    look(pg, ROUND); card, off = body(pg), foot(pg); n = len(ctl()['got']); ctl(reset=[1, {'look': {'can': False, 'code': 'busy'}}]); pg.get_by_test_id('reset-stop').click(); turn(pg, lambda: False, 2); ctl(reset=[1, None]); can = turn(pg, lambda: dialog(pg).locator('.wm-reset-facts').count() == 1); stops = [x['path'].split('/')[-1] for x in ctl()['got'][n:]]
    check('在干活的：写明先停下这一轮；按钮就在旁边，「重置」点不了。停下了，那台还要收一会儿尾，等它收完就能重置，没有替他点', '它在干活。先停下这一轮，再重置。' in card and off == [('先不重置', True), ('重置', False)] and can and stops == ['stop'] and foot(pg)[-1] == ('重置', True) and sent(1 + 3) == [], [card, off, stops, foot(pg), sent()]); shut(pg)
    said = []; at(pg, NIGHT)
    for why in [{'code': 'busy'}, {'code': 'not-live', 'why': 'memory'}, {'code': 'not-live', 'why': 'excluded'}, {'code': 'unfinished', 'error': 'synthetic'}, {'code': 'no-reset-plugin'}, {'code': 'not-resettable', 'error': "what the session may do is none of the host's named permissions (synthetic-one)"}]:
        ctl(reset=[41, {'look': {'can': False, **why}}]); look(pg); said.append((body(pg).split('\n')[0], foot(pg)[-1][1], pg.get_by_test_id('reset-again').count())); shut(pg)
    check('现在不能重置的：写为什么、怎么办，「重置」点不了，能再看一次；叫不醒的不引他去打开它', all(w.startswith(x) for (w, _, _), x in zip(said, ['它手上还有事：刚又干起活来，', '它睡着，那台现在内存不够，叫不醒它', '那台设定了不叫醒它，', '上一次重置还没收尾。点右上角「在 DSH 打开」', '那台没装重置会话用的插件，', '它现在的权限（synthetic-one）不在那台列着的几种里'])) and all(not on and n == 1 for _, on, n in said) and '打开' not in said[1][0], said)
    ctl(reset=[41, {'look': {'can': False, 'code': 'not-live', 'why': 'loading'}}]); look(pg); was = body(pg); ctl(reset=[41, None]); pg.get_by_test_id('reset-again').click(); now = until(pg, lambda: dialog(pg).locator('.wm-reset-facts').count() == 1)
    check('过一会儿再看一次，能了就摆出会动到什么', '它正在醒过来，过半分钟再看。' in was and now, [was, dialog(pg).all_inner_texts()]); shut(pg)

    # —— 挂着定时、那台又旧的；两次卡在同一处 ——
    HELD = lambda n: f'它挂着 {n} 个定时，那台现在的版本还重置不了这样的会话，要等那台升级。急的话点「在 DSH 打开」，在那边重置。'
    there, keys = lambda pg: pg.get_by_test_id('reset-there'), lambda pg: [x.inner_text() for x in dialog(pg).locator('.wm-reset-note button, .wm-reset-note a').all()]
    ctl(timers=[41, 2]); n = len(sent()); look(pg, NIGHT); card, off, ways, to = body(pg), foot(pg), keys(pg), there(pg).get_attribute('href') if there(pg).count() else ''; shut(pg)
    check('挂着定时、那台又旧的：写明有几个、要等那台升级，「重置」点不了；旁边就是「在 DSH 打开」，去的是那台的这个会话', card == HELD(2) + '\n' + '\n'.join(ways) and ways == ['在 DSH 打开', '再看一次'] and off == [('先不重置', True), ('重置', False)] and to.startswith(JIA) and nth(41) in to, [card, off, ways, to])
    ctl(asleep=[[41, 'memory']]); box(pg).click(); pg.keyboard.type('合成：在吗'); pg.locator('[data-composer-card] [aria-label*=发送]:visible').click(); until(pg, lambda: pg.get_by_test_id('seat-conversation-send-error').count() == 1); look(pg); there(pg).click()
    ask = pg.locator('.ant-popconfirm:not(.ant-popover-hidden)'); ask.wait_for(); pg.wait_for_timeout(300); words = ask.inner_text(); ask.get_by_role('button', name='先不打开').click(); shut(pg); ctl(asleep=[]); box(pg).click(); pg.keyboard.press('Meta+A' if sys.platform == 'darwin' else 'Control+A'); pg.keyboard.press('Backspace')
    check('刚才从这里没叫醒它的：从小窗去 DSH 打开，也先问一句', '现在打开，可能把整台拖停' in words and '还是打开' in words, words)
    at(pg, ROUND); ctl(timers=[1, 1], row=['甲', 1, {'status': 'running'}]); works = turn(pg, lambda: pg.get_by_test_id('session-stop').count() == 1, 40); m = len(ctl()['got']); look(pg); card, ways = body(pg), keys(pg); shut(pg); halts = [x['path'].split('/')[-1] for x in ctl()['got'][m:]]; ctl(row=['甲', 1, {'status': 'idle'}])
    check('它正在干活、又挂着定时的：先说重置不了，不叫他停下这一轮', works and card.startswith(HELD(1)) and ways == ['在 DSH 打开', '再看一次'] and halts == [], [works, card, ways, halts])
    ctl(timers=[42, 0]); look(pg, STORE); could = foot(pg)[-1]; ctl(timers=[42, 1]); go(pg).click(); until(pg, lambda: '个定时' in body(pg)); card = body(pg), foot(pg)[-1]; shut(pg)
    check('点下去之前刚挂上定时的：没有往那台送，写明为什么', could == ('重置', True) and card[0].startswith(HELD(1)) and card[1] == ('重置', False) and sent(n) == [], [could, card, sent(n)])
    ctl(version='0.8.49', timers=[1, 0]); look(pg); keep = facts(pg).get('照旧', ''); go(pg).click(); done = turn(pg, lambda: '重置好了。' in toasts(pg)); ctl(version='0.8.30', timers=[42, 0])
    check('那台升级了，自己放开：写着定时照旧，点了就办成', '、1 个定时' in keep and done and len(sent(n)) == 1, [keep, toasts(pg), sent(n)])
    ctl(timers=[41, 0], reset=[41, {'fail': '合成的一处没对上，请重试重置'}]); look(pg, NIGHT); tries = []
    for again in (False, True):
        if again: pg.get_by_test_id('reset-again').click(); until(pg, lambda: go(pg).count() == 1 and go(pg).is_enabled()); tries.append([body(pg).split('\n')[-1].split('，', 1)[i] for i in (0, 1)])
        go(pg).click(); turn(pg, lambda: '没重置成' in body(pg)); tries.append((body(pg).split('\n')[0], keys(pg)))
    shut(pg, '知道了'); ctl(reset=[41, None])
    check('那台说的「请重试」不照搬；再点之前看得到上一次卡在哪；第二次还卡在同一处的，写明，给他另一条路', tries == [('没重置成，记录还是原来的样子。那台说：合成的一处没对上。', ['再看一次']), [tries[1][0], '没办成。那台说：合成的一处没对上。'], ('没重置成，记录还是原来的样子。那台说：合成的一处没对上。和上一次卡在同一处。急的话点「在 DSH 打开」，在那边重置。', ['在 DSH 打开', '再看一次'])] and tries[1][0].startswith('上一次从这里重置：'), tries)

    # —— 答复丢在半路；收起小窗、换一个会话；两个一起 ——
    quiet(pg); ctl(refusals=['lost']); look(pg, NIGHT); n = len(sent()); go(pg).click(); done = turn(pg, lambda: '重置好了。' in toasts(pg), 20); lost = sent(n)
    check('开始了、答复丢在半路：拿同一个编号再问，不会重置两遍', done and len(lost) >= 2 and len({x['request_id'] for x in lost}) == 1, [toasts(pg), lost])
    quiet(pg); ctl(reset=[41, {'stay': 'words'}]); look(pg); go(pg).click(); turn(pg, lambda: '正在收起排着的话' in step(pg).inner_text()); shut(pg, '关掉'); n = len(sent()); look(pg, STORE); go(pg).click(); one = turn(pg, lambda: toasts(pg).count('重置好了。') == 1); ctl(reset=[41, None]); two = turn(pg, lambda: toasts(pg).count('重置好了。') >= 1 and ctl()['made'][-1]['id'] == nth(42) and '夜班' not in ' '.join(dialog(pg).all_inner_texts()), 4)
    check('收起小窗、换一个会话再重置：两个各办各的，都办完了各说一声', one and two and len(sent(n)) == 1 and dialog(pg).count() == 0, [toasts(pg), sent(n), dialog(pg).all_inner_texts()])

    quiet(pg); ctl(reset=[41, {'stay': 'log'}]); look(pg, NIGHT); go(pg).click(); turn(pg, lambda: '正在清空记录' in step(pg).inner_text()); n = len(sent()); its = pg.context.new_page(); its.goto(f"{M}/sessions?s={nth(41)}&node={node(pg)}"); until(its, lambda: title(its) == [NIGHT] and key(its).count() == 1); key(its).click(); joined = until(its, lambda: step(its).count() == 1 and '正在清空记录' in step(its).inner_text()); ctl(reset=[41, None]); done = turn(its, lambda: '重置好了。' in toasts(its)); also = turn(pg, lambda: '重置好了。' in toasts(pg)); its.close()
    check('正在重置着，在另一个标签页里点开：接着看这一次，不再重置一遍', joined and done and also and len(sent(n)) == 0, [joined, done, also, sent(n)])

    # —— 没放回去的 ——
    MISS = [{'what': 'words', 'was': '合成：明早先看三号泵'}, {'what': 'goal', 'was': '合成目标：补齐底稿 (paused)'}, {'what': 'model', 'was': 'workshop pump-3 high'}]
    quiet(pg); at(pg, STORE); box(pg).click(); pg.keyboard.press('Meta+A' if sys.platform == 'darwin' else 'Control+A'); pg.keyboard.press('Backspace'); ctl(reset=[42, {'miss': MISS, 'stay': 'log'}]); look(pg); go(pg).click(); turn(pg, lambda: '正在清空记录' in step(pg).inner_text()); shut(pg, '关掉'); ctl(reset=[42, {'miss': MISS}]); back = turn(pg, lambda: dialog(pg).count() == 1 and parts(pg).count() == 3); card, rows = body(pg), [x.inner_text().split('\n') for x in parts(pg).all()]
    check('有几样没放回去：收起来的小窗自己再摆出来，写着是哪几样、原来是什么，再说一遍的和要去别处补的分得清', back and '重置好了。有 3 样没放回去：' in card and rows == [['排着的一句', '合成：明早先看三号泵', '放进输入框'], ['长期目标', '合成目标：补齐底稿', '放进输入框'], ['模型', 'workshop pump-3 high', '在「发出」旁边再选一次']], [card, rows])
    n = len(ctl()['got']); parts(pg).first.get_by_role('button').click(); pg.wait_for_timeout(300); put = box(pg).inner_text(), parts(pg).first.get_by_role('button').is_disabled(), parts(pg).first.inner_text().split('\n')[-1], len(ctl()['got']) - n; shut(pg, '知道了')
    check('点「放进输入框」：那句原样放进它的输入框，没有替他发出去；按钮写着放好了', put == ('合成：明早先看三号泵', True, '放好了', 0), put)
    look(pg); card = body(pg)
    check('上一次没放回去、还没补的：再重置以前先说，也还能放进输入框', '上一次重置有 3 样没放回去。这次一重置，这里就不再列了：' in card and parts(pg).count() == 3 and '上一次从这里重置：' in card and '，办完了。' in card, card); shut(pg); ctl(reset=[42, None])

    # —— 没办成 ——
    ends = []; at(pg, STORE); ctl(say=[42, 'it', '合成：上周的也补好了。']); turn(pg, lambda: '上周的也补好了' in talk(pg), 40)
    for how in [{'fail': 'no room'}, {'fail': 'no room', 'empty': True}, {'fail': 'no room', 'empty': True, 'shut': True}]:
        ctl(reset=[42, how]); look(pg); go(pg).click(); turn(pg, lambda: pg.get_by_test_id('reset-again').count() == 1); pg.wait_for_timeout(400); ends.append((body(pg).split('\n')[0], '上周的也补好了' in talk(pg))); shut(pg, '知道了')
    check('没办成的：记录还是原来的样子、已经清空了、没收尾要去哪收，分开写，带上那台说的；窗口里也是这样', ends == [('没重置成，记录还是原来的样子。那台说：no room。', True), ('记录清空了，可是那台没能重新载入它。那台说：no room。', False), ('重置没收尾，现在说什么它都收不到。点右上角「在 DSH 打开」，在它的重置插件里收尾。那台说：no room。', False)], ends)
    ctl(reset=[42, None])

    # —— 清空以后就看不到的 ——
    quiet(pg); at(pg, STORE); ctl(say=[42, 'it', '合成：两件要你定。\n1. 三号柜的旧标签要不要换？建议：换\n2. 盘点改到周五行不行？建议：改']); turn(pg, lambda: '盘点改到周五' in talk(pg), 40); turn(pg, lambda: '等你' in row(pg, STORE).inner_text(), 45); ctl(say=[42, 'it', '合成：台账先补到前天了。']); strip = lambda pg: pg.get_by_test_id('session-todo').count(); had = turn(pg, lambda: strip(pg) == 1, 45); look(pg); card = body(pg)
    check('它问他的还有没答的：先说一声，清空以后就不再列了', '它问你的，还有没答的。先答了再重置：清空以后，这里就不再列了。' in card, [card, row(pg, STORE).inner_text()])
    # 新的记录还没读回来的那一会儿也不摆着旧的：把读记录的都扣住，清单重读过了再看
    old = lambda: [strip(pg), *[w for w in ['等你', '三号柜'] if w in row(pg, STORE).inner_text()]]; late, let_go = hold(pg, '**/api/node-sessions/messages?*'); go(pg).click(); turn(pg, lambda: '重置好了。' in toasts(pg)); until(pg, lambda: late() > 0 and old() == [0], 1500); pg.wait_for_timeout(600); gone = [late() > 0, old()]; let_go()
    until(pg, lambda: '盘点改到周五' not in talk(pg)); pg.wait_for_timeout(400); calm = old(); ctl(say=[42, 'it', '合成：一件要你定。\n1. 五号柜要不要也盘？建议：盘']); anew = turn(pg, lambda: '五号柜' in talk(pg) and '等你' in row(pg, STORE).inner_text() and '五号柜要不要也盘' in row(pg, STORE).inner_text(), 45)
    check('重置以后：窗口上面列着的旧事当时就收走，清单上也不再写着它在等；它再问的一件，照样看得到', had and gone == [True, [0]] and calm == [0] and anew, [had, gone, calm, row(pg, STORE).inner_text(), talk(pg)[-400:]])

    quiet(pg); at(pg, NIGHT); ctl(say=[41, 'it', '合成：停机的事要你定。', {'calls': [['pick', 'run_code', {'description': '问停机窗口', 'timeoutMs': 60_000, 'code': "const a = await tools.ask_user_question({questions: [{id: 'when', header: '停机窗口', question: '合成：哪个时段停下来检查？', options: [{label: '今晚 20:00'}, {label: '先不停'}]}]})"}]]}]); ctl(say=[41, 'back', 'pick', 'Error: code run failed (timeout): execution timed out during execution (60000ms)', True]); ctl(say=[41, 'it', '合成：没等到答复，先不停。'])
    asked = lambda pg: pg.get_by_test_id('seat-conversation-choice').count()
    missed = turn(pg, lambda: '没人答' in row(pg, NIGHT).inner_text() and asked(pg) == 1, 45); look(pg); go(pg).click(); turn(pg, lambda: '重置好了。' in toasts(pg)); calm = turn(pg, lambda: not any(w in row(pg, NIGHT).inner_text() for w in ['没人答', '哪个时段', '先不停']) and asked(pg) == 0, 5)
    check('没等到他选的几题也一样：重置以后，清单上、窗口里都不再提', missed and calm, [missed, row(pg, NIGHT).inner_text(), asked(pg)])
    quiet(pg); ctl(say=[41, 'it', '合成：夜班的记录都誊好了。']); turn(pg, lambda: '都誊好了' in row(pg, NIGHT).inner_text() and '都誊好了' in talk(pg), 45)
    pg.evaluate("async ([node, session]) => { const to = '/api/node-sessions/reset'; await fetch(to, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ node, session, own: true, request_id: 'c'.repeat(32) }) }); for (let i = 0; i < 6; i++) await fetch(`${to}?${new URLSearchParams({ node, session })}`); }", [node(pg), nth(41)])
    check('在别处重置的：这里没有开着小窗，窗口和清单也跟着换成新的记录', turn(pg, lambda: '都誊好了' not in talk(pg) and '都誊好了' not in row(pg, NIGHT).inner_text(), 45) and dialog(pg).count() == 0 and NIGHT in row(pg, NIGHT).inner_text(), [row(pg, NIGHT).inner_text(), talk(pg)[-300:]])

    # —— 那台收回了；别家的；版本旧的 ——
    quiet(pg); at(pg, NIGHT); ctl(voice=False); look(pg); card = body(pg); n = len(sent()); ctl(asks=False); ctl(voice=True); ctl(asks=True); pg.get_by_test_id('reset-open-hands').click(); until(pg, lambda: pg.get_by_test_id('open-hands-row').count() == 1 and pg.get_by_test_id('open-hands-go').get_attribute('href')); name, alone = dialog(pg).locator('.ant-modal-title').inner_text(), dialog(pg).count()
    with pg.context.expect_page() as other: pg.get_by_test_id('open-hands-go').click()
    its = other.value; its.wait_for_load_state(); its.get_by_text('允许', exact=True).first.click(); its.wait_for_load_state(); its.close(); back = turn(pg, lambda: dialog(pg).locator('.wm-reset-facts').count() == 1); shut(pg)
    check('在那台上收回了：写明还没开通，按钮就在旁边；再点一次「允许」，又回到重置的小窗。没有重置', '这台还没开通重置会话，或者收回了。' in card and name.startswith('开通重置会话 · ') and alone == 1 and back and sent(n) == [], [card, name, alone, back])
    at(pg, CODEX); none = key(pg).count(); at(pg, STOCK); key(pg).click(); until(pg, lambda: pg.get_by_test_id('open-hands-row').count() == 1 and pg.get_by_test_id('open-hands-row').get_attribute('data-state') == 'failed'); card = body(pg); shut(pg, '关掉')
    check('别家的没有「重置」；那台版本旧的，写明还没升级', none == 0 and '那台的 A2A-NET 还没升级，还给不了这一样' in card, [none, card])
    check('没有脚本错误，没有往外面去的请求', not pg.errors and outside == [], [pg.errors, outside]); pg.context.close()

    # —— 两档桌面视口 ——
    CALM = "() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity)"
    IN = "(e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }"
    WIDE = "() => [...document.querySelectorAll('.wm-main, .wm-ss-chat, .wm-ss-head, [data-composer-card], .ant-modal-body')].every((e) => e.scrollWidth <= e.clientWidth)"
    NAME = """() => { const q = (s) => document.querySelector('.wm-ss-head ' + s), box = (e) => e.getBoundingClientRect(), h = q('h2'), acts = [...q('.wm-ss-acts').children].map(box), sign = box(q('.wm-ss-sign'));
        return { name: h.innerText, whole: h.scrollWidth <= h.clientWidth, wide: h.clientWidth, buttons: acts.length, line: new Set(acts.map((r) => Math.round(r.top))).size === 1, apart: acts.every((r) => r.left >= sign.right || r.bottom <= sign.top || r.top >= sign.bottom), high: Math.round(box(document.querySelector('.wm-ss-head')).height) }; }"""
    for n, status in ((1, 'running'), (42, 'idle')): ctl(row=['甲', n, {'can': ['read', 'say', 'stop', 'files', 'rename'], 'status': status}])   # 真的会话都能改名：名字旁边还有一个按钮，最挤
    for w, h in [(1366, 768), (1093, 614)]:
        ctl(queue=[42, WORDS], reset=[42, {'miss': MISS, 'look': {'stopped': True}}]); pg = page(cfg['owner'], w, h); pg.goto(M + '/sessions'); pg.get_by_test_id('session-row').first.wait_for()
        at(pg, ROUND); busy, halt = pg.evaluate(NAME), pg.get_by_test_id('session-stop').inner_text(); at(pg, STORE); ctl(say=[42, 'it', '合成：一件要你定。\n1. 六号柜要不要也盘？建议：盘']); turn(pg, lambda: pg.get_by_test_id('session-let-go').count() == 1, 45); until(pg, lambda: pg.evaluate(CALM)); wait = pg.evaluate(NAME)
        check(f'{w}×{h}：多了「重置」，名字还是一个字都没截，在干活的、停着等你的都一样；五个按钮在一行，不压着状态', all(x['whole'] and x['line'] and x['apart'] and x['buttons'] == 5 for x in (busy, wait)) and [busy['name'], wait['name']] == [ROUND, STORE] and halt == ('停下这一轮' if w > 1199 else '停下'), [busy, wait, halt])
        bar = pg.evaluate(SMALL, '.wm-ss-head'), pale_in_both(pg, '.wm-ss-head'), pg.evaluate(WIDE), key(pg).evaluate(IN), pg.locator('.wm-ss-acts').bounding_box()['height']; look(pg); pg.wait_for_timeout(400); until(pg, lambda: pg.evaluate(CALM))
        small, pale, fits, wide = pg.evaluate(SMALL, '.ant-modal'), pale_in_both(pg, '.ant-modal'), dialog(pg).locator('.ant-modal-content').evaluate(IN), pg.evaluate(WIDE); left, right = [dialog(pg).locator('.ant-modal-footer button').nth(i).bounding_box() for i in (0, 2)]; apart = right['x'] - left['x'] - left['width']
        check(f'{w}×{h}：标题栏上的「重置」和小窗里每一样都点得中，整个看得见，不横着滚，浅色深色都看得清；「先不重置」和「重置」不挨着', bar[0] == small == [] and bar[1] == pale == [] and bar[2] and bar[3] and fits and wide and apart > 40, [bar, small[:5], pale[:5], fits, wide, apart])
        go(pg).click(); turn(pg, lambda: parts(pg).count() == 3 and step(pg).count() == 0); pg.wait_for_timeout(400); until(pg, lambda: pg.evaluate(CALM)); small, pale, fits, wide = pg.evaluate(SMALL, '.ant-modal'), pale_in_both(pg, '.ant-modal'), dialog(pg).locator('.ant-modal-content').evaluate(IN), pg.evaluate(WIDE)
        check(f'{w}×{h}：办完了、有几样没放回去的那一屏也一样；没有脚本错误', small == [] and pale == [] and fits and wide and not pg.errors and outside == [], [small[:5], pale[:5], fits, wide, pg.errors, outside])
        shut(pg, '知道了'); ctl(timers=[42, 12]); look(pg); pg.wait_for_timeout(400); until(pg, lambda: pg.evaluate(CALM)); small, pale, fits, wide = pg.evaluate(SMALL, '.ant-modal'), pale_in_both(pg, '.ant-modal'), dialog(pg).locator('.ant-modal-content').evaluate(IN), pg.evaluate(WIDE); card = body(pg); ctl(timers=[42, 0])
        check(f'{w}×{h}：挂着定时、要等那台升级的那一屏也一样', card.startswith(HELD(12)) and small == [] and pale == [] and fits and wide, [card, small[:5], pale[:5], fits, wide]); pg.context.close()
    ctl(queue=[42, []], reset=[42, None])

    pg = page(cfg['owner']); pg.goto(M + '/sessions'); pg.get_by_test_id('session-row').first.wait_for(); one = node(pg); pg.context.close()
    pg = page(cfg['person']); pg.goto(M + '/'); pg.get_by_test_id('home-summary').wait_for(); n = len(sent()); no = [pg.evaluate("([to, body]) => fetch(to, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status)", x) for x in
        [[f"/api/node-sessions/reset?node={one}&session={nth(42)}", None], ['/api/node-sessions/reset', {'node': one, 'session': nth(42), 'own': True, 'request_id': 'a' * 32}]]]
    check('普通员工：看不了，也重置不了', no == [403, 403] and sent(n) == [], no)
    b.close()
try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nsession-reset-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
