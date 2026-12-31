# -*- coding: utf-8 -*-
"""会话页「某某可以对他说话」的开关：别的电脑上开着的窗口，他打开了，部署方指定的那个智能体才说得进去。浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-lets-browser.py
  · 每个别的电脑上的窗口都有这个开关，默认关；节点自己的 DSH 会话没有；开不了的，点了写为什么，一次也不去问那台；
  · 头一次从这个浏览器开，要他去那台电脑上点「允许」，点了才算开；「不等了」就是没开；
  · 开着的看得出来：按钮按着、清单那一行写着是谁、页头能只看这几个；
  · 智能体用自己的名字说进去，记录里写着是它说的，不写成他本人；那台固定接的头一行收起来，它的话一字不差；排着的也写着是它发来的，他撤不了；
  · 它派的活，收尾问的是它，不进「等你」；写明要属主定的才进；
  · 关掉当场就算：它再说进不去，排着的一起撤下，写明撤下几句、几句来不及；那台没应答的、还没跟着关的，都写明；
  · 两档桌面视口、深浅两色：放得下、点得中、看得清。LETS_SHOT_DIR 写了就存图。"""
import json, os, re, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M, SHOTS = cfg['base'], os.environ.get('LETS_SHOT_DIR', '')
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

ID, NAME, WHO = 'claude-code:c4', '装配图校对', '合成策划'
OTHER = 'codex:019b67d2-1071-70a6-b254-0123456789ab'
CAN = ['read', 'files', 'say', 'steer', 'queue', 'stop', 'recall', 'rename', 'image']
OFF, ON = f'让{WHO}对他说话', f'{WHO}可以对他说话'
FIRST = '先把第 3 张和第 9 张的孔距再核一遍，差在哪写成两行。\n\n核完接着做第 10 张。'
SECOND, THIRD, LAST = '第 10 张的标题栏照总图写。', '写完把改过的几张列出来。', '列好了先放着，等他看。'
now = lambda: round(time.time() * 1000)

def walk(p):
    b = p.chromium.launch(); outside = []; every = []
    def page(w=1366, h=768, dark=False):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        if dark: ctx.add_init_script("localStorage.setItem('wm.theme', 'dark')")
        ctx.add_cookies([{'name': 'session_id', 'value': cfg['owner'], 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.errors = []; every.append(pg); pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg
    T = lambda pg, name: pg.get_by_test_id(name)
    flat = lambda text: ' '.join(text.split())
    texts = lambda pg, name: [flat(t) for t in T(pg, name).all_inner_texts()]
    row = lambda pg, name=NAME: T(pg, 'session-row').filter(has=pg.locator('b', has_text=re.compile(f'^{name}$'))).first
    shown = lambda pg: [flat(t) for t in T(pg, 'session-row').locator('b').all_inner_texts()]
    toasts = lambda pg: ' '.join(flat(t) for t in pg.locator('.ant-message-notice').all_inner_texts())
    switch = lambda pg: T(pg, 'session-lets')
    look = lambda pg: (flat(switch(pg).inner_text()), switch(pg).get_attribute('aria-pressed'))
    idle = lambda pg: pg.locator('[data-testid=session-lets].ant-btn-loading').count() == 0
    asked = lambda: [g['body'] for g in ctl()['got'] if g['path'].endswith('/lets')]
    said = lambda: [g['body'] for g in ctl()['got'] if g['path'].endswith('/prompt') and g['body']['id'] == ID]
    lined = lambda pg: [flat(t) for t in T(pg, 'seat-conversation-queued-item').all_inner_texts()]
    bubbles = lambda pg: [t for t in pg.locator('[data-chat-flow-kind=user]').all_inner_texts()]
    def shot(pg, name):
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'))
    def opened(pg, sid=ID):
        pg.goto(M + '/sessions?s=' + urllib.parse.quote(sid)); pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]').first.wait_for(); T(pg, 'sessions-many').wait_for()
    def looks(pg): pg.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")   # 清单半分钟读一遍；当他切走又切回来，马上再读
    def comes(pg, test, ms=20_000):
        for _ in range(ms // 1500):
            looks(pg)
            if until(pg, test, 1500): return True
        return False
    def quiet(pg): until(pg, lambda: pg.locator('.ant-message-notice').count() == 0, 12_000)
    def speak(text, how='queue', **more): return ctl(agent=[2, 'session_say', {'node': node, 'session': ID, 'text': text, 'how': how, **more}])['did']
    def wide(pg): return pg.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth')
    # 标题栏里哪两样叠在一起、哪一样出了界
    CLASH = """() => {
        const head = document.querySelector('.wm-ss-head'), box = head.getBoundingClientRect(), out = [];
        const parts = [...head.querySelectorAll('h2, .wm-ss-rename-btn, .wm-ss-rename > *, .wm-ss-acts > *, .wm-ss-sign, .wm-ss-n, .wm-session-origin')].filter((e) => e.getClientRects().length).map((e) => [(e.innerText || e.tagName).trim().slice(0, 12), e.getBoundingClientRect()]);
        parts.forEach(([name, a], i) => {
            if (a.left < box.left - 1 || a.right > box.right + 1 || a.bottom > box.bottom + 1) out.push(name + ' 出界');
            for (const [other, b] of parts.slice(i + 1)) if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) out.push(name + '×' + other);
        });
        return out;
    }"""

    ctl(chats=True, native=True, heard=True, away={'state': 'idle', 'can': CAN, 'mtimeMs': now()}, live=[ID, {'state': 'idle'}])
    # 没开通的那台只写着为什么读不到，没有会话；清单按地址排，它可能排在最前
    find = lambda: next((n['node'], s) for n in ctl(agent=[2, 'session_list', {}])['did']['nodes'] for s in n.get('sessions', []) if s['id'] == ID)
    node, mine = find()[0], lambda: find()[1]

    pg, everyone = page(), []
    def part(run):
        """一段没走完，记一处不过，后面的照走：一次看全哪几处不对"""
        global fail
        try: run()
        except Exception: fail += 1; print('  ✗', f'「{run.__doc__}」这一段没走完'); traceback.print_exc(); shot(pg, f'broken-{run.__name__}')

    @part
    def older():
        '那台还是旧的：有这个开关，写明为什么开不了'
        opened(pg); switch(pg).wait_for(); old = look(pg)
        switch(pg).click(); why = until(pg, lambda: '现在开不了：那台电脑上的程序还是旧的，换成新的才开得了。' in toasts(pg))
        check('别的电脑上的窗口有这个开关，默认关；那台还是旧的，点了写明为什么开不了，一次也没去问那台', old == (OFF, 'false') and why and asked() == [], [old, toasts(pg), asked()])
        refused = speak(FIRST)
        check('没开的：智能体说不进去，回它的那句写明要属主本人打开；清单里它看到的这一行是说不了的', f'要属主本人在会话页上给它打开「{ON}」' in json.dumps(refused, ensure_ascii=False) and mine().get('say') is False and said() == [], [refused, mine()])
        pg.goto(M + '/sessions?s=' + cfg['ask']); T(pg, 'session-watch').wait_for()
        check('节点自己的 DSH 会话没有这个开关：智能体本来就能用自己的名字对它说', switch(pg).count() == 0 and T(pg, 'session-watch').count() == 1, switch(pg).count())

    @part
    def opens():
        '换上新的了：头一次从这个浏览器开'
        ctl(lets=True); opened(pg); quiet(pg); switch(pg).click()
        code = until(pg, lambda: 'HKMQ' in ' '.join(texts(pg, 'by-hand-confirm'))), look(pg)[1], T(pg, 'session-row-lets').count(); shot(pg, 'asking-1366')
        check('头一次从这个浏览器开：写着去那台电脑上点「允许」和短码，这时还没算开', code == (True, 'false', 0), [code, texts(pg, 'by-hand-confirm')])
        T(pg, 'by-hand-confirm').get_by_role('button', name='不等了').click(); quit = until(pg, lambda: T(pg, 'by-hand-confirm').count() == 0 and idle(pg)); ctl(allow=True); pg.wait_for_timeout(3500)
        check('点「不等了」：不再去问，那台后来点了「允许」也没有开', quit and look(pg) == (OFF, 'false') and mine().get('say') is False, [quit, look(pg), mine()])
        # 清单先扣着不给：按钮不等清单读回来
        late, hold = [], [True]; quiet(pg); pg.route(re.compile(r'/api/node-sessions\?node='), lambda r: late.append(r) if hold else r.continue_()); n = len(asked()); switch(pg).click()
        on = until(pg, lambda: look(pg) == (ON, 'true')), until(pg, lambda: f'打开了，{WHO}可以对他说话。它说的写着是它说的；要你点「允许」的框，照旧只认你。再点一下就关。' in toasts(pg)); sent = asked()[n:]
        asking = len(late); hold.clear(); [r.continue_() for r in late]
        check('点一下就开：清单还没读回来，按钮已经按着了，说清楚开了会怎样', on == (True, True) and asking > 0, [on, look(pg), toasts(pg), asking])
        check('那台收到的：是哪个会话、让哪一个智能体，写明是他本人、从哪个浏览器点的', len(sent) == 1 and sent[0]['id'] == ID and sent[0]['on'] is True and sent[0]['agent'] == {'id': 'mcp:synthetic-speaker', 'name': WHO} and sent[0]['speaker']['kind'] == 'owner' and len(sent[0]['browser']['id']) >= 32, sent)
        seen = until(pg, lambda: texts(pg, 'session-row-lets') == [WHO]), row(pg).get_by_test_id('session-row-lets').count(), texts(pg, 'sessions-filter-lets')
        check('清单上这一行写着让谁说话，页头写着有几个', seen == (True, 1, [f'1 个让{WHO}说话']), [seen, texts(pg, 'session-row-lets')]); shot(pg, 'on-1366')

    @part
    def sifts():
        '只看开着的'
        nonlocal everyone; quiet(pg); far = T(pg, 'sessions-outside')
        ctl(tells={43: {}}, outside=[[71, '冷却水水质月报', {'id': 'g-1', 'state': 'stopped', 'why': 'blocked', 'rounds': 2, 'maxRounds': 9}]]); comes(pg, lambda: far.count() == 1)
        everyone = shown(pg); T(pg, 'sessions-filter-lets').click(); only = until(pg, lambda: shown(pg) == [NAME]), T(pg, 'sessions-filter-lets').get_attribute('aria-pressed'), far.count(); shot(pg, 'only-1366')
        T(pg, 'sessions-filter-lets').click(); back = until(pg, lambda: shown(pg) == everyone and far.count() == 1)
        check('页头那一枚点一下，只剩开着的，没入网的那几个也收起；再点一下，都回来', len(everyone) > 3 and only == (True, 'true', 0) and back, [len(everyone), only, back, far.count()])
        ctl(tells={}, outside=[]); comes(pg, lambda: far.count() == 0)

    @part
    def speaks():
        '智能体说'
        n = len(said()); did = speak(FIRST); came = comes(pg, lambda: any('孔距再核一遍' in t for t in bubbles(pg))); body = said()[n:]
        check('它用自己的名字说进去：那台收到的写明是它，不带他的浏览器，也不说是替他说的', did.get('delivered') == 'steered' and len(body) == 1 and body[0]['speaker'] == {'kind': 'agent', 'id': 'mcp:synthetic-speaker', 'name': WHO} and 'browser' not in body[0] and body[0]['text'] == FIRST, [did, body])
        mark = pg.locator('[data-chat-flow-kind=user]').filter(has_text='孔距再核一遍').first; whole = mark.inner_text() if came else ''
        check('记录里写着是它说的，不写成他本人；那台接的头一行收起来，它的话一字不差', came and f'{WHO}（智能体）' in whole and '本人' not in whole and [t for t in FIRST.split('\n') if t] == [t for t in whole.split('\n') if t in FIRST and t], whole); shot(pg, 'said-1366')
    @part
    def closings():
        '它派的活，收尾问的是它；写明要属主定的才算在问他'
        asks = lambda: NAME in [flat(t) for t in T(pg, 'sessions-waiting').locator('[data-testid=session-row] b').all_inner_texts()]
        sign = lambda: flat(pg.locator('.wm-ss-head .wm-ss-sign').first.inner_text())
        def closes(text):
            ctl(say=[ID, 'it', text], live=[ID, {'state': 'idle'}]); last = text.split('\n')[-1]
            return comes(pg, lambda: last in flat(pg.locator('[data-chat-flow-kind=assistant-step]').last.inner_text()) and '在干活' not in sign())
        T(pg, 'owed-let-go').click(timeout=6000); let = until(pg, lambda: not asks()); one = closes('第 3 张差 2 毫米，第 9 张对得上。\n\n第 3 张先按总图改，还是先放着？'); pg.wait_for_timeout(600)
        check('它派的活做完了，收尾问的是它：不进「等你」，上面也不摆', let and one and not asks() and T(pg, 'session-owed').count() == 0, [let, one, sign(), texts(pg, 'session-owed')])
        speak('第 3 张按总图改。'); own = closes('第 3 张改好了，第 10 张缺标题栏。\n\n标题栏要不要一起补，请属主定。'), comes(pg, asks); shot(pg, 'asks-1366')
        check('收尾写明要属主定的：进「等你」，上面摆着问的那句', own == (True, True) and any('标题栏要不要一起补' in t for t in texts(pg, 'session-owed')), [own, sign(), texts(pg, 'session-owed')])
        speak('标题栏等属主定，先把第 11 张核了。'); comes(pg, lambda: '在干活' in sign())

        two = speak(SECOND), speak(THIRD); waits = comes(pg, lambda: T(pg, 'seat-conversation-queue-toggle').count() == 1)
        T(pg, 'seat-conversation-queue-toggle').click(timeout=6000); held = lined(pg); buttons = T(pg, 'seat-conversation-queued-item').get_by_role('button').count(); shot(pg, 'queued-1366')
        check('它在忙：智能体说的排着，写着是谁发来的，不带那台接的头一行；他这里没有「撤回」', [d.get('delivered') for d in two] == ['queued', 'queued'] and waits and held == [f'{WHO}发来的：{SECOND} 排着', f'{WHO}发来的：{THIRD} 排着'] and buttons == 0, [two, held, buttons])
        took = ctl(agent=[2, 'session_say', {'node': node, 'session': ID, 'recall': two[1]['id']}])['did']; left = comes(pg, lambda: lined(pg) == [f'{WHO}发来的：{SECOND} 排着'])
        check('它自己说的，它撤得回来', took.get('recalled') is True and left, [took, lined(pg)])

    @part
    def shuts():
        '关'
        speak(LAST); comes(pg, lambda: len(texts(pg, 'seat-conversation-queue-toggle')) == 1); quiet(pg); ctl(slips=1); T(pg, 'sessions-filter-lets').click(); until(pg, lambda: shown(pg) == [NAME]); n = len(asked()); switch(pg).click()
        shut = until(pg, lambda: look(pg) == (OFF, 'false')), until(pg, lambda: f'关上了，{WHO}说不进去了。它排着的 1 句一起撤下来了。有 1 句来不及撤，可能已经进去了。' in toasts(pg)); body = asked()[n:]; ctl(slips=0)
        check('再点一下就关：写明排着的撤下来几句、几句来不及', shut == (True, True) and len(body) == 1 and body[0]['on'] is False and 'browser' not in body[0], [shut, toasts(pg), body])
        after = until(pg, lambda: shown(pg) == everyone or len(shown(pg)) == len(everyone)), T(pg, 'session-row-lets').count(), T(pg, 'sessions-filter-lets').count()
        check('一个开着的都没有了：清单自己回到全部，不留一张空的；那一行和页头上的都收走', after == (True, 0, 0), [after, shown(pg)])
        n = len(said()); no = speak('关了以后再说一句。')
        check('关了它就说不进去，那台一个字都没收到', f'打开「{ON}」' in json.dumps(no, ensure_ascii=False) and said()[n:] == [] and mine().get('say') is False, [no, said()[n:]])

    @part
    def silent():
        '关的时候那台没应答：市场这边当场就关，那台的还开着'
        ctl(clearHeld=ID, live=[ID, {'state': 'idle'}]); opened(pg); switch(pg).click(); until(pg, lambda: look(pg) == (ON, 'true')); quiet(pg); ctl(letsReplies=['silent']); switch(pg).click()
        late = until(pg, lambda: f'关上了，{WHO}说不进去了。那台电脑没应答：它一连上就先关，排着的不会抢先进去。' in toasts(pg)), look(pg); half = until(pg, lambda: texts(pg, 'session-lets-half') == [f'这边关上了，{WHO}说不进去了。那台还没跟着关，这里过一会儿自己再去关一次。']); shot(pg, 'half-1366')
        check('关的时候那台没应答：这边照样当场关，写明那台还没跟着关、接下来会怎样', late == (True, (OFF, 'false')) and half and mine().get('say') is False, [late, texts(pg, 'session-lets-half'), toasts(pg)])
        ctl(door=[ID, None]); opened(pg)
        check('那台也关了：那一行说明自己收走', until(pg, lambda: look(pg) == (OFF, 'false') and T(pg, 'session-lets-half').count() == 0), texts(pg, 'session-lets-half'))

    @part
    def lost():
        '开的时候答复丢了：拿同一个编号再问，只算一次'
        n = len(asked()); ctl(letsReplies=['lost']); switch(pg).click(); sure = until(pg, lambda: look(pg) == (ON, 'true'), 20_000); body = asked()[n:]
        check('开的时候答复丢了：自己拿同一个编号再问，问到开着才算开', sure and len(body) == 2 and len({x['request_id'] for x in body}) == 1, [sure, body])
        # 在那台自己的页面上关掉了：清单再读一遍，按钮跟着回来
        ctl(door=[ID, None]); opened(pg)
        check('在那台自己的页面上关掉了：这里照那台此刻的样子写', until(pg, lambda: look(pg) == (OFF, 'false')) and T(pg, 'session-row-lets').count() == 0, look(pg))

    @part
    def cannot():
        '此刻开不了的几种'
        ctl(row=['甲', ID, {'can': ['read', 'files'], 'mute': 'off', 'cannot': {'steer': 'off', 'lets': 'off'}}]); opened(pg); quiet(pg); n = len(asked()); switch(pg).click()
        check('那台停了「替你打字」：点了写明去哪打开', until(pg, lambda: '现在开不了：那台电脑停用了「替你打字」，在那台上打开以后才开得了。' in toasts(pg)) and asked()[n:] == [], toasts(pg))
        ctl(row=['甲', ID, {'can': CAN, 'mute': None, 'cannot': None}])
        fresh = page(); ctl(allow=False); opened(fresh); switch(fresh).click()
        check('那台电脑上点了「不允许」的浏览器：开不了，写明几时能再试', until(fresh, lambda: '这个浏览器在那台电脑上被点了「不允许」，没有打开。十分钟后可以再试一次。' in toasts(fresh)) and look(fresh) == (OFF, 'false'), [toasts(fresh), look(fresh)]); fresh.context.close()

    @part
    def fits():
        '放得下、点得中、看得清：标题栏最挤的时候'
        ctl(row=['甲', ID, {'can': CAN, 'state': 'working'}], live=[ID, {'state': 'working'}]); opened(pg); quiet(pg); switch(pg).click(); until(pg, lambda: look(pg) == (ON, 'true')); pg.context.close()
        for w, h, dark in ((1366, 768, False), (1366, 768, True), (1093, 614, False), (1093, 614, True)):
            one = page(w, h, dark); opened(one); until(one, lambda: switch(one).get_attribute('aria-pressed') == 'true' and T(one, 'session-stop').count() == 1); one.wait_for_timeout(300)
            head = one.locator('.wm-ss-head').first.evaluate("e => Math.max(e.scrollWidth - e.clientWidth, ...[...e.querySelectorAll('h2, .wm-ss-lets-name')].map((x) => x.scrollWidth - x.clientWidth))"); tight = one.evaluate(SMALL, '.wm-ss-head') + one.evaluate(SMALL, '[data-testid=sessions-many]')
            check(f'{w}×{h}{"深色" if dark else ""}：标题栏放得下，会话名和智能体的名字都看得全，页面不横滚，按钮都点得中', wide(one) <= 0 and head <= 0 and tight == [] and one.evaluate("document.documentElement.dataset.theme || 'light'") == ('dark' if dark else 'light'), [wide(one), head, tight])
            if not dark: check(f'{w}×{h}：深浅两色都看得清', pale_in_both(one, '.wm-ss-head') == [] and pale_in_both(one, '[data-testid=sessions-many]') == [], [pale_in_both(one, '.wm-ss-head'), pale_in_both(one, '[data-testid=sessions-many]')])
            shot(one, f'on-{w}{"-dark" if dark else ""}')
            if not dark:
                T(one, 'session-rename').click(); T(one, 'session-rename-input').wait_for(); one.wait_for_timeout(200); at = one.evaluate(CLASH), one.evaluate(SMALL, '.wm-ss-head'), round(T(one, 'session-rename-input').bounding_box()['width']), T(one, 'session-stop').is_visible(), switch(one).is_visible(); shot(one, f'rename-{w}')
                T(one, 'session-rename-cancel').click(); back = until(one, lambda: switch(one).is_visible() and T(one, 'session-watch').is_visible())
                check(f'{w}×{h}：正在改名：名字那一格够写，「保存」「取消」点得中；别的按钮先让开，只留「停下」，改完都回来', at[:2] == ([], []) and at[2] >= 160 and at[3:] == (True, False) and back, [at, back])
                if w == 1366:
                    room = [[n, one.set_viewport_size({'width': n, 'height': 768}) or one.wait_for_timeout(200) or one.evaluate(CLASH), one.locator('.wm-ss-head h2').evaluate('(e) => e.clientWidth')] for n in (1439, 1320, 1319, 1200, 1199, 1093, 1024, 992)]
                    check('窗口从 1439 一路收到 992 宽：标题栏里没有两样叠在一起，也没有出界的，会话名一直看得见', all(x[1] == [] and x[2] > 24 for x in room), room)
            one.context.close()
    check('别处的地址一次也没去连，页面没有出错', outside == [] and all(x.errors == [] for x in every), [outside[:3], [x.errors[:2] for x in every if x.errors]])
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception: fail += 1; traceback.print_exc()
print(f'\nsession-lets-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
