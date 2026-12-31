# -*- coding: utf-8 -*-
"""会话页里的「一直做下去」：写一句要的结果，它自己一轮接一轮做到完（只给市场属主）。浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-goal-browser.py
  · 按钮给没有目标的，闲着、在干活的都给；点开就地写，先替他填好一句，后面固定接的那一句看得见，这时候什么都没送出去；
  · 写了一半的，去看别的会话、刷新网页都还在；清空了再取消，下次照旧替他填好；
  · 点一下就设上：送去的就是他看到的那几句；清单还没跟上，那一条已经写着在转，按钮收着；
  · 目标的原话：记录里翻得到的、在这个浏览器里立的，那一条上就写着；点「改」时用他这一下问那台一声「/goal」，拿到的总是现在的那一句；
  · 改、停、恢复、不要了（能撤回）、轮数用完了重新数，每一样对那台说的是哪几条；停下、恢复不算答了它问的；
  · 脚本替他点不算；没办成的写明办到哪一步；点了就去看别的会话，照样办完；
  · 别的电脑上的窗口：说得出能立目标的才给，头一次等他在那台点「允许」，一次最多自己接 20 轮；
  · 那台自己写着目标原话的（0.8.49 起）：一读就有，不往前翻、不问那台、不叫醒它；别处改了、换了一个，跟着换；
  · 两档桌面视口：按钮都在窗口里、点得中、看得清。GOAL_SHOT_DIR 写了就存图。"""
import json, os, sys, time, traceback, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both, turn as set_theme

cfg = json.load(open(sys.argv[1]))
M, SHOTS = cfg['base'], os.environ.get('GOAL_SHOT_DIR', '')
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
def hold(pg, url, test=lambda r: True):
    """扣住这个地址上对得上的请求；返回的两个函数：扣住了几条、放它们走"""
    late, go = [], []
    pg.route(url, lambda r: r.fallback() if go or not test(r.request) else late.append(r))
    return lambda: len(late), lambda: (go.append(1), [r.fallback() for r in late])
def by_script(pg, sel):
    """页面里的脚本点一下，不是人按的：先等过浏览器 5 秒的瞬时激活，再用不带手势的 Runtime.evaluate 点"""
    time.sleep(5.5)
    pg.context.new_cdp_session(pg).send('Runtime.evaluate', {'expression': f'document.querySelector({json.dumps(sel)}).click()'})
    pg.wait_for_timeout(500)

# 甲节点上：闲着的 42、正在干活的 1、有个停着的目标的 43；另一台电脑上的两个窗口，Codex 的说得出能立目标，Pi Web 的说不出
STORE, ROUND, BEARING, CODEX, PI = '备件领用登记', '巡检记录整理', '轴承寿命试算', '巡检脚本复核', '到货数量复核'
nth = lambda n: f"{cfg['talk'][:-2]}{n:02d}"
WINDOW = ':019b67d2-1071-70a6-b254-0123456789ab'
STOPS = '连着两轮没有新东西就停下，写明缺什么；写业务系统、对外发送、花钱、删了找不回、给新权限，停下等我。'
WANTED = '20 台设备的领用记录都对上，差的写明差在哪'
TASK = f'做完了，结果在台上。\n\n【当前任务】\n做成什么样：{WANTED}\n做到哪了：对完 12 台\n下一步：对剩下 8 台\n要你定的：没有'
THIS = '接着把手上这件事做完，做到全部完成为止。每轮先看上一轮的真实结果，不对的先改。'
MINE, NEXT = '把 20 台设备的领用记录都对一遍，出一张对照表', '把 20 台设备的领用记录都对一遍，出一张对照表，再写明谁去补签字'
FAR, ELSE = '把七月的巡检记录逐条整理进台账，缺照片的列出来', '八月的也一起整理，先补没照片的'
LONG = '把这个月的点检表都核完，出一张对照表：每台设备一行，写明缺哪几天、谁去补，补完再核一遍，直到一行都不缺。\n' * 7
THREE, HUGE = [('把这一批点检表逐台核完，缺哪天写哪天。' * 500)[:n] for n in (3_000, 8_400)]
whole = lambda words: f'{words}\n{STOPS}'
at_goal = lambda state, rounds, most, **more: {'goal': {'state': state, 'rounds': rounds, 'maxRounds': most, **more}}
prompts = lambda sid: [g for g in ctl()['got'] if g['path'].endswith('/prompt') and g['body']['id'] == sid]
# 一台的清单、对它说一句、读一页的地址；光问一声目标写着什么的（打开写目标的那一块就问，不算说了什么）、别的
LIST, SAY, READ, bare = '**/api/node-sessions?node=*', '**/api/node-sessions/messages', '**/api/node-sessions/messages?*', lambda q: q.method == 'POST' and (q.post_data_json or {}).get('text') == '/goal'
spoken = lambda q: q.method == 'POST' and not bare(q)
def since(sid, n): return [t for g in prompts(sid)[n:] if (t := g['body']['text']) != '/goal']

# 写目标那一块的每个按钮、输入框：在不在窗口里，点它正中间点不点得到它
SEEN = """() => [...document.querySelectorAll('[data-testid=goal-editor] button:not(.ant-input-clear-icon), [data-testid=goal-editor] textarea')].flatMap((b) => {
  const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return r.top >= 0 && r.bottom <= innerHeight && hit && b.contains(hit) ? [] : [[b.innerText || b.dataset.testid, Math.round(r.y), Math.round(r.bottom)]]; })"""
# 正写着，它停下来问的那道题：题目和头一样选项，不用滚就看得到
ASKED = SEEN + """.concat((() => { const at = (e) => e?.getBoundingClientRect(), all = document.querySelector('[data-testid=session-todo]'), choose = all.querySelector('.wm-choose'), box = at(all), bar = at(all.querySelector('.wm-choose + .wm-decision-actions'));
  return [choose?.closest('.wm-decision').querySelector('.wm-decision-title'), choose?.querySelector('.wm-pick')].map(at).flatMap((r) => (r && r.top >= box.top && r.bottom <= bar.top ? [] : [['题目、选项', r && Math.round(r.top), r && Math.round(r.bottom), Math.round(box.top), bar && Math.round(bar.top)]])); })())"""

def walk(p):
    b = p.chromium.launch(); outside = []; every = []
    def page(w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': cfg['owner'], 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.clock.install(); pg.errors = []; every.append(pg); pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg
    T = lambda pg, name: pg.get_by_test_id(name)
    row = lambda pg, name: T(pg, 'session-row').filter(has=pg.locator('b', has_text=name)).first
    box, seat, head = lambda pg: pg.locator('[data-composer-input]').first, lambda pg: pg.locator('[data-composer-seat]').first, lambda pg: pg.locator('.wm-ss-head').inner_text()
    editor, words, button = lambda pg: T(pg, 'goal-editor'), lambda pg: T(pg, 'goal-words').input_value(), lambda pg: T(pg, 'session-endless')
    picks = lambda pg: [(x.inner_text(), x.get_attribute('aria-pressed') == 'true') for x in editor(pg).locator('.wm-pick').all()]
    strip = lambda pg: pg.locator('.wm-chat-aim')
    line = lambda pg: strip(pg).locator('b').inner_text() if strip(pg).count() == 1 else ''
    keys = lambda pg: [x for x in strip(pg).get_by_role('button').all_inner_texts() if x not in ('看全', '收短')] if strip(pg).count() == 1 else []
    aim = lambda pg: T(pg, 'seat-conversation-aim').inner_text() if T(pg, 'seat-conversation-aim').count() == 1 else ''
    toasts = lambda pg: ' '.join(pg.locator('.ant-message-notice').all_inner_texts())
    faults = lambda pg: T(pg, 'by-hand-fault').all_inner_texts()
    def at(pg, name):
        row(pg, name).click(); return until(pg, lambda: pg.locator('.wm-ss-head h2').all_inner_texts() == [name] and box(pg).count() == 1)
    def write(pg):
        """点「一直做下去」，等写的那一块出来"""
        until(pg, lambda: button(pg).count() == 1); button(pg).click(); return until(pg, lambda: editor(pg).count() == 1)
    def shot(pg, name):
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'))
    def turn(pg, test, times=12):
        """把页面的钟往前拨，拨到了为止"""
        for _ in range(times):
            if test(): return True
            pg.clock.fast_forward(3_000); pg.wait_for_timeout(150)
        return until(pg, test, 1500)
    def narrow(pg, test=None):
        """把会话那一块一点点收窄，收到 test 成立为止：字有多宽随机器上的字体，不能写死一个宽度。不给 test 就放回原来那么宽"""
        put = lambda w: (pg.evaluate("(w) => { document.querySelector('.wm-ss-chat').style.width = w && `${w}px`; }", w), pg.wait_for_timeout(80))
        w = pg.locator('.wm-ss-chat').bounding_box()['width']; put('')
        while test and not test() and w > 240: w -= 30; put(w)
    def looks(pg, bad, name, sel, seen=None):
        """两档视口里都在窗口里、点得中、不横着溢出，深浅两套都看得清；不对的记进 bad"""
        for w, h in ((1366, 768), (1093, 614)):
            pg.set_viewport_size({'width': w, 'height': h}); pg.wait_for_timeout(350); shot(pg, f'{name}-{w}')
            found = {'看不到': pg.evaluate(seen) if seen else [], '点不中': pg.evaluate(SMALL, sel), '横向溢出': pg.evaluate('document.documentElement.scrollWidth > innerWidth')}
            bad.extend([name, w, k, v] for k, v in found.items() if v)
        dim = pale_in_both(pg, sel); bad.extend([[name, '看不清', dim]] if dim else [])
        if SHOTS: set_theme(pg, 'dark'); pg.wait_for_timeout(200); shot(pg, f'{name}-dark'); set_theme(pg, 'light')
        pg.set_viewport_size({'width': 1366, 'height': 768})
    def dozes(pg, test, who=42):
        """说到 test 认得的那一句，那台正好叫不醒 who；返回的函数让它醒着"""
        pg.route(SAY, lambda r: (ctl(asleep=[[who, 'memory']]) if r.request.method == 'POST' and test((r.request.post_data_json or {}).get('text', '')) else None, r.fallback()))
        return lambda: (ctl(asleep=[]), pg.unroute(SAY))
    def answers_late(pg):
        """光问目标的那一声照常送到、照常答，答复晚点才到；返回的两个函数：答了几条、放它们到"""
        late = []
        pg.route(SAY, lambda r: late.append((r, r.fetch())) if bare(r.request) else r.fallback())
        return lambda: len(late), lambda: [r.fulfill(response=x) for r, x in late]
    def frozen(pg):
        """把页面的钟停住：到点才做的都不做，这以后清单再读，就是点的那一下带来的。返回的函数让钟接着走"""
        pg.clock.pause_at(pg.evaluate('Date.now()') / 1000 + 0.1); pg.wait_for_timeout(300); return pg.clock.resume
    begin = lambda pg, name: (pg.goto(M + '/sessions'), T(pg, 'session-row').first.wait_for(), at(pg, name))

    # —— DSH：给谁、点开写什么 ——
    ctl(goal=True, chats=True, native=True, heard=True, tells={43: at_goal('stopped', 2, 9, why='paused')}, say=[42, 'they', '把 20 台设备的领用记录对一下。', 'user']); ctl(say=[42, 'it', TASK])
    pg = page(); begin(pg, ROUND); busy = until(pg, lambda: button(pg).count() == 1); at(pg, BEARING); has = until(pg, lambda: line(pg) == '目标按停了 2/9 轮'), button(pg).count(), keys(pg)
    at(pg, STORE); idle = until(pg, lambda: button(pg).count() == 1) and button(pg).inner_text()
    check('「一直做下去」给没有目标的，闲着、在干活的都给；有个停着的目标的没有它，摆着的是「恢复目标」「改」', busy and has == (True, 0, ['恢复目标', '改']) and idle == '一直做下去', [busy, has, idle])
    n = len(prompts(nth(42))); write(pg)
    check('点开就地写：输入框和现成话让开，光标已经在里面；先替他填好它自己写的那一句「做成什么样」，后面固定接的那一句写在框下面，什么都还没送出去',
          words(pg) == WANTED and T(pg, 'goal-stops').inner_text() == f'后面固定接一句：{STOPS}' and not seat(pg).is_visible() and T(pg, 'session-phrases').count() == 0 and pg.evaluate("document.activeElement.dataset.testid") == 'goal-words' and since(nth(42), n) == [],
          [words(pg), T(pg, 'goal-stops').inner_text(), seat(pg).is_visible(), pg.evaluate("document.activeElement.outerHTML.slice(0, 200)"), since(nth(42), n)])
    was = picks(pg); T(pg, 'goal-choice-this').click(); now = picks(pg)
    check('能换成别的一句：点哪一句就整句换成哪一句，选中的那一个标着', was == [('它自己写的目标', True), ('把手上这件做完', False), ('一直管好它那一段', False)] and words(pg) == THIS and [x[1] for x in now] == [False, True, False], [was, now, words(pg)])
    T(pg, 'goal-words').fill(MINE); at(pg, ROUND); away = editor(pg).count(); at(pg, STORE); back = until(pg, lambda: editor(pg).count() == 1 and words(pg) == MINE)
    T(pg, 'goal-close').click(); shut = until(pg, lambda: editor(pg).count() == 0 and seat(pg).is_visible()); pg.reload(); until(pg, lambda: button(pg).count() == 1); write(pg); again = words(pg)
    check('写了一半的：去看别的会话再回来、取消、刷新网页，都还在', away == 0 and back and shut and again == MINE, [away, back, shut, again])
    T(pg, 'goal-words').fill(''); dead = T(pg, 'goal-set').is_disabled(), T(pg, 'goal-words').get_attribute('maxlength'); T(pg, 'goal-close').click(); write(pg); filled = words(pg)
    check('清空了就点不了「设上」；这时候取消，下次打开照旧替他填好；最多写 2,000 字，再长的回头改时读不全。到这里一条都没送过，没有目标的也不去问', dead == (True, '2000') and filled == WANTED and len(prompts(nth(42))) == n, [dead, filled, len(prompts(nth(42))) - n])

    # —— 目标的原话从哪来 ——
    ctl(work=[43, 60]); ctl(work=[43, 60]); ctl(say=[43, 'it', '这一批核完了。']); ctl(say=[43, 'they', '一套一套说说。', 'user']); ctl(say=[43, 'it', '\n\n'.join(f'第 {i} 套核完了，转速和载荷都对得上。' for i in range(1, 61))]); back = []; pg.on('request', lambda q: back.append(q.url) if 'before=' in q.url and 'chars=1000' in q.url else None); n = len(prompts(nth(43))); begin(pg, BEARING)
    check('写着目标的那一条在几百步以前：自己往前翻，翻到就写在那一条上，不用去问那台', until(pg, lambda: aim(pg) == '算完 12 套') and 1 <= len(back) <= 3 and len(prompts(nth(43))) == n, [aim(pg), back, len(prompts(nth(43))) - n])
    ctl(tells={1: at_goal('active', 3, 9, objective=whole(FAR)), 43: at_goal('stopped', 9, 9, why='complete')}); begin(pg, BEARING); late, let_go = hold(pg, SAY, bare); write(pg); until(pg, lambda: late() == 1); empty = words(pg), picks(pg)[:1], '正在读上次的目标…' in editor(pg).inner_text(); let_go()
    last = until(pg, lambda: words(pg) == '算完 12 套'), picks(pg)[:1], T(pg, 'goal-set').inner_text(), strip(pg).count(); T(pg, 'goal-close').click()
    check('上一次的目标做完了的：写着正在读，读到了就把原来那一句填好，拿来改', empty == ('', [('上次的目标', False)], True) and last == (True, [('上次的目标', True)], '设上，开始做', 0), [empty, last])
    at(pg, ROUND); turn(pg, lambda: keys(pg) == ['停目标', '改']); none = aim(pg), line(pg); n = len(prompts(nth(1))); late, let_go = hold(pg, SAY, bare); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: late() == 1)
    empty = words(pg), T(pg, 'goal-set').is_disabled(), picks(pg)[:1], T(pg, 'goal-editor').get_by_role('button', name='现在的目标').is_disabled(), '正在读它现在的目标…' in editor(pg).inner_text(); bad = []; looks(pg, bad, 'goal-reading', '[data-testid=goal-editor]', SEEN)
    let_go(); full = until(pg, lambda: words(pg) == FAR), picks(pg)[:1], '正在读' in editor(pg).inner_text(), T(pg, 'goal-set').is_disabled(); pg.keyboard.type('，周五前交'); typed = words(pg); asked = prompts(nth(1))[n:]
    check('记录里找不到目标原话的：那一条只写走到哪；点「改」，用他这一下替他问那台一声，等着的时候写明正在读、框空着；答了就填好，光标在末尾，接着打就行',
          none == ('', '目标在转 3/9 轮') and empty == ('', True, [('现在的目标', False)], True, True) and bad == [] and full == (True, [('现在的目标', True)], False, True) and typed == FAR + '，周五前交' and [(g['body']['text'], g['body']['speaker']['kind'], g['by'] in (1, 2)) for g in asked] == [('/goal', 'owner', True)], [none, empty, bad, full, typed, asked])
    T(pg, 'goal-words').fill(''); T(pg, 'goal-close').click(); known = until(pg, lambda: aim(pg) == FAR), T(pg, 'seat-conversation-receipt').count(), '/goal' in pg.locator('.wm-ss-chat').inner_text(); pg.reload(); again = until(pg, lambda: aim(pg) == FAR)
    check('问来的那一句，那一条上也写着，刷新网页还在；问的这一声不留回执，对话里也没有', known == (True, 0, False) and again, [known, again, aim(pg)])
    ctl(tells={1: at_goal('active', 4, 9, objective=whole(ELSE))}); turn(pg, lambda: line(pg) == '目标在转 4/9 轮'); was = aim(pg); T(pg, 'seat-conversation-goal-edit').click(); now = until(pg, lambda: editor(pg).count() == 1 and words(pg) == ELSE); T(pg, 'goal-close').click()
    check('目标在别处改过一句：点「改」带出来的是现在的，那一条跟着换', was == FAR and now and until(pg, lambda: aim(pg) == ELSE), [was, now, aim(pg)])
    ctl(tells={1: at_goal('stopped', 5, 9, why='complete')}); turn(pg, lambda: button(pg).count() == 1 and strip(pg).count() == 0); write(pg); done = until(pg, lambda: words(pg) == ELSE); T(pg, 'goal-close').click()
    ctl(tells={1: at_goal('active', 1, 9, id='g-另立的', objective=whole(FAR))}); turn(pg, lambda: line(pg) == '目标在转 1/9 轮'); none = aim(pg); late, let_go = hold(pg, SAY, bare); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: late() == 1); pg.keyboard.type(MINE); let_go()
    kept = until(pg, lambda: picks(pg)[:1] == [('现在的目标', False)] and '正在读' not in editor(pg).inner_text()) and words(pg), T(pg, 'goal-set').is_enabled(); T(pg, 'goal-close').click(); shown = until(pg, lambda: aim(pg) == FAR); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); back = words(pg)
    check('做完了、在别处又另立了一个目标：先前问来的那一句不拿来充数。还没答就先写起来的，他写的不盖掉，收起来再打开也还在', done and none == '' and kept == (MINE, True) and shown and back == MINE, [done, none, kept, shown, back])
    T(pg, 'goal-words').fill(''); T(pg, 'goal-close').click(); ctl(tells={1: at_goal('active', 2, 9, id='g-再立的')}); turn(pg, lambda: line(pg) == '目标在转 2/9 轮'); pg.route(SAY, lambda r: r.abort() if bare(r.request) else r.fallback()); n = len(prompts(nth(1)))
    T(pg, 'seat-conversation-goal-edit').click(); lost = until(pg, lambda: editor(pg).count() == 1 and '它现在的目标没读到：没收到那台的答复。写一句新的，会整句换掉它。' in editor(pg).inner_text()), words(pg), T(pg, 'goal-set').is_disabled(), picks(pg)[0][0]
    T(pg, 'goal-clear').click(); gone = until(pg, lambda: '目标撤掉了，它不会再自己开下一轮' in toasts(pg) and editor(pg).count() == 0), T(pg, 'undo-last').count(), since(nth(1), n); pg.unroute(SAY)
    check('没问到的：框空着，写明为什么、写一句新的会整句换掉它；不要了的，没有原话能填回来，不摆「撤回」', lost == (True, '', True, '把手上这件做完') and gone == (True, 0, ['/goal clear']), [lost, gone, editor(pg).count() and editor(pg).inner_text()])

    # —— 设上 ——
    at(pg, STORE); write(pg); n = len(prompts(nth(42))); T(pg, 'goal-words').fill(MINE); late, let_go = hold(pg, LIST); T(pg, 'goal-set').click()
    set_ = until(pg, lambda: line(pg) == '目标立上了，它开始做。'); behind = button(pg).count(), keys(pg), aim(pg), editor(pg).count(), T(pg, 'seat-conversation-receipt').count(), late() > 0; got = prompts(nth(42))[n:]
    check('点一下就设上：只送了一条，就是他看到的那几句，算他本人说的；清单还没跟上，那一条已经写着办成了、写着原话，「一直做下去」不再摆着',
          set_ and [g['body']['text'] for g in got] == [f'/goal {whole(MINE)}'] and got[0]['body']['speaker']['kind'] == 'owner' and got[0]['by'] in (1, 2) and behind == (0, [], MINE, 0, 0, True), [line(pg), got, behind])
    let_go(); same = until(pg, lambda: line(pg) == '目标在转 1/256 轮' and '目标在转 1/256 轮' in head(pg) and '目标在转 1/256 轮' in row(pg, STORE).inner_text())
    check('清单跟上以后，那一条、标题、清单上写的是同一句；能停、能改，回执不再多摆一行', same and keys(pg) == ['停目标', '改'] and aim(pg) == MINE and T(pg, 'seat-conversation-receipt').count() == 0 and button(pg).count() == 0 and box(pg).inner_text().strip() == '', [line(pg), head(pg), row(pg, STORE).inner_text(), keys(pg), aim(pg)])
    more = T(pg, 'seat-conversation-aim-full'); short = pg.locator('.wm-chat-aim-words > .wm-chat-offer'); fits = more.count(); narrow(pg, lambda: more.count() == 1); more.click(); full = aim(pg), short.is_visible()
    narrow(pg); pg.wait_for_timeout(300); wide = more.inner_text(); more.click()
    check('原话一行放得下的没有「看全」；窗口窄了放不下才有，点开就只摆全文。开着的时候窗口又变宽，照样收得回去', fits == 0 and full == (whole(MINE), False) and wide == '收短' and until(pg, lambda: more.count() == 0) and aim(pg) == MINE and short.is_visible(), [fits, full, wide, more.count(), aim(pg)])

    # —— 改 ——
    n = len(prompts(nth(42))); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); first = words(pg), T(pg, 'goal-set').inner_text(), T(pg, 'goal-set').is_disabled(), editor(pg).locator('b').first.inner_text(), T(pg, 'goal-choice-now').inner_text()
    pg.keyboard.type(NEXT[len(MINE):]); T(pg, 'goal-set').click(); new = until(pg, lambda: editor(pg).count() == 0 and aim(pg) == NEXT); sent = since(nth(42), n)
    kept = turn(pg, lambda: False, 3) or (aim(pg) == NEXT and line(pg) == '目标在转 1/256 轮')
    check('在转的能改：带出来的是他写的那几句（后面固定接的不算），没动过就点不了「改好」，光标在末尾，接着打就行；改好只送一条，那一条马上是新的，记录里还写着旧的也不变回去',
          first == (MINE, '改好', True, '改目标', '现在的目标') and new and sent == [f'/goal edit {whole(NEXT)}'] and kept, [first, new, sent, aim(pg), line(pg)])

    # —— 停下、恢复：不算答了它问的 ——
    ASK = '对完了 14 台。剩下 6 台的领用单缺签字，要不要先跳过它们？'
    ctl(say=[42, 'it', ASK], row=['甲', 42, {'status': 'idle'}]); waits = lambda: '要不要先跳过它们' in pg.get_by_test_id('sessions-waiting').inner_text() if pg.get_by_test_id('sessions-waiting').count() else False
    asks = turn(pg, waits, 40); n = len(prompts(nth(42))); late, let_go = hold(pg, LIST); T(pg, 'seat-conversation-goal-act').dblclick(); behind = until(pg, lambda: line(pg) == '目标按停了。'), keys(pg); let_go(); off = until(pg, lambda: line(pg) == '目标按停了 1/256 轮' and keys(pg) == ['恢复目标', '改']); still = turn(pg, lambda: False, 4) or waits()
    check('「停目标」：手快点了两下也只送一条停，清单跟上以前写着那台的答复、按钮收着，跟上了换成「恢复目标」；它问的那一句没有因此算答过，照旧摆在「等你」里', asks and behind == (True, []) and off and since(nth(42), n) == ['/goal pause'] and still, [asks, behind, off, line(pg), since(nth(42), n), still])
    n = len(prompts(nth(42))); T(pg, 'seat-conversation-goal-act').click(); on = until(pg, lambda: line(pg) == '目标在转 2/256 轮')
    check('「恢复目标」：送的是恢复，接着数第 2 轮', on and since(nth(42), n) == ['/goal resume'], [line(pg), since(nth(42), n)])

    # —— 停着的时候改；不要了，撤回 ——
    T(pg, 'seat-conversation-goal-act').click(); until(pg, lambda: keys(pg) == ['恢复目标', '改']); n = len(prompts(nth(42))); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); label = T(pg, 'goal-set').inner_text(), T(pg, 'goal-set').is_enabled(), words(pg)
    T(pg, 'goal-words').fill(MINE); T(pg, 'goal-set').click(); on = until(pg, lambda: line(pg) == '目标在转 3/256 轮' and aim(pg) == MINE)
    check('停着的时候改：按钮写着「改好，接着做」，先改再恢复，两条都送到', label == ('改好，接着做', True, NEXT) and on and since(nth(42), n) == [f'/goal edit {whole(MINE)}', '/goal resume'], [label, line(pg), since(nth(42), n)])
    n = len(prompts(nth(42))); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); T(pg, 'goal-clear').click(); gone = until(pg, lambda: '目标撤掉了，它不会再自己开下一轮' in toasts(pg) and editor(pg).count() == 0 and strip(pg).count() == 0 or line(pg) == '目标撤掉了。'), since(nth(42), n)
    at(pg, ROUND); T(pg, 'undo-last').click(); undone = until(pg, lambda: pg.locator('.wm-ss-head h2').all_inner_texts() == [STORE] and editor(pg).count() == 1 and words(pg) == MINE), editor(pg).locator('b').first.inner_text(), T(pg, 'goal-set').inner_text(), T(pg, 'goal-clear').count(), len(since(nth(42), n))
    check('「不要这个目标了」：送的是撤掉；看着别的会话点「撤回」，带他回来，原来那几句又填好，等他再点一下才设上', gone == (True, ['/goal clear']) and undone == (True, '一直做下去', '设上，开始做', 0, 1), [gone, undone, toasts(pg)])
    T(pg, 'goal-set').click(); check('它手上这一轮还没完，也能再设上：从头数起，这一轮完了就开始', until(pg, lambda: line(pg) == '目标在转 0/256 轮') and since(nth(42), n) == ['/goal clear', f'/goal {whole(MINE)}'], [line(pg), since(nth(42), n)])

    # —— 轮数用完了 ——
    ctl(tells={42: at_goal('stopped', 9, 9, why='paused')}, row=['甲', 42, {'status': 'idle'}]); used = turn(pg, lambda: line(pg) == '目标按停了 9/9 轮'), keys(pg), T(pg, 'session-more-rounds').all_inner_texts()
    n = len(prompts(nth(42))); T(pg, 'session-more-rounds').click(); put = box(pg).inner_text().strip(), since(nth(42), n)
    check('按停的时候轮数正好用完：那台不让直接恢复，就不摆「恢复目标」；「再加 20 轮，接着做」只填进输入框，他看过再发', used == (True, ['改'], ['再加 20 轮，接着做']) and put == ('目标再加 20 轮，接着做。', []), [used, put])
    box(pg).fill(''); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); note = editor(pg).inner_text(); T(pg, 'goal-words').fill(NEXT); awake = dozes(pg, lambda text: text.startswith('/goal ') and text != '/goal clear'); late, let_go = hold(pg, LIST); T(pg, 'goal-set').click()
    half = until(pg, lambda: any(x.startswith('旧的撤了，新的没立上：') for x in faults(pg))), T(pg, 'goal-set').inner_text(), T(pg, 'goal-clear').count(), words(pg) == NEXT, late() > 0; awake(); T(pg, 'goal-set').click(); until(pg, lambda: editor(pg).count() == 0); let_go(); on = until(pg, lambda: line(pg) == '目标在转 1/256 轮' and aim(pg) == NEXT)
    check('这时候改：写明从第 1 轮重新数，撤掉旧的、照新的立上；只撤了、没立上的，写明了，清单还没跟上也照没有目标的写，再点一下只立新的', '轮数用完了：改好以后，从第 1 轮重新数。' in note and half == (True, '设上，开始做', 0, True, True) and on and since(nth(42), n) == ['/goal clear', *[f'/goal {whole(NEXT)}'] * 2], [note, half, faults(pg), line(pg), since(nth(42), n)])

    # —— 没办成的；脚本点的；点了就走 ——
    T(pg, 'seat-conversation-goal-act').click(); until(pg, lambda: keys(pg) == ['恢复目标', '改']); n = len(prompts(nth(42))); came, let_go = answers_late(pg); pg.route(SAY, lambda r: r.abort() if (r.request.post_data_json or {}).get('text') == '/goal resume' else r.fallback())
    T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: came() == 1); T(pg, 'goal-close').click(); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: came() == 2); T(pg, 'goal-words').fill(MINE); T(pg, 'goal-set').click(); half = until(pg, lambda: len(faults(pg)) == 1 and faults(pg)[0].startswith('改好了，没接着转：')); let_go(); pg.wait_for_timeout(400); stays = editor(pg).count(), words(pg), since(nth(42), n), picks(pg)[:1]; pg.unroute(SAY)
    check('改成了、没接着转起来：写明办到哪一步、为什么，写的字还在；打开时问的那一声、先前打开又收起的那一次问的，答复这时候才到，说的是改以前的，都不算', half and stays == (1, MINE, [f'/goal edit {whole(MINE)}'], [('现在的目标', True)]), [faults(pg), stays])
    T(pg, 'goal-close').click(); until(pg, lambda: keys(pg) == ['恢复目标', '改'] and aim(pg) == MINE); awake = dozes(pg, lambda text: text == '/goal resume'); T(pg, 'seat-conversation-goal-act').click(); gone = until(pg, lambda: seat(pg).is_visible() and strip(pg).count() == 0), button(pg).count(); awake(); n = len(prompts(nth(42))); box(pg).fill('接着做'); pg.locator('[data-composer-card] [aria-label*=发送]:visible').first.click(); back = until(pg, lambda: line(pg) == '目标按停了 1/256 轮' and keys(pg) == ['恢复目标', '改'])
    check('那台叫不醒它的时候，目标的按钮先收起；后来有一句送到了，又摆出来，他说的那句不碰目标', gone == (True, 0) and back and since(nth(42), n) == ['接着做'], [gone, line(pg), keys(pg), since(nth(42), n)])
    T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); n = len(prompts(nth(42))); by_script(pg, '[data-testid=goal-set]'); refused = until(pg, lambda: any('亲手点' in x for x in faults(pg)))
    check('页面里的脚本替他点「改好」：不算，什么都没送，写明要他亲手点', refused and since(nth(42), n) == [] and words(pg) == MINE, [faults(pg), since(nth(42), n)])
    late, let_go = hold(pg, SAY, spoken); T(pg, 'goal-set').click(); until(pg, lambda: late() == 1); at(pg, ROUND); let_go()
    left = until(pg, lambda: '目标在转' in row(pg, STORE).inner_text()), since(nth(42), n), pg.locator('.wm-ss-head h2').all_inner_texts()
    check('点了就去看别的会话：照样办完，不把他拉回来', left == (True, [f'/goal edit {whole(MINE)}', '/goal resume'], [ROUND]), [left, row(pg, STORE).inner_text(), toasts(pg)])
    at(pg, STORE); check('回来看，写的那一块已经收起，目标在转', until(pg, lambda: editor(pg).count() == 0 and line(pg).startswith('目标在转') and aim(pg) == MINE), [editor(pg).count(), line(pg), aim(pg)])
    def leaves(text):
        """写好 text 点「改好」，还没办完就去看别的会话；返回的函数放它办完"""
        T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); T(pg, 'goal-words').fill(text); n = len(prompts(nth(42))); late, let_go = hold(pg, SAY, spoken); T(pg, 'goal-set').click(); until(pg, lambda: late() == 1); at(pg, ROUND)
        return lambda: (let_go(), until(pg, lambda: since(nth(42), n) == [f'/goal edit {whole(text)}']), turn(pg, lambda: False, 2))
    MORE = '先把缺签字的那几台补齐'; finish = leaves(NEXT); at(pg, STORE); until(pg, lambda: editor(pg).count() == 1); T(pg, 'goal-words').fill(MORE); finish(); kept = editor(pg).count(), words(pg); pg.reload(); until(pg, lambda: strip(pg).count() == 1); changed = aim(pg)
    check('还没办完他就回来，又写了别的：那一块不收，他新写的不盖掉；目标也照先前那一句改好了', kept == (1, MORE) and changed == NEXT, [kept, changed])
    finish = leaves(MINE); write(pg); T(pg, 'goal-words').fill(MORE); finish(); kept = editor(pg).count(), words(pg), pg.locator('.wm-ss-head h2').all_inner_texts(); T(pg, 'goal-words').fill(''); T(pg, 'goal-close').click(); at(pg, STORE)
    check('走开以后给别的会话写目标：先前那一件办完，不收别的会话的这一块', kept == (1, MORE, [ROUND]) and until(pg, lambda: aim(pg) == MINE), [kept, aim(pg)])

    T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); T(pg, 'goal-words').fill(MORE); run = frozen(pg); late, let_go = hold(pg, LIST); ctl(tells={42: {}}); n = len(prompts(nth(42))); T(pg, 'goal-set').click(); lost = until(pg, lambda: faults(pg) == ['它现在没有目标。']), T(pg, 'goal-set').inner_text(); let_go(); knows = until(pg, lambda: T(pg, 'goal-set').inner_text() == '设上，开始做'); run(); T(pg, 'goal-set').click()
    check('点「改好」的时候，它的目标刚好已经没了：写明，清单马上再读，再点一下就是立新的', lost == (True, '改好') and knows and until(pg, lambda: aim(pg) == MORE and editor(pg).count() == 0) and since(nth(42), n) == [f'/goal edit {whole(MORE)}', f'/goal {whole(MORE)}'], [lost, knows, faults(pg), aim(pg), since(nth(42), n)])

    # —— 正写着，它停下来让他选一个 ——
    SKIP = '剩下 6 台的领用单都缺签字：先跳过它们、把别的对完，还是等今天补上签字再往下对，好让这张对照表一次就是全的？'; T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); T(pg, 'goal-words').fill(NEXT); did = len(ctl()['made'])
    ctl(row=['甲', 42, {'status': 'idle', 'waiting': [{'key': 'skip', 'what': SKIP, 'since': time.time() * 1000, 'questions': [{'id': 'q', 'question': SKIP, 'options': [{'label': '先跳过'}, {'label': '不跳', 'description': '让他们今天补上'}]}]}]}])
    asked = turn(pg, lambda: T(pg, 'session-todo').get_by_text(SKIP).count() == 1), words(pg), pg.evaluate("document.activeElement.dataset.testid"); bad = []; looks(pg, bad, 'goal-asked', '[data-testid=goal-editor], [data-testid=session-todo]', ASKED)
    T(pg, 'session-todo').get_by_role('button', name='不跳').first.click(); answered = turn(pg, lambda: len(ctl()['made']) > did); ctl(row=['甲', 42, {'status': 'running', 'waiting': None}])
    check('正写着，它停下来让他选一个：题目摆在窗口最上面，两档视口里两样都点得到；不打断他打字，先答了那道，写的还在', asked == (True, NEXT, 'goal-words') and bad == [] and answered and editor(pg).count() == 1 and words(pg) == NEXT, [asked, bad, answered, editor(pg).count()])
    T(pg, 'goal-close').click()
    at(pg, BEARING); offered = until(pg, lambda: button(pg).count() == 1); write(pg); T(pg, 'goal-words').fill(ELSE); awake = dozes(pg, lambda text: text.startswith('/goal '), 43); T(pg, 'goal-set').click()
    why = until(pg, lambda: len(faults(pg)) == 1 and '叫不醒' in faults(pg)[0]); stays = words(pg); T(pg, 'goal-words').fill(''); T(pg, 'goal-close').click(); shut = until(pg, lambda: editor(pg).count() == 0 and T(pg, 'session-phrases').count() == 1); none = button(pg).count(); awake()
    check('立的时候那台叫不醒它：写明，写的字还在；「一直做下去」也先收起，免得再点一次还是不成', offered and why and stays == ELSE and shut and none == 0, [offered, why, stays, shut, none])

    # —— 别的电脑上的窗口 ——
    codex = 'codex' + WINDOW; can = ['read', 'say', 'steer', 'queue', 'stop']
    ctl(row=['甲', codex, {'state': 'idle', 'can': [*can, 'goal'], 'delivery': 'native'}]); ctl(row=['甲', 'pi-web' + WINDOW, {'state': 'idle', 'can': can, 'delivery': 'native'}], lag=2500)
    pg = page(); begin(pg, PI); until(pg, lambda: T(pg, 'session-phrases').count() == 1); none = button(pg).count(), strip(pg).count(); at(pg, CODEX); write(pg); note = editor(pg).inner_text()
    check('别的电脑上的窗口：说不出能立目标的没有这个按钮；能的，写明一次最多自己接 20 轮；只有一句可填的，已经替他填好了，不再摆出来让他选', none == (0, 0) and '一次最多自己接 20 轮，用完了再点一下加。' in note and words(pg) == THIS and picks(pg) == [], [none, note, picks(pg)])
    asks = lambda: until(pg, lambda: T(pg, 'by-hand-confirm').count() == 1) and T(pg, 'by-hand-confirm').inner_text()
    T(pg, 'goal-words').fill(MINE); T(pg, 'goal-set').click(); asks(); at(pg, PI); told = until(pg, lambda: f'「{CODEX}」的目标没办成。' in toasts(pg)); n = len(prompts(codex)); turn(pg, lambda: False, 3); quiet = len(prompts(codex)) - n; at(pg, CODEX); back = until(pg, lambda: editor(pg).count() == 1 and words(pg) == MINE)
    check('还在等他点「允许」就去看别的会话：不再等，也不再去问那台；写明没办成，写的还在', told and quiet == 0 and back, [told, toasts(pg), quiet, back])
    T(pg, 'goal-set').click(); code = asks(); none = strip(pg).count(), T(pg, 'goal-words').is_disabled(); ctl(allow=True)
    on = until(pg, lambda: line(pg) == '目标在做，第 1/20 轮', 9000), aim(pg), keys(pg); same = until(pg, lambda: line(pg) == '目标在转 1/20 轮' and '目标在转 1/20 轮' in head(pg), 9000)
    check('头一次从这个浏览器对它说：短码摆在写的那一块里，等他在那台点「允许」；点了就设上，那台的清单晚几秒报来，那一条不等它', 'HKMQ' in str(code) and none == (0, True) and on == (True, MINE, []) and same and keys(pg) == ['停目标', '改'] and strip(pg).count() == 1 and T(pg, 'seat-conversation-receipt').count() == 0, [code, none, on, line(pg), keys(pg)])
    text = [x for x in dict.fromkeys(since(codex, 0))]; talk = pg.locator('.wm-ss-chat').inner_text()
    check('送去的也是同一句；它的对话里看得到这句是他本人说的，没有「/goal」这几个字', text == [f'/goal {whole(MINE)}'] and MINE in talk and '/goal' not in talk, [text, talk[-400:]])
    ctl(lag=0); n = len(prompts(codex)); by_script(pg, '[data-testid=seat-conversation-goal-act]'); unsent = until(pg, lambda: '亲手点' in ' '.join(T(pg, 'seat-conversation-send-error').all_inner_texts()))
    check('页面里的脚本替他点「停目标」：不算，什么都没送', unsent and since(codex, n) == [] and line(pg) == '目标在转 1/20 轮', [T(pg, 'seat-conversation-send-error').all_inner_texts(), since(codex, n)])
    lists = []; pg.on('request', lambda q: lists.append(q.url) if '/api/node-sessions?node=' in q.url else None); ctl(lag=2500); run = frozen(pg); lists.clear(); T(pg, 'seat-conversation-goal-act').click(); told = until(pg, lambda: line(pg).startswith('目标停着') and keys(pg) == [])
    for _ in range(5): pg.clock.run_for(2_000); pg.wait_for_timeout(100)
    often = max(map(lists.count, lists), default=0); run(); caught = until(pg, lambda: keys(pg) == ['恢复目标', '改'], 9000); ctl(lag=0)
    check('那台的清单晚几秒才报来：先写着它的答复、按钮收着，清单每两秒再读一遍，报来了按钮就摆出来', told and often >= 5 and caught, [told, line(pg), often, caught])
    off = '目标按停了 1/20 轮' in head(pg); T(pg, 'seat-conversation-goal-act').click(); on = until(pg, lambda: line(pg) == '目标在转 1/20 轮' and keys(pg) == ['停目标', '改']); sent = since(codex, n)
    T(pg, 'seat-conversation-goal-act').click(); until(pg, lambda: keys(pg) == ['恢复目标', '改']); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); T(pg, 'goal-words').fill(NEXT); label = T(pg, 'goal-set').inner_text(); T(pg, 'goal-set').click(); new = until(pg, lambda: line(pg) == '目标在转 2/21 轮' and aim(pg) == NEXT)
    check('停、恢复，和 DSH 的一样；停着的时候改，那台改完自己就接着做，只送一条；它答不出原话，点「改」也不去问', off and on and not any(g['body']['text'] == '/goal' for g in prompts(codex)) and sent == ['/goal pause', '/goal resume'] and label == '改好，接着做' and new and since(codex, n)[2:] == ['/goal pause', f'/goal edit {whole(NEXT)}'], [off, on, label, line(pg), aim(pg), since(codex, n)])
    ctl(row=['甲', codex, {'state': 'idle', **at_goal('stopped', 20, 20, why='round-limit')}]); used = turn(pg, lambda: keys(pg) == ['再加 20 轮，接着做', '改']), line(pg), T(pg, 'session-more-rounds').count(); n = len(prompts(codex)); T(pg, 'seat-conversation-goal-act').click()
    check('窗口的轮数用完了：点一下就再加 20 轮', used == (True, '目标的轮数用完了 20/20 轮', 0) and until(pg, lambda: line(pg) == '目标在转 20/40 轮') and since(codex, n) == ['/goal resume'], [used, line(pg), since(codex, n)])
    ctl(windows=['command']); box(pg).fill('/goal 合成：那台不办'); pg.locator('[data-composer-card] [aria-label*=发送]:visible').first.click()
    check('他自己打的「/goal …」那台办不了：照实写，原话还在输入框里，不当成普通的话送进去', until(pg, lambda: '没有送过去' in ' '.join(T(pg, 'seat-conversation-send-error').all_inner_texts())) and box(pg).inner_text().strip() == '/goal 合成：那台不办' and '合成：那台不办' not in ' '.join(pg.locator('[data-chat-flow-kind=user]').all_inner_texts()), [T(pg, 'seat-conversation-send-error').all_inner_texts(), box(pg).inner_text()])

    # —— 样子 ——
    ctl(tells={42: {}, 43: at_goal('stopped', 5, 9, why='blocked', objective=whole(ELSE))}, row=['甲', 42, {'status': 'idle'}], say=[42, 'it', TASK])
    pg = page(); begin(pg, STORE); write(pg); bad = []
    looks(pg, bad, 'goal-write', '[data-testid=goal-editor]', SEEN); T(pg, 'goal-words').fill(LONG); looks(pg, bad, 'goal-write-long', '[data-testid=goal-editor]', SEEN)
    check('写的那一块：带着「当前任务」、字写得很长，两档视口里每个按钮都在窗口里、点得中，深浅两套都看得清', bad == [], bad); bad.clear()
    T(pg, 'goal-set').click(); until(pg, lambda: line(pg) == '目标在转 1/256 轮'); looks(pg, bad, 'goal-runs', '.wm-chat-aim'); places = lambda: [round(x.bounding_box()['y']) for x in strip(pg).get_by_role('button').all()]
    was, tall = places(), strip(pg).bounding_box()['height']; key = T(pg, 'seat-conversation-aim-full'); name = key.inner_text(); key.click(); pg.wait_for_timeout(200); full = aim(pg); now = places(); shot(pg, 'goal-runs-full'); key.click()
    check('那一条放不下的收成一行，两档视口都点得中、看得清；点「看全」连后面固定接的那一句都摆出来，几个按钮原地不动', bad == [] and tall <= 40 and name == '看全' and full.strip() == whole(LONG.strip()) and was == now, [bad, tall, name, full[-120:], was, now])
    at(pg, BEARING); blocked = until(pg, lambda: line(pg).startswith('它说目标做不下去 5/9 轮')), keys(pg); bad.clear(); looks(pg, bad, 'goal-blocked', '.wm-chat-aim')
    check('它自己说做不下去的：写着先答它缺什么，能恢复、能改', blocked == (True, ['恢复目标', '改']) and '，先答它缺什么' in line(pg) and bad == [], [blocked, line(pg), bad])
    closed = lambda: (until(pg, lambda: editor(pg).count() == 0 and seat(pg).is_visible() and T(pg, 'seat-conversation-proxy').count() == 1 and toasts(pg) != ''), toasts(pg), strip(pg).count()); again = lambda: (ctl(voice=True), turn(pg, lambda: keys(pg) == ['恢复目标', '改'], 40), editor(pg).count())[1:]
    REFUSED = True, f'「{BEARING}」的目标没办成。这台现在不认你本人的话，目标没动。', 0; ctl(voice=False); T(pg, 'seat-conversation-goal-edit').click(); shut = closed(); back = again(); T(pg, 'seat-conversation-goal-edit').click(); full = until(pg, lambda: editor(pg).count() == 1 and words(pg) == ELSE)
    check('点「改」的时候，那台已经不认他本人的话了：写明目标没动，那一块收起，输入框上面写着从这里说的当成代办；又认了，再点开，做不下去的目标原话也问得到', shut == REFUSED and back == (True, 0) and full, [shut, back, words(pg) if editor(pg).count() else None])
    T(pg, 'goal-words').fill(NEXT); until(pg, lambda: toasts(pg) == ''); ctl(voice=False); T(pg, 'goal-set').click(); shut = closed(); back = again(); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1)
    check('正写着，那台不认他本人的话了：一样写明、收起；又认了，不自己弹出来，再点开写的还在', shut == REFUSED and back == (True, 0) and words(pg) == NEXT, [shut, back, words(pg)])

    # —— 那台自己写着目标的原话 ——
    ctl(words=True, tells={1: at_goal('active', 3, 9, objective=whole(FAR)), 42: at_goal('stopped', 2, 9, why='paused', objective=whole(MINE)), 43: at_goal('stopped', 9, 9, why='complete', objective=whole(ELSE))}, row=['甲', 42, {'status': 'idle'}])
    for i in range(45): ctl(say=[codex, 'it' if i % 2 else 'they', f'第 {i} 处看过了。'])
    pg = page(); seek = []; pg.on('request', lambda q: seek.append(q.url) if 'chars=1000' in q.url and 'before=' in q.url else None); n = {k: len(prompts(nth(k))) for k in (1, 42, 43)}; asked = lambda: [g['body']['text'] for k in n for g in prompts(nth(k))[n[k]:]]
    begin(pg, ROUND); runs = until(pg, lambda: line(pg) == '目标在转 3/9 轮' and aim(pg) == FAR); at(pg, CODEX); there = until(pg, lambda: line(pg).startswith('目标在转') and aim(pg) == NEXT)
    check('头一次在这个浏览器里打开，那一条上就写着原话：记录里翻不到的 DSH 会话、立目标以后又说了很多的窗口都是；不往前翻，也不去问那台', runs and there and seek == [] and asked() == [], [runs, there, line(pg), aim(pg), seek, asked()])
    at(pg, BEARING); write(pg); last = words(pg), picks(pg)[:1], '正在读' in editor(pg).inner_text(); T(pg, 'goal-close').click()
    ctl(asleep=[[42, 'memory']]); at(pg, STORE); until(pg, lambda: aim(pg) == MINE); late, let_go = hold(pg, READ); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: late() == 1); now = words(pg), picks(pg)[:1], T(pg, 'goal-set').is_disabled(), '正在读' in editor(pg).inner_text(); let_go(); pg.wait_for_timeout(300)
    check('点「改」、拿上次做完了的来改：第一眼就填好了；睡着的、那台叫不醒的也一样，不为看一眼目标去叫它', last == (ELSE, [('上次的目标', True)], False) and now == (MINE, [('现在的目标', True)], False, False) and words(pg) == MINE and asked() == [], [last, now, asked()])
    T(pg, 'goal-close').click(); run = frozen(pg); ctl(asleep=[], tells={1: at_goal('active', 3, 9, objective=whole(FAR)), 42: at_goal('stopped', 2, 9, why='paused', objective=whole(NEXT))}); was = aim(pg); T(pg, 'seat-conversation-goal-edit').click(); fresh = until(pg, lambda: editor(pg).count() == 1 and words(pg) == NEXT); run(); T(pg, 'goal-close').click()
    check('停着的会话隔很久才读一次，别处改过了：点「改」马上再读一遍，填的是现在的', was == MINE and fresh and until(pg, lambda: aim(pg) == NEXT) and asked() == [], [was, fresh, aim(pg), asked()])
    at(pg, ROUND); until(pg, lambda: aim(pg) == FAR); late, let_go = hold(pg, READ); ctl(tells={1: at_goal('active', 1, 9, id='g-另立的', objective=whole(ELSE)), 42: at_goal('stopped', 2, 9, why='paused')}); turn(pg, lambda: line(pg) == '目标在转 1/9 轮'); none = aim(pg); let_go()
    check('在别处换了一个目标，清单先说的：旧的那句不和新的轮数写在一起；读到了，写新的', none == '' and until(pg, lambda: aim(pg) == ELSE) and line(pg) == '目标在转 1/9 轮' and asked() == [], [none, aim(pg), line(pg), asked()])
    T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); T(pg, 'goal-words').fill(MINE); T(pg, 'goal-set').click(); new = until(pg, lambda: editor(pg).count() == 0 and aim(pg) == MINE); turn(pg, lambda: False, 3)
    check('改好以后照旧马上写新的；那台说得出来的，这个浏览器里不另外留一份', new and aim(pg) == MINE and asked() == [f'/goal edit {whole(MINE)}'] and MINE not in (pg.evaluate("localStorage['wm.goals'] ?? ''")), [new, aim(pg), asked(), pg.evaluate("localStorage['wm.goals']")])
    ctl(tells={1: at_goal('active', 1, 9, id='g-另立的', objective=THREE)}); turn(pg, lambda: aim(pg) == THREE); T(pg, 'seat-conversation-goal-edit').click(); until(pg, lambda: editor(pg).count() == 1); pg.keyboard.press('End'); pg.keyboard.type('，周五前交'); long = words(pg) == THREE + '，周五前交', len(asked()); T(pg, 'goal-words').fill(''); T(pg, 'goal-close').click()
    ctl(tells={1: at_goal('active', 1, 9, id='g-另立的', objective=HUGE)}); turn(pg, lambda: aim(pg).endswith('…')); head_ = aim(pg); T(pg, 'seat-conversation-goal-edit').click(); full = until(pg, lambda: editor(pg).count() == 1 and words(pg) == HUGE); T(pg, 'goal-close').click()
    check('在它自己那边立的很长的目标也能接着改；长得那台只给了开头的，先写开头，点「改」再问全', long == (True, 1) and head_ == HUGE[:8_000] + '…' and full and asked()[1:] == ['/goal'] and until(pg, lambda: aim(pg) == HUGE), [long, len(head_), full, len(words(pg)) if editor(pg).count() else 0, [x[:40] for x in asked()], len(aim(pg))])
    check('全程没有页面报错，没有往外面发请求', not any(x.errors for x in every) and not outside, [[x.errors for x in every], outside])
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    fail += 1; print('  ✗ 没走完：', traceback.format_exc()[-1500:])
print(f'\nsession-goal-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
