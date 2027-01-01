# -*- coding: utf-8 -*-
"""会话页：点了发送没送到的那一句，为什么，跟着框里的字一直写着。浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-tried-browser.py
  · 那台明说没接的：当场写明为什么；刷新了、换个标签页打开，字还在框里，上面就还写着几点、为什么；
  · 改了字就不写（那不是同一句了），改回来又写；他清空了，就不再记；别的标签页空着的框擦不掉它；换了人登录看不到；
  · 弹出「允许」、他还没去点就把这一页关了的：打开写着去哪点；点了「允许」再发一次就进去，那台认得出是同一句；
  · 没收到准信的：不说没送到，写会话里看到它没有；再点一次，用的还是原来的编号，那边只有一句；
  · 答复丢在半路、其实送到了的：打开写「已经送到了」，点一下把框清掉，不会再发一遍；页面一直开着的，会话里见到它，那一行也跟着换；
  · 带着图的：写明图没留下、要重新添；两档桌面视口、深浅两色：那一行和输入框、发送都看得见，点得中，看得清。TRIED_SHOT_DIR 写了就存图。"""
import base64, json, os, re, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both, turn

cfg = json.load(open(sys.argv[1]))
M, SHOTS = cfg['base'], os.environ.get('TRIED_SHOT_DIR', '')
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')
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

ID, NAME = 'claude-code:c4', '装配图校对'
CAN = ['read', 'files', 'say', 'steer', 'queue', 'stop', 'recall', 'rename', 'image', 'goal']
ONE, TWO, THREE = '先把第 3 张的孔距核一遍。', '第 5 张的公差也对一下。', '第 7 张的标题栏补上。'
FOUR, FIVE, SIX = '第 8 张先别动，等总图。', '照这张图改第 9 张的倒角。', '第 10 张核完，把差在哪写成两行，再接着做第 11 张。'
SEVEN, NEXT = '第 12 张的图号改好了说一声。', '第 2 张也核完了，没有出入。'
DRAFT = '那个窗口里有你打了一半没发的字，先去发掉或删掉。这句没有送过去。'
UNSURE = '没收到结果，不知道送到没有。先看看会话里有没有这句话；没有就再点一次，同一句不会送两遍。'
LOOK = '看不出它收下了：可能还停在它的输入框里，也可能没打进去。去那个窗口看一眼。'
HERE = '这句已经送到了，不用再发。 清掉'
now = lambda: round(time.time() * 1000)

def walk(p):
    b = p.chromium.launch(); outside = []; every = []
    def begun(pg): pg.errors = []; every.append(pg); pg.on('pageerror', lambda e: pg.errors.append(str(e))); return pg
    def page(w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': cfg['owner'], 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.clock.install()
        return begun(pg)
    T = lambda pg, name: pg.get_by_test_id(name)
    texts = lambda pg, name: [' '.join(t.split()) for t in T(pg, name).all_inner_texts()]
    box = lambda pg: pg.locator('[data-composer-input]').first
    out = lambda pg: pg.locator('[data-composer-card] [aria-label*=发送]:visible')
    left = lambda pg: box(pg).inner_text().strip()
    why = lambda pg: texts(pg, 'seat-conversation-send-error')
    here = lambda pg: texts(pg, 'seat-conversation-tried')
    says = lambda pg, text: sum(text in t for t in pg.locator('[data-chat-flow-kind=user]').all_inner_texts())
    into = lambda text=None: [g['body'] for g in ctl()['got'] if g['path'].endswith('/prompt') and g['body']['id'] == ID and text in (None, g['body']['text'])]
    ids = lambda text: sorted({x['request_id'] for x in into(text)})
    noted = lambda pg: {k: v['text'] for k, v in (json.loads(pg.evaluate("localStorage.getItem('wm.tried')") or '{}').get('at') or {}).items()}
    past = lambda pg, words: until(pg, lambda: len(why(pg)) == 1 and re.fullmatch(r'上次（\d\d:\d\d）' + re.escape(words), why(pg)[0]) is not None)
    def shot(pg, name):
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'))
    def ready(pg): pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]').first.wait_for(); T(pg, 'sessions-many').wait_for(); until(pg, lambda: box(pg).is_visible()); return pg
    def opened(pg): pg.goto(M + '/sessions?s=' + urllib.parse.quote(ID)); return ready(pg)
    def again(pg): pg.reload(); return ready(pg)
    def write(pg, text):
        """清掉原来的，照人那样一个字一个字算数：先点进框里"""
        box(pg).click(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.press('Backspace'); pg.wait_for_timeout(100); box(pg).fill(text); until(pg, lambda: left(pg) == text)
    def say(pg, text): write(pg, text); out(pg).click()
    def rests(): ctl(live=[ID, {'state': 'idle'}], clearHeld=ID, windows=[])
    def silent(pg, text):
        """说一句，页面自己送的三次那台都没应答"""
        ctl(windows=['silent'] * 3); say(pg, text)
        for k in (1, 2, 3): until(pg, lambda: len(into(text)) == k); pg.wait_for_timeout(300); k < 3 and pg.clock.fast_forward(3_100)
        return until(pg, lambda: why(pg) == [UNSURE])

    rested = lambda: {'state': 'idle', 'can': CAN, 'mtimeMs': now()}
    ctl(chats=True, native=True, heard=True, away=rested(), live=[ID, {'state': 'idle'}])
    pg = page()
    def part(run):
        """一段没走完，记一处不过，后面的照走：一次看全哪几处不对"""
        global fail
        try: run()
        except Exception: fail += 1; print('  ✗', f'「{run.__doc__}」这一段没走完'); traceback.print_exc(); shot(pg, f'broken-{run.__name__}')

    @part
    def refused():
        '那台明说没接'
        opened(pg); side = begun(pg.context.new_page()); opened(side)
        ctl(allow=True, windows=['draft']); say(pg, ONE); n = until(pg, lambda: why(pg) == [DRAFT]) and len(into())
        check('没接的当场写明为什么，字还在框里', n == 1 and left(pg) == ONE and says(pg, ONE) == 0, [n, why(pg), left(pg)])
        again(pg); stays = past(pg, '没送到：' + DRAFT); shot(pg, 'refused-1366')
        check('刷新以后：字还在框里，上面写着几点、没送到、为什么；没有替他再发', stays and left(pg) == ONE and len(into()) == n, [why(pg), left(pg), len(into()), n])
        other = begun(pg.context.new_page()); opened(other)
        check('换一个标签页打开，也写着', past(other, '没送到：' + DRAFT) and left(other) == ONE, [why(other), left(other)]); other.close()
        ctl(say=[ID, 'it', NEXT], away=rested()); pg.clock.fast_forward(31_000); read = until(side, lambda: NEXT in side.locator('.wm-ss-chat').inner_text())
        check('先前就开着、框空着的另一个标签页，会话里来了新话，也不把这边记下的擦掉', read and left(side) == '' and why(side) == [] and list(noted(pg).values()) == [ONE], [read, left(side), why(side), noted(pg)]); side.close()

    @part
    def edits():
        '改了字、清空了、换了人'
        box(pg).click(); pg.keyboard.type('另'); gone = until(pg, lambda: why(pg) == []); pg.keyboard.press('Backspace'); back = until(pg, lambda: left(pg) == ONE) and past(pg, '没送到：' + DRAFT)
        check('改了一个字就不写了，那不是没送到的那一句；改回来又写着', gone and back, [gone, back, left(pg), why(pg)])
        pg.evaluate("localStorage.setItem('wm.tried', localStorage.getItem('wm.tried').replace(/\"who\":\"[^\"]*\"/, '\"who\":\"user:synthetic-other\"'))"); mine = noted(pg); again(pg); pg.wait_for_timeout(600)
        check('别人登录时记下的，不给这个人看', len(mine) == 1 and why(pg) == [] and left(pg) == ONE, [mine, why(pg)])
        ctl(windows=['draft']); out(pg).click(); until(pg, lambda: why(pg) == [DRAFT]); again(pg); stays = past(pg, '没送到：' + DRAFT)
        box(pg).click(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.press('Backspace'); none = until(pg, lambda: noted(pg) == {} and why(pg) == [] and left(pg) == '')
        write(pg, ONE); pg.wait_for_timeout(400)
        check('他把框清空了，就不再记；以后再打同样的字，不提那一回', stays and none and why(pg) == [] and left(pg) == ONE, [stays, none, noted(pg), why(pg)])
        ctl(windows=['draft']); out(pg).click(); until(pg, lambda: why(pg) == [DRAFT]); again(pg); past(pg, '没送到：' + DRAFT); out(pg).click()
        check('再点一次发送，这回进去了：框空了，那一行收走，也不再记', until(pg, lambda: left(pg) == '' and why(pg) == [] and noted(pg) == {} and says(pg, ONE) == 1), [left(pg), why(pg), noted(pg), says(pg, ONE)])

    @part
    def asks():
        '弹出「允许」，还没点就把这一页关了'
        rests(); one = page(); opened(one); say(one, TWO); code = until(one, lambda: 'HKMQ' in ' '.join(texts(one, 'seat-conversation-confirm')))
        check('等他去点「允许」的时候，只写去哪点，不同时写没送到', code and why(one) == [] and left(one) == TWO, [texts(one, 'seat-conversation-confirm'), why(one)])
        again(one); stays = past(one, '没送到：那台电脑上要你点一次「允许」，还没等到。再点一次发送，到那台电脑上点「允许」。'); shot(one, 'asks-1366')
        check('这时候把页面关了再打开：写着为什么没送到、去哪点；自己不再去问', stays and left(one) == TWO and T(one, 'seat-conversation-confirm').count() == 0, [why(one), texts(one, 'seat-conversation-confirm')])
        ctl(allow=True); out(one).click(); went = until(one, lambda: left(one) == '' and why(one) == [] and says(one, TWO) == 1)
        check('点了「允许」，再点一次发送就进去了；那台收到的是同一个编号，只有一句', went and len(into(TWO)) >= 2 and len(ids(TWO)) == 1 and noted(one) == {}, [went, left(one), why(one), says(one, TWO), ids(TWO)]); one.context.close()

    @part
    def unsure():
        '没收到准信'
        rests(); opened(pg); first = silent(pg, THREE); again(pg)
        stays = past(pg, '点了发送，没收到结果，不知道送到没有。会话里还没看到这句，要发就再点一次。'); shot(pg, 'unsure-1366')
        check('送了三次那台都没应答：刷新以后不说没送到，写着会话里看过了、还没有这一句', first and stays and left(pg) == THREE, [first, why(pg), left(pg)])
        out(pg).click(); went = until(pg, lambda: left(pg) == '' and why(pg) == [] and says(pg, THREE) == 1)
        check('再点一次发送：用的还是原来的编号，那边只有一句', went and len(into(THREE)) == 4 and len(ids(THREE)) == 1, [went, left(pg), why(pg), [x['request_id'] for x in into(THREE)]])

    @part
    def arrives():
        '答复丢在半路，其实送到了'
        rests(); opened(pg); ctl(windows=['lost']); say(pg, FOUR); until(pg, lambda: len(into(FOUR)) == 1); again(pg)
        came = until(pg, lambda: here(pg) == [HERE]); shot(pg, 'arrived-1366'); small = pg.evaluate(SMALL, '.wm-ss-chat')
        check('答复还没回来就刷新了，那台其实收下了：写「已经送到了」，不写没送到', came and why(pg) == [] and left(pg) == FOUR and says(pg, FOUR) == 1 and small == [], [here(pg), why(pg), left(pg), says(pg, FOUR), small])
        other = begun(pg.context.new_page()); opened(other); same = until(other, lambda: here(other) == [HERE]); other.close()
        T(pg, 'seat-conversation-tried').get_by_role('button', name='清掉').click(); clear = until(pg, lambda: left(pg) == '' and here(pg) == [] and noted(pg) == {})
        check('换个标签页也这么写；点「清掉」，框空了，那一行收走，没有再发一遍', same and clear and len(into(FOUR)) == 1, [same, clear, left(pg), here(pg), len(into(FOUR))])
        rests(); first = silent(pg, SEVEN); ctl(say=[ID, 'they', SEVEN, 'user']); pg.clock.fast_forward(16_000)
        check('页面一直开着的：会话里见到它了，「没收到结果」那一行跟着换成「已经送到了」', first and until(pg, lambda: here(pg) == [HERE]) and why(pg) == [] and left(pg) == SEVEN and says(pg, SEVEN) == 1, [first, here(pg), why(pg), left(pg), says(pg, SEVEN)])

    @part
    def picture():
        '带着图的'
        rests(); opened(pg); T(pg, 'session-image-input').set_input_files({'name': 'a.png', 'mimeType': 'image/png', 'buffer': PNG}); box(pg).fill(FIVE); until(pg, lambda: left(pg) == FIVE and out(pg).is_enabled()); ctl(windows=['draft']); out(pg).click(); first = until(pg, lambda: why(pg) == [DRAFT])
        again(pg); stays = past(pg, '没送到：' + DRAFT + '当时带着的 1 张图没留下，要重新添。')
        check('刷新以后字还在、图不在了：写明要重新添', first and stays and left(pg) == FIVE, [first, why(pg), left(pg)])
        T(pg, 'session-image-input').set_input_files({'name': 'b.png', 'mimeType': 'image/png', 'buffer': PNG})
        check('图添回来了，就不再提图', past(pg, '没送到：' + DRAFT), why(pg)); pg.context.close()

    @part
    def fits():
        '放得下、点得中、看得清'
        for w, h in ((1366, 768), (1093, 614)):
            rests(); one = page(w, h); opened(one); ctl(allow=True, windows=['unsent']); say(one, SIX); first = until(one, lambda: why(one) == [LOOK]); again(one); stays = past(one, '点了发送，' + LOOK)
            line, field, send = (x.bounding_box() for x in (T(one, 'seat-conversation-send-error'), box(one), out(one))); seen = all(x and x['y'] >= 0 and x['y'] + x['height'] <= h and x['x'] >= 0 and x['x'] + x['width'] <= w for x in (line, field, send))
            check(f'{w}×{h}：看不出收没收下的，打开以后也这么写；那一行、输入框、发送都在眼前，不叠在一起', first and stays and seen and line['y'] + line['height'] <= field['y'] + 1, [first, why(one), line, field, send])
            check(f'{w}×{h}：页面不横滚，点得中，深浅两色都看得清', one.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 0 and one.evaluate(SMALL, '.wm-ss-chat') == [] and pale_in_both(one, '.wm-ss-chat') == [], [one.evaluate(SMALL, '.wm-ss-chat'), pale_in_both(one, '.wm-ss-chat')])
            shot(one, f'unsent-{w}')
            if SHOTS: turn(one, 'dark'); one.wait_for_timeout(300); shot(one, f'unsent-{w}-dark')
            one.context.close()
    check('别处的地址一次也没去连，页面没有出错', outside == [] and all(x.errors == [] for x in every), [outside[:3], [x.errors[:2] for x in every if x.errors]])
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception: fail += 1; traceback.print_exc()
print(f'\nsession-tried-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
