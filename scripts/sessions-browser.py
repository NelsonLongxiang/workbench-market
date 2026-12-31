# -*- coding: utf-8 -*-
"""「会话」页（/sessions，只给市场属主）浏览器回归；由 scripts/sessions-browser.mjs 起合成实例和三个假节点（甲是新版，读得到每一步；乙是旧版，只有两边说的话）后调用，参数为配置 JSON 路径。
只用鼠标走完主要的事（属主 2026-12-24 的 OA 产品设计规范）：
  · 从首页点进来，第一个等你的已经打开；点一句常用的话、点发出，节点真的收到——三下；
  · 全景上只有一张单子「要你动手」：会话在等的、智能体请他办的、等他点「允许」的、等他拍板的，有期限的在前、其余新来的在前；每件写清做什么、建议哪样、为什么、几点前，能当场办的当场办，办完走开；总结句、单子、角标是一个数；
  · 智能体请他办的事：点了回答先走开、留几秒撤回，再当他本人的话发进那个会话；没发成的回来写明为什么；说不了话的会话，点了哪个记着，智能体来看；
  · 会话问他的，写明了怎么回、或者旁边就有它的建议的，在全景上就能答：先看它说的整段，点了先走开、留几秒撤回，发出去的写明答的是哪一件；几件的各点各的；它记着的一件回过了先不再提；
  · 在后台看各个会话最多四条在路上，切到别的标签页就不等了：他点开的不会被挤在后面；
  · 在干活的：排在后面还是现在插话，是看得见的两个按钮；停下这一轮也是，点了先问；
  · 清单按 等你、说完了你还没看、停了、断了、在干活、空着、三天没动的、没开着 分，按机器筛、按名字找；没接通、没应答的节点各说一句，别的照列；
  · 机器名写短（地址末段，一台上有几个节点的带端口），鼠标放上去看全名；
  · 说完了、最后几句在问他的也进「等你」，写着问的哪句；它写了「建议改成」的，清单上就能点「就按这个」「改」，点了只放进输入框；没有要他看的（定时说一声没有变化的、回别的智能体的）收成一行，出过事的不会被后面一遍遍的例行回报盖住；
  · 它停下来让他选的排在「等你」最前，写着还剩几分钟，进来先开它；题目和选项摆在输入框上面，点一个写进输入框，他看过再发；没人答、它自己往下做了的，留到他看过；
  · 头一次打开：各台的清单、每个停下来的停在哪都看清了再一起摆，不在手底下换位置；哪台慢，最多等两秒半；
  · 说完了你还没看：一个接一个点着看，看完的走开；宿主插的提示不算它说话；刷新还记着，又说了再回来；「都看过了」能撤回；
  · 问了一句、它没答完就停了的：进「等你」，写着问的是哪句；窗口里停的地方写一行；「不用管了」能撤回；自己按停的不进；
  · 要到 DSH 里办的：窗口右上角「在 DSH 打开」，那台认得的直接打开这个会话；选了一台机器旁边有「打开这台」，都开在新标签页；
  · 标题上的状态跟着窗口走：窗口读一遍，清单里这个节点就跟着读一遍；在干活、可是很久没动静的写出多久；
  · 常用的钉在最上面，刷新还在；记的东西只在这个浏览器里，没有会话的内容；
  · 他亲手打、亲手点「发出」的，到节点算他本人说的，和智能体替他发的、页面脚本点的分得开；那台不认的，发之前就在输入框上面写明；它停着的目标，一下恢复；
  · 没有目标的会话能叫它「一直做下去」（怎么写、怎么改、怎么停，在 session-goal-browser.py）；那台不认他本人的话，就请他到那边说，话能复制；
  · 目标走到哪、上一轮怎么断的，清单和窗口都写明；停着的目标给「恢复目标」，它说做不下去的也给、写明先答它，轮数用完的给「再加 20 轮」；他打的「继续」原样送到，目标照旧停着；没入网、目标没做完的收成一行，点了去那台的 DSH；
  · 停在它自己窗口弹窗上的，全景和清单都算「等你」，写明到哪台、找哪个窗口；只报状态的写明在这里只看得到状态；五分钟没报的归「断了」；
  · 状态签只说它自己此刻在做什么：在干活、也有事等他定的，签是绿的「在干活」，几件另写一个橙色小标，点了看是哪几件；真停下来等他答的，签上才写「停着等你」；
  · 别的机器报上来的（线路可能很慢）：清单照它带来的最后一句分，不为这个去取；点开只取一页，取来以前、那台没应答时，先看得到它最后说的；往后只要新的几件；
  · 别的电脑上开着的窗口：那台开了「替你打字」的，在这里说一句就打进它的窗口，算他本人说的；头一次从这个浏览器说，写着短码，他去那台点了「允许」自己送进去；打不进去的写明为什么，字还在；没收到答复的用同一个编号再送，不送两遍；
  · 叫不醒的会话（多半是那台内存装不下）：输入框上面写明白，写的字还在；要去那台的 DSH 打开它，先问一句，由他定；它又跑起来就不再问；
  · 智能体替他拟好的话：放在那个会话的输入框里、写明是谁拟的，他看过、改不改都行，点一次「发出」才算数；框里有他的字、他点进去正要打的只摆在旁边；智能体收回了就跟着拿走，他改过的留着；
  · 窗口里是 DSH 官方的消息列表：写明每句话谁说的、几点；长的先收起来；写的内容不当网页执行，外面的图不去取，钱不当公式；
  · 两句话之间它做了什么：正在办的一轮一步一行平铺；办完的一轮收成一行、写着用了多久、话都留着，点开是一组一行，再点开是每一步、那一步的命令和结果；在干活的在末尾写着用了多久；旧版节点和别家的会话照样能看；
  · 刚说的一句马上看得到，会话里有了就换成那一条；节点来了新话自己出现；往前翻时停在原处；读不到时内容留着，说明原因；刷新回到同一个会话；
  · 两档桌面视口里，点得到的地方都不小于 32×32，没有横向溢出，说话框和常用的话不用滚就看得见；
  · 普通员工：菜单里没有，直接打开地址也只有一句话，一次都不去问节点。"""
import json, re, sys, time, traceback, urllib.request
from playwright.sync_api import sync_playwright
from copy_button import copied_by
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M = cfg['base']
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:600])
def ctl(**k): return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))
def until(pg, test, ms=6000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())

def wipe(pg): pg.locator('[data-composer-input]').focus(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.press('Delete')   # fill('') 按删除时输入框还没跟上选区


def by_script(pg, what):
    """页面里的脚本点一下，不是人按的。先歇过浏览器认「刚按过」的 5 秒；点完也歇一下：读页面也算「刚按过」，会抢在页面自己判断之前"""
    time.sleep(5.5); pg.context.new_cdp_session(pg).send('Runtime.evaluate', {'expression': f'document.querySelector({json.dumps(what)}).click()'}); time.sleep(.5)

def veiled(pg, shut):
    """无头浏览器里标签页一直算看得见：照真的那样两个属性一起变、发一次事件（页面里 look() 是翻到这一页，look(false) 是藏到后面）。浏览器自己说看不见的（页面正在走）照它说的"""
    pg.add_init_script("let shut = %s; const real = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden').get, hidden = () => shut || real.call(document); Object.defineProperty(Document.prototype, 'hidden', { get: hidden }); Object.defineProperty(Document.prototype, 'visibilityState', { get: () => (hidden() ? 'hidden' : 'visible') }); window.look = (on = true) => { shut = !on; document.dispatchEvent(new Event('visibilitychange')) }" % json.dumps(shut))

def hold(pg, url, which=lambda r: True):
    """扣住这个地址的请求；返回的函数一调，扣着的和以后的都照常走"""
    late, go = [], []
    pg.route(url, lambda r: r.fallback() if go or not which(r) else late.append(r))
    def release(): go.append(1); [r.fallback() for r in late]
    return release

def walk(p):
    b = p.chromium.launch()
    outside = []
    def page(who, w=1366, h=768, clock=False):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page()
        if clock: pg.clock.install(**({} if clock is True else {'time': time.time() + clock}))
        pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg
    row = lambda pg, name: pg.get_by_test_id('session-row').filter(has=pg.locator('b', has_text=re.compile(f'^{name}$'))).first
    # 品牌名是可读文字；标志来自已打包的 SVG 或本站图片，不多读一次名称。
    def branded(container, source):
        return container.locator('[data-harness]').first.evaluate("""async (el, name) => {
            const mark = el.querySelector(':scope > img, :scope > svg');
            if (mark instanceof HTMLImageElement) await mark.decode().catch(() => {});   // 刚换上的还在解码
            const label = el.matches('.wm-harness') ? el : el.querySelector('.wm-harness');
            if (!mark || !label || !mark.checkVisibility() || !label.checkVisibility() || label.innerText !== name) return false;
            if (label.scrollWidth > label.clientWidth + 1 || mark.getBoundingClientRect().width < 20) return false;
            return mark instanceof HTMLImageElement
                ? mark.alt === '' && mark.naturalWidth > 0 && new URL(mark.src).origin === location.origin
                : mark.getAttribute('aria-hidden') === 'true' && !!mark.querySelector('path[d]');
        }""", source)
    said = lambda pg: pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]')
    at_end = lambda pg: pg.evaluate("() => { const s = document.querySelector('[data-conversation-scroll]'); return s.scrollHeight - s.clientHeight - s.scrollTop < 3 }")
    # 一轮一行（办完的写着用时）；一组一行（两句话之间做了什么）；每一步
    turns = lambda pg: [t.split('\n')[-1] for t in pg.locator('[data-chat-flow-kind=turn-process] button').all_inner_texts()]
    groups = lambda pg: pg.locator('button[data-process-activity]:visible')
    steps = lambda pg: pg.locator('[data-step-process]:not([hidden]) > [data-step-process-body]:not([hidden]) [data-chat-flow-kind]')
    listed = lambda pg: [' '.join(t for t in x.split('\n') if t.strip()) for x in steps(pg).all_inner_texts()]
    def unfold(pg, what):
        shut = pg.locator(what + '[aria-expanded=false]:visible')
        while shut.count(): shut.last.click(); pg.wait_for_timeout(60)
    reads = '**/api/node-sessions/messages?*'
    opened = lambda pg, name: pg.locator('.wm-ss-head h2').inner_text() == name
    # 标题那一行：名字露多宽、截没截断；状态几行高；按钮是不是都在右边一行；一共多高
    title_row = lambda pg: pg.evaluate("""() => {
        const q = (s) => document.querySelector(s), r = (e) => e.getBoundingClientRect();
        const who = q('.wm-ss-who'), h = who.querySelector('h2'), acts = q('.wm-ss-head .wm-ss-acts');
        const title = who.getClientRects().length ? who : h;
        return { name: h.clientWidth, cut: h.scrollWidth > h.clientWidth, full: h.title,
            state: Math.round(r(q('[data-testid=session-state]')).height),
            acts: new Set([...acts.children].map((e) => Math.round(r(e).top))).size === 1
                && r(acts).left >= r(title).right && r(acts).top < r(title).bottom,
            high: Math.round(r(q('.wm-ss-head')).height) };
    }""")
    # 一张卡片、窗口标题上写的状态：签上的字，后面跟着没说完的几句
    told_by = lambda e: [e.locator('.wm-ss-sign').inner_text(), *[x for t in e.locator('.wm-ss-quiet > b').all_inner_texts() for x in t.split(' · ')]]
    card_says, bar_says = lambda pg, name: told_by(row(pg, name)), lambda pg: told_by(pg.locator('.wm-ss-head'))
    near = lambda name: '.1:' + cfg['sites'][name].rsplit(':', 1)[1]   # 三个假节点都在 127.0.0.1 上，靠端口分
    left = lambda pg: pg.get_by_test_id('seat-conversation-left').all_inner_texts()
    def land(pg): until(pg, lambda: pg.get_by_test_id('home-summary').count() == 1 and pg.get_by_test_id('home-summary').get_attribute('aria-busy') == 'false', 9000); pg.wait_for_timeout(200)
    saying_of, there_is = lambda pg: pg.get_by_test_id('session-phrases'), lambda pg: pg.get_by_test_id('session-endless-there')

    # —— 从首页到说完一句：三下，不碰键盘 ——
    pg = page(cfg['owner']); taps = []
    def tap(loc, what): taps.append(what); loc.click()
    pg.goto(M + '/'); land(pg)
    names = pg.locator('nav[aria-label="工作"] .wm-nav-item').all_inner_texts()
    check('菜单：「会话」跟在「事项」后面', [n.strip() for n in names][1:3] == ['事项', '会话'], names)
    tap(pg.locator('nav[aria-label="工作"] .wm-nav-item', has_text='会话'), '会话')
    pg.evaluate("() => new Promise((done) => setTimeout(() => { const t = performance.now(); while (performance.now() - t < 400); done(); }))")   # 占住主线程 0.4 秒
    said(pg).first.wait_for()
    check('进来就打开了等他的、在这里回得了的那一个，不用先点', opened(pg, '点检排班'), pg.locator('.wm-ss-head h2').inner_text())
    check('它在等你定的事写在窗口最上面', '班次怎么排' in pg.get_by_test_id('session-waiting').inner_text())
    clocks = lambda pg: pg.evaluate("() => [...document.querySelectorAll('[data-chat-flow] [data-clock]')].map((e) => [e.innerText.trim(), getComputedStyle(e).opacity])")
    check('每句话几点说的、复制，不用悬停就看得见；节点没给时间的不写', [bool(re.fullmatch(r'((\d+年)?\d+月\d+日 )?\d\d:\d\d', t)) for t, o in clocks(pg)] == [False, False, True] and [t for t, o in clocks(pg)][:2] == ['', ''] and all(o == '1' for t, o in clocks(pg)), clocks(pg))
    check('图标画得出来', pg.evaluate("() => { const u = [...document.querySelectorAll('.wm-ss-chat svg use')]; return u.length > 1 && u.every((e) => document.querySelector(e.getAttribute('href'))?.childElementCount) }"))
    check('说完了、在等你定的：写着这一轮已完成', turns(pg) == ['已完成', '已完成'], turns(pg))
    top = lambda pg: '，'.join(' '.join(t.split()) for t in pg.locator('[data-testid=sessions-many] > button').all_inner_texts())
    check('页头几张小卡说清现在有什么', until(pg, lambda: top(pg) == '2 个在等你，3 个说完了你还没看，1 个停了，1 个断了，2 个在干活'), top(pg))
    say = pg.get_by_test_id('session-phrases')
    tap(say.get_by_role('button', name='按你推荐的做'), '按你推荐的做')
    box = pg.locator('[data-composer-input]')
    check('点一句常用的话就填进输入框', box.inner_text().strip() == '按你推荐的做', box.inner_text())
    out = pg.locator('[data-composer-card] [aria-label*=发送]:visible')
    check('「发出」写着字，不是只有图标', out.count() == 1 and '发出' in out.evaluate("(e) => getComputedStyle(e, '::after').content"), out.count())
    release = hold(pg, reads); tap(out, '发出')
    echo, receipt = pg.locator('[data-chat-flow] [data-submission-echo]'), pg.get_by_test_id('seat-conversation-receipt')
    check('刚说的一句马上看得到，不等会话里有；节点怎么答的写在输入框上面', until(pg, lambda: receipt.all_inner_texts() == ['已叫醒它，正在处理这句话。']) and [t.split('\n')[0] for t in echo.all_inner_texts()] == ['按你推荐的做'] and at_end(pg), [echo.all_inner_texts(), receipt.all_inner_texts()]); release()
    check('节点收到这一句，是对着这个会话说的', until(pg, lambda: [(g['body']['id'], g['body']['text']) for g in ctl()['got']] == [(cfg['ask'], '按你推荐的做')]), ctl()['got'])
    mine, me = ctl()['got'][-1], 'Synthetic root-admin'
    check('他亲手发的：走单独那份委托，带着他的名字和这台电脑的时区，到节点就是他本人说的', mine['by'] == 1 and mine['body']['speaker'] == {'kind': 'owner', 'id': 'user:root-admin', 'name': me} and mine['body']['time_zone'] == 'Asia/Shanghai', mine)
    check('从首页到说完，点了三下', len(taps) == 3, taps)
    who_last = lambda pg: said(pg).last.get_by_test_id('seat-conversation-who')
    check('这句话接着出现在窗口里，写着是他本人说的；这台认，输入框上面不写代办', until(pg, lambda: '按你推荐的做' in said(pg).last.inner_text()) and who_last(pg).inner_text() == me + '（本人）' and '不是代办' in who_last(pg).get_attribute('title') and pg.get_by_test_id('seat-conversation-proxy').count() == 0, said(pg).last.inner_text())
    check('会话里有了就只剩那一条，答的那句也收起', until(pg, lambda: echo.count() == receipt.count() == 0) and said(pg).filter(has_text='按你推荐的做').count() == 1, pg.locator('.wm-ss-chat').inner_text()[-200:])
    check('输入框空了', box.inner_text().strip() == ''); ctl(say=[40, 'it', '好，按连上三天排。'])

    # —— 清单 ——
    parts = lambda pg: pg.evaluate("() => [...document.querySelectorAll('.wm-ss-part > h2')].map((h) => [h.firstChild.textContent, Number(h.querySelector('.wm-sec-n').textContent)])")
    def in_part(pg, part):   # 收成一行的几段，点开了才有里面的几行：点开看一眼，再收回去
        fold = pg.locator(f'details[data-testid=sessions-{part}]:not([open]) > summary'); shut = part in ('old', 'routine', 'closed') and fold.count() == 1
        if shut: fold.click()
        names = pg.locator(f'[data-testid=sessions-{part}] .wm-ss-name b').all_text_contents()
        if shut: pg.locator(f'details[data-testid=sessions-{part}] > summary').click()
        return names
    check('清单分段：等你的、说完了你还没看的在前，空着的、三天没动的在后', parts(pg) == [['等你', 2], ['说完了你还没看', 3], ['停了', 1], ['断了', 1], ['在干活', 1], ['空着', 17], ['三天没动的', 6]], parts(pg))
    # 状态的颜色：清单上的卡片、页头的小卡、窗口的标题栏是同一套；签上都写着字，颜色不是唯一的说法
    paint = lambda pg, what: pg.evaluate("(q) => [...document.querySelectorAll(q)].map((e) => [e.dataset.tone, getComputedStyle(e).backgroundColor])", what)
    cards = paint(pg, '.wm-ss-scroll .wm-state-card'); by_tone = {t: sorted({c for x, c in cards if x == t}) for t in ('waiting', 'unread', 'broken', 'working', 'plain')}; chips = pg.locator('[data-testid=sessions-many] > button')
    check('颜色：等你的、说完没看的、停了断了的、在干活的、空着的各一种底色；页头几张小卡和清单上同一套，写着各有几个', all(len(v) == 1 for v in by_tone.values()) and len({v[0] for v in by_tone.values()}) == 5 and all(by_tone[t] == [c] for t, c in paint(pg, '[data-testid=sessions-many] > button')) and chips.all_inner_texts() == ['2 个在等你', '3 个说完了你还没看', '1 个停了', '1 个断了', '2 个在干活'], [by_tone, chips.all_inner_texts()])
    asks = lambda pg, name: [row(pg, name).get_by_test_id('session-n').all_inner_texts(), row(pg, name).locator('.wm-ss-ask').inner_text()]
    check('在干活、也有一件等他定的：签和卡片都是在干活的，几件另写在问的那句前面，还排在「等你」里；停在提问里的，签上写停着等你，只有这一件就不另数', [card_says(pg, '采购比价'), asks(pg, '采购比价')] == [['在干活'], [['1 件等你定'], '1 件等你定两家报价差 8%：选便宜的，还是选交期短 6 天的？']] and [card_says(pg, '点检排班'), asks(pg, '点检排班')] == [['停着等你'], [[], '班次怎么排：每人连上三天，还是隔天轮？']] and in_part(pg, 'waiting') == ['采购比价', '点检排班'], [card_says(pg, x) + asks(pg, x) for x in ('采购比价', '点检排班')])
    check('窗口的标题栏跟着打开的那个会话的颜色；选中的那张卡只加粗边，底色不变', paint(pg, '.wm-ss-head') == [['waiting', by_tone['waiting'][0]]] and pg.evaluate("() => { const e = document.querySelector('.wm-state-card:has([aria-current=true])'); return [e.dataset.tone, getComputedStyle(e).backgroundColor, getComputedStyle(e).boxShadow.includes('2px')] }") == ['waiting', by_tone['waiting'][0], True], paint(pg, '.wm-ss-head'))
    dot = lambda: row(pg, '巡检记录整理').locator('.wm-ss-sign > i').evaluate('(e) => getComputedStyle(e).animationName'); moving = dot(); pg.emulate_media(reduced_motion='reduce'); still = dot(); pg.emulate_media(reduced_motion='no-preference')
    check('在干活的签上有一个一亮一暗的点，别的没有；电脑设了少动效的就不动', [moving, still] == ['wm-ss-breathe', 'none'] and pg.locator('.wm-ss-scroll .wm-ss-sign > i').count() == 2, [moving, still, pg.locator('.wm-ss-scroll .wm-ss-sign > i').count()])
    at_top = lambda part: pg.evaluate("(q) => { const box = document.querySelector('.wm-ss-scroll'), e = document.querySelector(q); return !!e && (Math.abs(e.getBoundingClientRect().top - box.getBoundingClientRect().top) < 24 || (box.scrollHeight - box.clientHeight - box.scrollTop < 2 && e.getBoundingClientRect().top < box.getBoundingClientRect().bottom - 60)) }", part)
    seen_at = []
    for chip, to in (('个断了', 'lost'), ('个在等你', 'waiting'), ('个在干活', 'working')): chips.filter(has_text=chip).click(); seen_at.append(until(pg, lambda: at_top(f'[data-testid=sessions-{to}]'), 2000))
    pg.get_by_test_id('sessions-find').fill('比价'); pg.wait_for_timeout(200); few = pg.get_by_test_id('session-row').count(); chips.filter(has_text='个停了').click()
    check('点页头的小卡，清单滚到那一段；正在按名字找的先放开；打开着的会话不动', seen_at == [True] * 3 and few == 1 and until(pg, lambda: at_top('[data-testid=sessions-stopped]'), 2000) and pg.get_by_test_id('sessions-find').input_value() == '' and opened(pg, '点检排班'), [seen_at, few, pg.get_by_test_id('sessions-find').input_value()])
    check('只被宿主插了一条提示的不算它说完，时间写它最后说话的那一刻', '能耗日报' in in_part(pg, 'idle') and '2 天前' in row(pg, '能耗日报').inner_text(), row(pg, '能耗日报').inner_text())
    check('写着它最后说的那句，只写字，不带标题号、加粗、链接的写法', '备件对完了 账上 214 件，实数 212 件，差的两件在 二号柜，已经补记。' in row(pg, '备件库存核对').inner_text(), row(pg, '备件库存核对').inner_text())
    check('清单没说清停在哪的，三天内动过的都去看一眼，每个看一次：全景上看过的，到了这里不再问', sorted(i for i, look in ctl()['reads'] if look) == [*range(100, 118)], ctl()['reads'])
    old = pg.get_by_test_id('sessions-old'); folded = old.get_by_test_id('session-row').count() == 0
    old.locator('summary').click()
    check('三天没动的收成一行，点一下摊开', folded and old.get_by_test_id('session-row').first.is_visible(), old.inner_text()[:200])
    check('写着「3 天前」的都在三天没动的那一段，不还留在空着里', '3 天前' in old.inner_text() and '3 天前' not in pg.get_by_test_id('sessions-idle').inner_text(), pg.get_by_test_id('sessions-idle').inner_text()[-300:])
    cut = pg.get_by_test_id('session-node-problem')
    check('没接通的节点说一句', cut.inner_text().startswith(near('丙') + '：市场还没和它接通') and cut.get_attribute('title') == cfg['sites']['丙'][7:], cut.inner_text())
    names = [[e.inner_text().split(' · ')[0], e.get_attribute('title')] for e in (row(pg, '点检排班').locator('.wm-ss-quiet'), pg.get_by_test_id('session-state'), row(pg, '采购比价').locator('.wm-ss-quiet'))]
    check('机器名写短：同一个地址上的几个节点写末段带端口，悬停看得到全名；没有节点的那台写机器名', names == [[near('甲'), '合成车间甲 · ' + cfg['sites']['甲'][7:]]] * 2 + [['合成办公室电脑'] * 2], names)
    go = lambda pg, name: [[a.get_attribute(k) for k in ('href', 'target', 'rel', 'title')] for a in pg.get_by_role('link', name=name, exact=True).all()]
    def machine(pg, name):
        pg.get_by_test_id('sessions-machine').click(); pg.wait_for_timeout(400)
        pg.locator('.ant-select-dropdown:visible .ant-select-item-option', has_text=name).click(); pg.wait_for_timeout(300)
    was = go(pg, '打开这台'); machine(pg, near('甲'))
    check('按机器筛：只剩这台上的', pg.locator('.wm-ss-name > b').all_inner_texts() == ['点检排班', '夜班交接记录', '巡检记录整理', '备件领用登记'], pg.get_by_test_id('session-row').all_inner_texts())
    check('选了一台机器，旁边就有「打开这台」，新标签页开它的 DSH；没选时没有', was == [] and [a[:3] for a in go(pg, '打开这台')] == [[cfg['sites']['甲'], '_blank', 'noopener noreferrer']], [was, go(pg, '打开这台')])
    machine(pg, '合成办公室电脑')
    check('那台机器上只有别家的会话：没有「打开这台」', go(pg, '打开这台') == [] and '采购比价' in pg.get_by_test_id('session-row').first.inner_text(), go(pg, '打开这台'))
    # 来源那一格：点开以后一种一行，前面是勾选框；点了不收起，再点一下放开
    src_ids = {'DSH': 'dsh', 'Claude Code': 'claude-code', 'Codex': 'codex', 'Antigravity': 'antigravity', 'Pi Web': 'pi-web'}
    on_list = lambda pg: sorted(pg.locator('.wm-ss-name > b').all_inner_texts()); src_rows = lambda pg: pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .wm-ss-source'); src_row = lambda pg, name: pg.get_by_test_id('sessions-source-' + src_ids[name])
    src_ticked = lambda pg: [e.inner_text().split('\n')[0] for e in src_rows(pg).all() if e.locator('.anticon-check-square').count()]; src_picked = lambda pg: [pg.locator('.wm-harness-picked').get_attribute('title'), pg.locator('.wm-harness-picked').inner_text(), [e.get_attribute('data-harness') for e in pg.locator('.wm-harness-picked > .wm-harness').all()]]
    def open_sources(pg, on=True):
        # 开没开看这一格自己的状态：下拉收起时还有一小段动画，那时它还看得见
        is_open = lambda: pg.locator('[data-testid=sessions-sources].ant-select-open').count() == 1
        if is_open() != on: pg.get_by_test_id('sessions-sources').click(position={'x': 12, 'y': 16})
        assert until(pg, lambda: is_open() == on and (src_rows(pg).count() > 0) == on), '来源那一格没有照着开合'
    def all_sources(pg): pg.locator('[data-testid=sessions-sources] .ant-select-clear').click(); open_sources(pg, False)
    places = pg.evaluate("() => { const box = document.querySelector('.wm-ss-scroll').getBoundingClientRect(); return ['sessions-machine', 'sessions-sources'].map((k) => document.querySelector(`[data-testid=${k}]`)).concat(document.querySelector('.wm-ss-find > .ant-input-affix-wrapper')).map((e) => { const r = e.getBoundingClientRect(); return [r.top, r.height >= 32, r.left >= box.left && r.right <= box.right] }) }")
    check('机器、来源、按名字找在左边栏排成一行，页头不再有来源；没选来源时写「全部来源」', len({p[0] for p in places}) == 1 and all(p[1] and p[2] for p in places) and pg.locator('.wm-ss > .wm-top .ant-select').count() == 0 and pg.get_by_test_id('sessions-sources').inner_text().strip() == '全部来源', [places, pg.get_by_test_id('sessions-sources').inner_text()])
    open_sources(pg); src_row(pg, 'Codex').click()
    shown = [on_list(pg), pg.locator('[data-testid=sessions-machine] .ant-select-selection-item').inner_text(), go(pg, '打开这台'), src_ticked(pg), src_picked(pg)]
    check('机器和来源一起筛，选 Codex 不清掉已选机器；格子里写着选的是哪种', shown == [['接口文档补全'], '合成办公室电脑', [], ['Codex'], ['Codex', 'Codex', ['codex']]] and branded(src_row(pg, 'Codex'), 'Codex'), shown)
    src_row(pg, 'Claude Code').click(); both = [on_list(pg), src_ticked(pg), src_picked(pg)]
    check('点了一种不收起，接着点第二种：两种都在，格子里摆两个标志，悬停看得到名称', both == [sorted(['采购比价', '合同模板校对', '接口文档补全']), ['Claude Code', 'Codex'], ['Claude Code、Codex', '', ['claude-code', 'codex']]], both)
    src_row(pg, 'Codex').click(); one = [on_list(pg), src_ticked(pg), src_picked(pg)[0]]
    check('再点 Codex 放开，只剩 Claude Code', one == [sorted(['采购比价', '合同模板校对']), ['Claude Code'], 'Claude Code'], one)
    all_sources(pg)
    check('点格子里的叉放开来源，写回「全部来源」，仍只列出这台的会话', pg.get_by_test_id('sessions-sources').inner_text().strip() == '全部来源' and row(pg, '采购比价').count() == 1 and row(pg, '夜班交接记录').count() == 0, pg.get_by_test_id('sessions-sources').inner_text())
    pg.locator('[data-testid=sessions-machine] .ant-select-clear').click(); open_sources(pg); counts = {t.split('\n')[0]: t.split('\n')[1:] for t in src_rows(pg).all_inner_texts()}; open_sources(pg, False)
    pg.get_by_test_id('sessions-find').fill('比价'); open_sources(pg); bare = src_rows(pg).all_inner_texts(); open_sources(pg, False)
    check('下拉里写着每种有几个；按名字找的时候不写', pg.get_by_test_id('session-row').count() == 1 and '采购比价' in row(pg, '采购比价').inner_text() and all(len(n) == 1 and int(n[0]) > 0 for n in counts.values()) and counts['Claude Code'] == ['2'] and all('\n' not in t for t in bare) and len(bare) == len(counts), [counts, bare])
    row(pg, '采购比价').click()
    check('别家的会话在这里还打不开：看得到它问什么、最后说了什么，和去它自己界面的按钮', '在这里还打不开' in pg.get_by_test_id('session-said').inner_text() and pg.get_by_role('link', name='去它自己的界面').get_attribute('rel') == 'noopener noreferrer'
          and pg.locator('[data-composer-card]').count() == 0 and go(pg, '在 DSH 打开') == [], pg.get_by_test_id('session-window').inner_text())
    pg.get_by_test_id('sessions-find').fill('')
    row(pg, '合同模板校对').click(); said(pg).first.wait_for(); pg.locator('button[data-turn-process]').click()
    check('别家的会话，节点说能看的就能看：每一步都在，不摆输入框，写明去哪说；两个节点都报了它，经打得开的那个', [t.split('\n')[0] for t in groups(pg).all_inner_texts()] == ['已读取文件并执行了命令'] and '只能看' in pg.get_by_test_id('session-mute').inner_text()
          and pg.locator('[data-composer-card]:visible').count() == pg.get_by_test_id('session-phrases').count() == pg.get_by_test_id('session-stop').count() == 0, pg.get_by_test_id('session-window').inner_text())
    unfold(pg, 'button[data-process-activity]'); unfold(pg, '[data-step-process-body]:not([hidden]) [role=button]')
    check('它自己的工具名、参数名（Bash、Read）也画成一样的：跑了什么、回了什么', all(w in steps(pg).last.inner_text() for w in ['找付款日期', 'grep -n 付款 *.md', '第 12 条 每月 10 日']) and '/合同/07.md' in steps(pg).first.inner_text(), steps(pg).all_inner_texts())

    # —— 在干活的：谁说的、做了什么、内容安全、插话、停下 ——
    heard = lambda: ([{}] + [g['body'] for g in ctl()['got'] if g['body']['id'] == cfg['talk']])[-1]
    row(pg, '巡检记录整理').click()
    pg.get_by_test_id('session-how').wait_for()
    until(pg, lambda: '14 条排好' in said(pg).last.inner_text())
    with pg.context.expect_page() as tab: pg.get_by_role('link', name='在 DSH 打开').click()
    check('「在 DSH 打开」：新标签页到它所在那台，直接打开这个会话，这一页不动；悬停写明没登录的要再点一次', until(pg, lambda: [u.split('#')[0] for u in outside] == [cfg['sites']['甲'] + '/']) and opened(pg, '巡检记录整理') and go(pg, '在 DSH 打开') == [[f"{cfg['sites']['甲']}/#a2a-session={cfg['talk']}", '_blank', 'noopener noreferrer', '直接打开这个会话。那台还没登录的话，先登录，再点一次']], [outside, go(pg, '在 DSH 打开')])
    tab.value.close(); outside.clear()
    who = pg.evaluate("() => [...document.querySelectorAll('[data-testid=seat-conversation-who]')].map((e) => e.textContent)")
    check('对它说的每句话写着谁说的：定时提醒、经市场代办的、别的智能体、替属主说的', who[-4:] == ['定时提醒', '合成属主（代办）', '仓库助理', '巡检统筹（替属主说）'], who[-5:])
    sides = pg.evaluate("() => { const f = document.querySelector('[data-chat-flow]').getBoundingClientRect(), r = (s) => [...document.querySelectorAll(s)].at(-1).getBoundingClientRect(); return [f.right - r('[data-chat-flow-kind=user] [data-message-bubble]').right, r('[data-chat-flow-kind=assistant-step] p').left - f.left] }")
    check('对它说的靠右，它说的靠左', sides == [0, 0], sides)
    lines = lambda: [t.split('\n')[0] for t in groups(pg).all_inner_texts()]; whale = pg.locator('[data-chat-running]')
    check('正在办的一轮，做了什么一步一行平铺着，正在做的那一步也写着', listed(pg) == ['代码 把送货时间写进检修单', '运行中 代码 把 14 条写进停机单'] and lines() == [], [listed(pg), lines()])
    check('末尾写着在干活、用了多久，从这一轮的头一句算起', re.fullmatch(r'在干活，用时 2\d分\d+秒', whale.inner_text().split('\n')[-1]) is not None and whale.evaluate("(r) => [...r.children].at(-1).querySelector('[data-shimmer]').getBoundingClientRect().left - document.querySelector('[data-chat-flow]').getBoundingClientRect().left") == 0, whale.inner_text())
    check('办完的一轮写着用了多久', turns(pg)[-2:] == ['已完成，用时 2分0秒', '已完成，用时 4分0秒'], turns(pg))
    check('宿主插的提示（报时、催办）不写成有人在说话', not any(w in t for t in said(pg).all_inner_texts() for w in ['41% used', 'Time sampled', '回执还没确认']), said(pg).all_inner_texts()[-8:])
    done = pg.locator('[data-chat-flow-kind=turn-process] button').last; done.click()
    check('点开办完的一轮：那一组写着做了哪几样', until(pg, lambda: '运行了代码，已读取文件，已搜索代码等' in lines()), lines())
    seats = pg.evaluate("() => [...document.querySelectorAll('[data-step-process]:not([hidden])')].map((e) => e.getBoundingClientRect().height)")
    check('收着的一组就一行高，底下不空一截', len(seats) > 2 and set(seats) == {32}, seats)
    group = groups(pg).filter(has_text='已读取文件'); group.click(); until(pg, lambda: steps(pg).count() == 9)
    check('点开这一组：每一步一行，按先后，没成的写着没成', listed(pg)[:-2] == ['读取 /巡检/三号泵.csv', '搜索文件内容 三号泵', '失败 运行命令 算三天的趋势 退出码 1', '系统提示', '失败 代码 TypeError: rows 里没有 4 号点', '代码 补上 4 号点再算一遍', '网页搜索 离心泵 联轴器 异响 轴承座 发热'], listed(pg))
    arrows = lambda: pg.evaluate("() => [...document.querySelectorAll('button[data-process-activity], [data-step-process-body]:not([hidden]) [role=button][aria-expanded]')].filter((e) => e.checkVisibility({ contentVisibilityAuto: true })).map((e) => [...e.firstElementChild.querySelectorAll('svg')].at(-1).checkVisibility({ opacityProperty: true, visibilityProperty: true }))")
    shut = arrows()
    unfold(pg, 'button[data-process-activity]')
    unfold(pg, '[data-step-process-body]:not([hidden]) [role=button]')
    told = steps(pg).all_inner_texts(); step = lambda word: next((t for t in told if word in t), '')
    check('再点开一步：跑了什么、回了什么；没成的写出退出码、写出错在哪', all(w in step('算三天的趋势') for w in ['python3 trend.py --pump 3', '缺 4 号点的读数', '退出码 1']) and 'return byDate(rows)' in step('TypeError') and '三天涨了 1.2' in step('补上 4 号点再算一遍'), told)
    check('它想的、系统提示点开看得到原文', '<system-reminder>context: 41% used</system-reminder>' in step('41% used') and '[A2A nudge] 有一条回执还没确认' in step('回执还没确认') and '先看三号泵的趋势，再看备件够不够。' in step('思考'), told)
    check('这里头没有能点出去的链接，也没有往外面取东西', pg.locator('[data-chat-call-id] a').count() == 0 and not outside, outside)
    check('能点开的每一行都有箭头，收着的、摊开的都一样，不用悬停就看得见', len(shut) > 8 and all(shut) and all(arrows()), [shut, arrows()])
    pg.context.grant_permissions(['clipboard-read']); at = steps(pg).locator('button', has_text='/巡检/三号泵.csv').first; wrote = pg.get_by_test_id('seat-conversation-receipt'); toast = pg.get_by_test_id('seat-conversation-file')
    check('点步骤里的文件：路径复制好了，手边视口内弹提示写明还没开通看文件', copied_by(pg, at) == '/巡检/三号泵.csv' and wrote.all_inner_texts() == ['这台电脑还没开通从网页看文件，路径已复制：/巡检/三号泵.csv'] and toast.count() == 1 and toast.inner_text().replace('×', '').strip() == '这台电脑还没开通从网页看文件，路径已复制：/巡检/三号泵.csv', [wrote.all_inner_texts(), toast.all_inner_texts()])
    done.click(); check('再点一下，这一轮收回去，话都还在', until(pg, lambda: '运行了代码，已读取文件，已搜索代码等' not in lines()) and said(pg).filter(has_text='先看它这几天的读数').count() == 1, lines())
    long = said(pg).filter(has_text='停机窗口定了'); more = long.get_by_test_id('seat-conversation-more'); tall = lambda: long.locator('[data-message-bubble]').bounding_box()['height']
    was = tall(); more.click()
    check('长的先收起来，点「展开」看全文，再点收回去', was < 130 and until(pg, lambda: tall() > 330) and more.inner_text() == '收起' and more.get_attribute('aria-expanded') == 'true', [was, tall()]); more.click()
    report = said(pg).filter(has_text='三号泵的振动值连续三天在涨')
    check('表格、加粗、列表照样画；图不去取', report.locator('table').count() == 1 and report.locator('strong', has_text='先停机检查').count() == 1 and report.locator('ol > li').count() == 2 and report.locator('img').count() == 0 and report.locator('a').count() == 1, report.inner_html()[:400])
    with pg.context.expect_page() as tab: report.get_by_role('link', name='巡检单').click()
    check('点网址开在新标签页，这一页不动', until(pg, lambda: outside == ['https://docs.synthetic.invalid/check/3']) and opened(pg, '巡检记录整理'), [outside, pg.url]); tab.value.close(); outside.clear()
    copied = copied_by(pg, report.get_by_role('button', name='原始数据')); where = pg.get_by_test_id('seat-conversation-file')
    check('指着它那台机器上的文件：点一下手边弹提示写出路径和第几行，也复制好了', until(pg, lambda: [t.replace('×', '').strip() for t in where.all_inner_texts()] == ['这台电脑还没开通从网页看文件，路径已复制：D:/巡检/三号泵.csv:12']) and copied == 'D:/巡检/三号泵.csv:12', where.all_inner_texts())
    ctl(say=[1, 'back', 'c7', '写好了']); ctl(say=[1, 'it', '合成新话：<b>不当标签</b> <img src=x onerror="window.__bad=1"> [点我](javascript:window.__bad=2) 单价 $12.5，运费 $3.2 [打开](vscode://file/a.ts) [单子](https://docs.synthetic.invalid/odd) [账号页](https://docs.synthetic.invalid@other.synthetic.invalid/login) pump@synthetic.invalid\n\n$$`$$ ![绕一](https://img.synthetic.invalid/1.png) `\n\n[^9]: ```\n    ![绕二](https://img.synthetic.invalid/2.png)'])
    check('它又说了一句，不用刷新自己出现', until(pg, lambda: '合成新话' in said(pg).last.inner_text(), 14000), said(pg).last.inner_text()[:80])
    check('写的内容不当网页执行', '<b>不当标签</b>' in said(pg).last.inner_text() and said(pg).last.locator('b').count() == 0 and pg.evaluate('window.__bad') is None, said(pg).last.inner_html()[:300])
    off = said(pg).last.locator('a', has_text='打开'); pg.wait_for_timeout(400)
    check('图绕着写也不去取，写出它的说明', said(pg).last.locator('img').count() == 2 and '绕一' in said(pg).last.inner_text() + ''.join(said(pg).last.locator('img').evaluate_all('(x) => x.map((i) => i.alt)')) and not outside, [outside, said(pg).last.inner_html()[-600:]])
    dead = said(pg).last.locator('a:not([href])')
    for i in range(dead.count()): dead.nth(i).click()
    check('只认完整的网址：叫起本机程序的、夹着账号密码的、邮箱都只留字，点了也没有事', dead.all_inner_texts() == ['打开', '账号页', 'pump@synthetic.invalid'] and said(pg).last.locator('a[href]').evaluate_all('(x) => x.map((a) => a.href)') == ['https://docs.synthetic.invalid/odd'] and len(pg.context.pages) == 1 and opened(pg, '巡检记录整理') and not outside and off.evaluate("(a) => getComputedStyle(a).color === getComputedStyle(a.parentElement).color && !a.querySelector('svg').getClientRects().length"), said(pg).last.inner_html()[:900])
    check('钱不当公式', '单价 $12.5，运费 $3.2' in said(pg).last.inner_text(), said(pg).last.inner_text())
    how = pg.get_by_test_id('session-how')
    check('在干活时，两种发法看得见，先选着不打断的', how.inner_text().split('\n') == ['排在后面', '现在插话'] and '排在后面' in how.locator('.ant-segmented-item-selected').inner_text(), how.inner_text())
    say.get_by_role('button', name='接着做').click(); say.get_by_role('button', name='说说做到哪了、卡在哪').click()
    check('再点一句：换成新的，不叠在一起', box.inner_text().strip() == '说说做到哪了、卡在哪', box.inner_text())
    how.get_by_text('现在插话').click(); out.click()
    check('选了现在插话，节点收到的就是插话', until(pg, lambda: heard().get('mode') == 'steer'), heard())
    how.get_by_text('排在后面').click(); box.fill('先把三号泵的写完'); say.get_by_role('button', name='接着做').click()
    check('自己写了字再点常用的话：接在后面，不丢写的', box.inner_text().split() == ['先把三号泵的写完', '接着做'], box.inner_text())
    release = hold(pg, reads); out.click(); queued = pg.locator('[data-queue-dock] li')
    check('排在后面的一句列在输入框上面，写着已加入队列', until(pg, lambda: [t.split() for t in queued.all_inner_texts()] == [['先把三号泵的写完', '接着做', '已加入队列']]) and queued.locator('button:visible').count() == 0, queued.all_inner_texts()); release()
    check('会话里有了，队列那一行就收了', until(pg, lambda: queued.count() == 0 and '先把三号泵的写完' in said(pg).last.inner_text()), queued.all_inner_texts())
    check('选了排在后面，节点收到的就是排队', until(pg, lambda: heard().get('mode') == 'queue' and heard()['text'].split() == ['先把三号泵的写完', '接着做']), heard())
    stops = lambda: sum(g['path'].endswith('/stop') for g in ctl()['got'])
    pg.get_by_test_id('session-stop').click(); pg.get_by_role('dialog').wait_for(); pg.wait_for_timeout(300)
    pg.get_by_role('dialog').get_by_role('button', name='取消').click(); pg.wait_for_timeout(500)
    check('停下先问，点取消就什么都不发', stops() == 0, stops())
    pg.get_by_test_id('session-stop').click(); pg.wait_for_timeout(300); pg.get_by_test_id('dsh-conversation-stop-submit').click()
    check('确认以后停下；清单里它不再在干活，停下和插话的按钮收起', until(pg, lambda: stops() == 1 and pg.get_by_test_id('session-stop').count() == 0 and pg.get_by_test_id('session-how').count() == 0), stops())
    check('停下以后末尾那一行收起；那句话它还没回就停了，马上写明；是自己停的，清单里不放进「等你」', until(pg, lambda: whale.count() == 0 and turns(pg)[-1] == '已停止' and left(pg) == ['这句还没有回答，那一轮停了']) and '巡检记录整理' in in_part(pg, 'idle') and pg.get_by_test_id('session-let-go').count() == 0, [turns(pg)[-3:], left(pg), parts(pg)])

    # —— 往前翻、刷新 ——
    y = lambda: pg.evaluate("(t) => [...document.querySelectorAll('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]')].find((e) => e.innerText === t).getBoundingClientRect().top", first)
    older = pg.locator('[data-chat-history] button')
    for how in ['滚到头自己接着读', '点「加载更早」']:
        first, n = said(pg).first.inner_text(), said(pg).count(); release = hold(pg, reads, lambda r: 'before=' in r.request.url)
        if older.inner_text() != '加载更早' or how[0] == '滚': pg.locator('[data-conversation-scroll]').hover(); pg.mouse.wheel(0, -9000)
        else: older.click()
        pg.wait_for_timeout(400); was = y(); release()
        check(f'往前翻（{how}）：多出更早的，正看着的那一句没有跳走', until(pg, lambda: said(pg).count() > n) and abs(y() - was) < 3, [was, y(), n, said(pg).count()])
    latest = pg.get_by_role('button', name='回到最新')
    ctl(say=[1, 'they', '[A2A direct] (task direct-2) 已验证来源 仓库组 from "仓库助理" (routed to 巡检队) sent:\n\n轴承到了。']); first = said(pg).nth(3).inner_text(); was = y()
    check('往前翻着的时候别人又对它说了一句：正看着的不跳走，给一个「回到最新」', until(pg, lambda: '轴承到了' in said(pg).last.inner_text(), 16000) and abs(y() - was) < 3 and latest.is_visible(), [was, y()])
    latest.click(); check('点「回到最新」就到最后一句', until(pg, lambda: at_end(pg) and latest.count() == 0))
    check('清单里写的还是它最后说的那句，不因为往前翻换成早先的', '合成新话' in row(pg, '巡检记录整理').inner_text(), row(pg, '巡检记录整理').inner_text())
    pg.reload(); said(pg).first.wait_for()
    check('刷新页面还是这个会话', opened(pg, '巡检记录整理') and cfg['talk'] in pg.url, pg.url)
    stalls = lambda: json.load(urllib.request.urlopen(M + '/api/health'))['page_stalls']; here = lambda: stalls()['pages'].get('sessions', {})
    check('网页自己量卡顿、自己报：不登录读健康检查就有，点进来时占住的那 0.4 秒在里面', until(pg, lambda: here().get('enter', {}).get('worst_ms', 0) >= 400) and here()['enter']['n'] == 1 and stalls()['older'] == 0, stalls())
    check('全程没有脚本错误，也没有往外面取过东西', not pg.errors and not outside, [pg.errors, outside])
    pg.context.close()
    pg = page(cfg['person'], clock=True); pg.goto(M + '/'); land(pg); pg.clock.fast_forward(11_000); pg.clock.fast_forward(40_000)
    home = lambda: stalls()['pages'].get('home', {}); early = until(pg, lambda: 'load' in home()) and 'use' not in home()
    pg.context.unroute('**/*'); pg.goto('about:blank')   # 离开那一下才发的，拦着就可能永远等不到放行：网页已经不在了
    check('普通同事打开的网页也报；停在一页上的那段时间，离开的那一下报出去', early and until(pg, lambda: home().get('use', {}).get('n') == 1), stalls()); pg.context.close()

    # 打了字、还没点发出。跨版跳到另一页后，返回同一个会话时原输入仍在，不能附带发送。
    pg = page(cfg['owner'])
    pg.add_init_script("Object.defineProperty(navigator,'connection',{value:{saveData:true}})")
    pg.goto(M + '/sessions?s=' + urllib.request.quote(cfg['talk']))
    editor = pg.locator('[data-composer-input]')
    editor.wait_for()
    original = pg.url
    phrase, sent_before = '合成：留给下次再写。', len(ctl()['got'])
    editor.fill(phrase)
    docs, misses = [], []
    pg.route(M + '/', lambda r: r.fulfill(content_type='text/html', body='<script type="module" src="/assets/index-NEXT.js"></script>'))
    def missing(r):
        if misses: return r.continue_()
        misses.append(r.request.url)
        r.fulfill(status=404, body='')
    pg.route('**/assets/Team-*.js', missing)
    pg.on('request', lambda r: docs.append(r.url) if r.is_navigation_request() else None)
    pg.locator('[data-testid=wm-side] a[href="/team"]').click()
    recovered = until(pg, lambda: docs == [M + '/team'])
    if recovered: pg.wait_for_function("() => performance.getEntriesByType('navigation')[0].type === 'reload' && document.querySelector('[data-testid=wm-side]')")
    pg.go_back()
    editor.wait_for()
    check('换版自动恢复后返回同一会话，没发出的字还在，也没代发', recovered and len(misses) == 1 and pg.url == original
          and until(pg, lambda: editor.inner_text().strip() == phrase) and len(ctl()['got']) == sent_before,
          [recovered, len(misses), editor.inner_text().strip(), len(ctl()['got']) - sent_before])
    pg.context.close()

    # —— 从一页点到另一页、标签页翻走又翻回来：看到一半的接着看，摆出来过的清单马上就在 ——
    pg = page(cfg['owner'], clock=True); veiled(pg, False)
    def settled(): n = len(ctl()['reads']); pg.wait_for_timeout(600); return len(ctl()['reads']) == n
    until(pg, settled)   # 上一段那一页关掉以前问出去的，落完了再数
    from_here = len(ctl()['reads']); looks_now = lambda: sorted(i for i, look in ctl()['reads'][from_here:] if look); slow_one, others_seen = f'{101:012d}', [100, *range(102, 118)]
    on_way = set(); pg.on('request', lambda r: on_way.add(r)); [pg.on(e, lambda r: on_way.discard(r)) for e in ('requestfinished', 'requestfailed')]   # 还没答完的；最后只剩扣着的那一个
    let_go = hold(pg, reads, lambda r: slow_one in r.request.url); pg.clock.pause_at(time.time() + 5); pg.goto(M + '/')
    def within(test, ms, step=10):   # 页面的钟停着，一小步一小步拨：拨满这么多还不成就是不成，电脑慢不影响
        for _ in range(ms // step):
            pg.clock.run_for(step); pg.wait_for_timeout(30)
            if test(): return True
        return False
    menu_to = lambda what: pg.locator('nav[aria-label="工作"] .wm-nav-item').filter(has_text=what).click(); cards_up = lambda: pg.get_by_test_id('session-row').count() > 20; home_waits = lambda: pg.get_by_test_id('home-summary').get_attribute('aria-busy') == 'true'
    half = lambda: within(lambda: {*looks_now()} >= {*others_seen} and len(on_way) == 1, 2000); half_way = half(); pg.evaluate('look(false)')
    within(lambda: False, 100); pg.evaluate('look()'); within(lambda: False, 600)   # 藏起来的那一会儿，页面的钟也要走：等着清单的那几路 50 毫秒看一次
    check('各台的会话看到一半，标签页翻到后面又翻回来：看过的不再问一遍，还等着没看完的那一个', half_way and looks_now() == others_seen and home_waits(), [half_way, looks_now(), home_waits()])
    page_time, to_see = lambda: pg.evaluate('Date.now()'), lambda: pg.get_by_test_id('sessions-seeking').all_inner_texts()
    from_here = len(ctl()['reads']); on_way.clear(); pg.goto(M + '/'); opened_at = page_time(); half_way = half()   # 重开一页从头看：标签页没翻过，看到的还没摆上去，就点走
    menu_to('会话'); blank = within(lambda: pg.locator('.wm-ss-scroll .ant-skeleton').count() == 1, 1000) and not cards_up(); soon_up = within(cards_up, 800); counted = lambda: pg.get_by_test_id('nav-pending').all_inner_texts(); part_way = counted()
    check('看到一半就点到会话页：一样接着看，不从头再问；再过一小会儿清单就先摆出来，写明还有一个正在看', half_way and blank and soon_up and looks_now() == others_seen and to_see() == ['还有 1 个会话正在看'], [half_way, blank, soon_up, looks_now(), to_see()])
    menu_to('全景'); held_on = home_waits(); home_again = within(lambda: not home_waits(), 2600, 20); took = page_time() - opened_at; line = pg.get_by_test_id('home-summary').inner_text(); within(lambda: counted() != [], 300); in_all = re.findall(r'有 (\d+) 件要你动手', line); numbers = [part_way, counted(), in_all]; menu_to('会话')
    check('点回全景：接着等剩下的那一会儿，不从头再等两秒半；有一个还没看清，不说「没有」，写明还有几个。再到会话页，清单马上就在', held_on and home_again and took <= 2_900 and '还有 1 个会话正在看。' in line and '没有' not in line and within(cards_up, 300) and not pg.errors, [held_on, home_again, took, line, pg.get_by_test_id('session-row').count(), pg.errors])
    check('清单先摆出来的那一会儿，侧栏的角标不写数不全的个数；等够了再写，和全景的那一句一样', numbers[0] == [] and len(in_all) == 1 and numbers[1] == in_all, numbers)
    told_us = []; pg.on('request', lambda r: told_us.append(r.post_data_json) if r.url.endswith('/api/health/page-stalls') else None); pg.clock.run_for(10_000); menu_to('全景'); within(lambda: not home_waits(), 1200); pg.clock.run_for(10_000)
    ends = lambda o: [o['shown'] <= 1200, o.get('lists', -1) <= 1200, o.get('settled', -1) >= 9_900]
    check('等了多久才看得到，网页自己也报：会话页的清单，全景的那一句；会话页另说清单几时读齐、每个停在哪几时看清', until(pg, lambda: len(told_us) > 1) and [[t['page'], t['open']['fresh'], *ends(t['open'])] for t in told_us] == [['sessions', False, True, True, True], ['home', False, True, True, False]] and [*{'lists', 'settled'} & {*told_us[1]['open']}] == [], told_us)
    menu_to('会话'); within(lambda: cards_up() and to_see() != [], 1200); names = lambda: pg.locator('[data-testid=session-row] b').all_inner_texts(); rest = lambda: [n for n in names() if n != '巡检路线更新']; stood = rest(); let_go(); seen_all = within(lambda: to_see() == [], 2000)
    check('最后那一个也看清了：那一句收走，别的几行谁也没换位置', seen_all and len(stood) > 20 and rest() == stood and '巡检路线更新' in names(), [seen_all, len(stood), rest(), stood])
    looked_at = []; pg.on('request', lambda r: looked_at.append(1) if '/messages?' in r.url and slow_one in r.url else None); let_go = hold(pg, reads, lambda r: slow_one in r.request.url); ctl(say=[101, 'it', '合成：路线图又改了一处。']); moved = within(lambda: looked_at != [], 40_000, 500); within(lambda: False, 200); later = to_see()
    menu_to('全景'); within(lambda: not home_waits(), 300); line = pg.get_by_test_id('home-summary').inner_text(); menu_to('会话'); back_again = within(cards_up, 300); later += to_see(); let_go()
    check('都看清过一遍以后，哪个又说了话要去看的，后台自己看，不再写「正在看」；换到全景再回来也一样', moved and back_again and later == [] and '正在看' not in line and not pg.errors, [moved, back_again, later, line, pg.errors])
    pg.context.close()
    pg = page(cfg['owner']); parcels = []; pg.on('request', lambda r: parcels.append(r.url)); let_go = hold(pg, '**/api/node-sessions?node=*'); pg.goto(M + '/sessions')
    check('直接打开会话页：各台的清单还没回来，对话界面要的几个包就先取着', until(pg, lambda: sum('/assets/client-' in u for u in parcels) >= 8) and pg.get_by_test_id('session-row').count() == 0, [u.rsplit('/', 1)[1] for u in parcels if '/assets/' in u])
    let_go(); pg.context.close()

    # —— 说完了你还没看、都看过了、钉住：记在这个浏览器里 ——
    ctl(row=['甲', 1, {'status': 'running'}]); pg = page(cfg['owner'], clock=True); pg.goto(M + '/sessions')
    fresh = lambda: in_part(pg, 'unread')
    until(pg, lambda: len(fresh()) == 3); release, first_one = [hold(pg, '**/api/node-sessions/messages?*', lambda r, n=n: f'{n:012d}' in r.request.url) for n in (101, 100)]
    # 页面的钟停住，一小步一小步往前拨：该摆出来的那一下不会自己到
    n = len(ctl()['reads']); listing = lambda: [pg.get_by_test_id('session-row').count(), pg.locator('.wm-ss-scroll .ant-skeleton').count()]; pg.clock.pause_at(time.time() + 5); pg.goto(M + '/sessions')
    def walked(test): pg.clock.run_for(20); return test()
    until(pg, lambda: walked(lambda: {i for i, look in ctl()['reads'][n:] if look} == {*range(102, 118)}), 9000); pg.wait_for_timeout(500); early = listing(); pg.clock.run_for(700); pg.wait_for_timeout(300)
    check('清单读齐了，停在哪还没都看清：先只有骨架，过一小会儿就先摆；慢的两个先放在「空着」，看清了的已经各在各的地方', early == [0, 1] and listing()[0] > 20 and {'巡检路线更新', '备件库存核对'} <= {*in_part(pg, 'idle')} and fresh() == ['夜班交接记录'], [early, listing(), fresh(), parts(pg)])
    was = parts(pg); first_one(); until(pg, lambda: 100 in [i for i, look in ctl()['reads'][n:] if look]); pg.clock.run_for(50); pg.wait_for_timeout(500); same = [parts(pg) == was, pg.get_by_test_id('sessions-seeking').all_inner_texts()]
    check('慢的两个里先看清了一个：清单不为它单独挪一次', same == [True, ['还有 2 个会话正在看']], [same, fresh()])
    release(); pg.clock.resume(); check('另一个也看清了，两个一起归位', until(pg, lambda: len(fresh()) == 3), fresh())
    marks = lambda: json.loads(pg.evaluate("localStorage.getItem('wm.sessions')") or '{"seen": {}}')
    read = lambda n: until(pg, lambda: any(k.endswith(f'{n:012d}') for k in marks()['seen']))
    stood = fresh(); row(pg, '备件库存核对').click()
    check('点开一个没看过的：看完还留在原来的位置，页头和清单数的一样', read(100) and fresh() == stood and '备件库存核对' in stood and '3 个说完了你还没看' in top(pg), [stood, fresh(), top(pg)])
    row(pg, '巡检路线更新').click()
    check('点下一个，看过的那个才走开', until(pg, lambda: fresh() == ['巡检路线更新', '夜班交接记录']) and '备件库存核对' in in_part(pg, 'idle') and '2 个说完了你还没看' in top(pg), [fresh(), top(pg)])
    read(101); pg.reload(); said(pg).first.wait_for()
    check('刷新以后，看过的还算看过', until(pg, lambda: fresh() == ['夜班交接记录']) and opened(pg, '巡检路线更新'), fresh())
    kept = marks()
    check('这个浏览器里只记了编号和时刻，没有会话的名字和内容', sorted(kept) == ['pins', 'seen', 'since', 'who'] and all(isinstance(t, (int, float)) for t in kept['seen'].values()) and not any(w in json.dumps(kept, ensure_ascii=False) for w in ['备件', '巡检', '路线']), kept)
    # 每一行写着的字，和它按钮上接点击的函数：那一行重画过，函数就是新的一个
    HANDS = "new Map([...document.querySelectorAll('[data-testid=session-row]')].map((b) => [b, [b.innerText, b[Object.keys(b).find((k) => k.startsWith('__reactProps$'))].onClick]]))"
    pg.evaluate(f'() => {{ window.__hands = {HANDS} }}')
    seen = lambda n: sum(i == n and look for i, look in ctl()['reads']); was = seen(103)
    ctl(say=[100, 'it', '补记好了，账实一致。']); ctl(say=[103, 'they', '[SCHEDULE CHANGE] A scheduled task involving this session was changed outside this session.']); pg.clock.fast_forward(31_000)
    check('它又说了一句就回到「说完了你还没看」，写着新说的；宿主插提示的那个不进来', until(pg, lambda: fresh() == ['备件库存核对', '夜班交接记录'] and seen(103) == was + 1) and '补记好了' in row(pg, '备件库存核对').inner_text() and '工单归档' in in_part(pg, 'idle'), [fresh(), seen(103), was])
    redrawn = pg.evaluate(f"() => {{ const same = [...{HANDS}].filter(([b, [said]]) => window.__hands.get(b)?.[0] === said); return [same.length, same.filter(([b, [, hand]]) => window.__hands.get(b)[1] !== hand).length] }}")
    check('清单又整份读了一遍：写着的没变的那些行，一行都不重画', redrawn[0] >= 15 and redrawn[1] == 0, redrawn)
    # 正开着的又说了一句，窗口这时还没读到：清单里不挪；窗口读到了就算看过
    release = hold(pg, '**/api/node-sessions/messages?*', lambda r: 'steps=none' not in r.request.url); pg.wait_for_timeout(500); was = seen(101)   # 扣住以前已经在路上的先落地
    ctl(say=[101, 'it', '路线又补了一段。']); pg.clock.fast_forward(31_000)
    check('正开着的又说了一句：清单写上新说的，不把它跳进「说完了你还没看」', until(pg, lambda: '又补了一段' in row(pg, '巡检路线更新').inner_text()) and seen(101) == was + 1 and '巡检路线更新' in in_part(pg, 'idle') and '2 个说完了你还没看' in top(pg), [fresh(), top(pg), was, seen(101), row(pg, '巡检路线更新').inner_text()])
    release(); pg.clock.fast_forward(16_000)
    check('窗口读到以后就算看过', until(pg, lambda: '又补了一段' in said(pg).last.inner_text()) and until(pg, lambda: max(marks()['seen'].values()) == next(t for k, t in marks()['seen'].items() if k.endswith(f'{101:012d}'))), marks())
    pg.get_by_test_id('sessions-all-seen').click(); undo = pg.get_by_test_id('sessions-undo')
    check('「都看过了」：一下清空，原处能撤回', undo.inner_text().split('\n')[0].startswith('2 个记成看过了') and fresh() == [] and '说完了' not in top(pg), [undo.inner_text(), fresh(), top(pg)])
    undo.get_by_role('button').click()
    check('撤回：原来那两个回来', fresh() == ['备件库存核对', '夜班交接记录'] and undo.count() == 0, fresh())
    row(pg, '夜班交接记录').click(); read(41); note = pg.locator('[data-chat-flow] [data-chat-flow-kind=context]'); note.wait_for()
    head = note.locator('[role=button]'); shut = head.inner_text(); tall = head.bounding_box()['height']; head.click()
    check('系统塞了提示、没有人理的：收成一行，点开看原文；它答完以后塞的，不写成它又在想', shut.split('\n') == ['系统提示', '2 条'] and tall >= 32 and '改到每晚 21:00' in note.inner_text() and '改到每晚 22:00' in note.inner_text() and groups(pg).count() == 0 and turns(pg) == ['已完成，用时 3分0秒'] and '12% used' not in pg.locator('.wm-ss-chat').inner_text(), [shut, tall, note.inner_text(), turns(pg)])
    small = pg.evaluate(SMALL, '.wm-ss-chat'); check('单独成段的网址、写成代码的网址、挨着最后一行文件链接的复制按钮，都点得中', pg.locator('.wm-chat-answer a[href]').count() == 2 and small == [], small)
    pg.get_by_test_id('sessions-all-seen').click()
    check('正开着的那个看过了也留着时点「都看过了」：一起走，只数真没看过的', fresh() == [] and undo.inner_text().startswith('1 个记成看过了'), [fresh(), undo.inner_text()])
    row(pg, '工单归档').click()
    check('接着看别的，撤回的那一行就收了', until(pg, lambda: undo.count() == 0) and opened(pg, '工单归档'))
    said(pg).first.wait_for()
    check('旧版节点上的会话：没有步骤，说过的话和办完的一轮照样写着', groups(pg).count() == 0 and turns(pg) == ['已完成，用时 1分0秒'] and '做完了，结果在台上。' in said(pg).last.inner_text(), pg.locator('.wm-ss-chat').inner_text())
    PROXY = '这台现在会把你的话当成代办。要算你本人说的，到它自己的 DSH 里说。'
    check('这台还认不出他本人的话：没发之前就写在输入框上面', pg.get_by_test_id('seat-conversation-proxy').inner_text() == PROXY, pg.locator('.wm-ss-chat').inner_text()[-200:])
    pg.get_by_test_id('session-phrases').get_by_role('button', name='接着做').click(); pg.locator('[data-composer-card] [aria-label*=发送]:visible').click(); sent = lambda: [[g['body']['text'], g['by'], g['body'].get('speaker')] for g in ctl()['got'] if g['body']['id'].endswith(f'{103:012d}')]
    check('对它说一句也照样送到、照样出现，写明是代办', until(pg, lambda: '接着做' in said(pg).last.inner_text() and sent() == [['接着做', 0, None]]) and who_last(pg).inner_text() == '合成属主（代办）', [sent(), pg.locator('.wm-ss-chat').inner_text()[-200:]])
    ctl(say=[103, 'it', '归档完了。']); pg.clock.fast_forward(16_000); until(pg, lambda: '归档完了' in said(pg).last.inner_text())
    pg.get_by_test_id('session-pin').click()
    check('钉住：「常用」在最上面，写着它的状态；别的段里不再出现', parts(pg)[0] == ['常用', 1] and in_part(pg, 'pinned') == ['工单归档'] and card_says(pg, '工单归档') == ['空着'] and '工单归档' not in in_part(pg, 'idle'), parts(pg))
    pg.reload(); said(pg).first.wait_for()
    check('刷新以后还钉着', until(pg, lambda: pg.get_by_test_id('sessions-pinned').count() == 1) and pg.get_by_test_id('session-pin').inner_text() == '不再钉住')
    row(pg, '合同模板校对').click(); pg.get_by_test_id('session-pin').click(); alone = until(pg, lambda: pg.get_by_test_id('sessions-stopped').count() == 0); chips = pg.locator('[data-testid=sessions-many] > button'); chips.filter(has_text='个停了').click()
    check('停了的只有一个、又钉在「常用」里：点页头的小卡，照样到它那一张', alone and until(pg, lambda: at_top('.wm-state-card[data-part=stopped]'), 2000), [alone, parts(pg), chips.all_inner_texts()]); pg.get_by_test_id('session-pin').click(); row(pg, '工单归档').click()
    pg.get_by_test_id('session-pin').click()
    check('再点一下就不钉了，回到原来的段', pg.get_by_test_id('sessions-pinned').count() == 0 and '工单归档' in in_part(pg, 'idle'), parts(pg))
    ctl(say=[100, 'it', '账也改好了。']); pg.clock.fast_forward(31_000); until(pg, lambda: fresh() == ['备件库存核对'])
    row(pg, '备件库存核对').click(); until(pg, lambda: '账也改好了' in said(pg).last.inner_text()); stays = fresh()
    ctl(row=['乙', 100, {'status': 'running'}]); pg.clock.fast_forward(31_000); works = until(pg, lambda: '备件库存核对' in in_part(pg, 'working'))
    ctl(row=['乙', 100, {'status': 'idle'}]); pg.clock.fast_forward(31_000)
    check('开着的又干起活来、再停下：窗口里都看得到，不再算没看过', stays == ['备件库存核对'] and works and until(pg, lambda: '备件库存核对' in in_part(pg, 'idle')), [stays, works, parts(pg)])
    # 标题上的状态跟着窗口走：窗口 5 秒一读，清单 30 秒才整个读一遍，中间说完了不能还写着在干活
    state = lambda: bar_says(pg)
    ctl(row=['甲', 1, {'status': 'running', 'mtimeMs': time.time() * 1000}]); row(pg, '巡检记录整理').click(); said(pg).first.wait_for()
    pg.clock.fast_forward(31_000); works = until(pg, lambda: state()[0] == '在干活' and '巡检记录整理' in in_part(pg, 'working') and pg.locator('[data-chat-running]').count() == 1); pg.wait_for_timeout(500)
    ctl(say=[1, 'it', '停机前要核的都排好了。']); ctl(row=['甲', 1, {'status': 'idle'}]); pg.clock.fast_forward(6_000)
    check('它说完了，窗口读到的同时，标题和清单也不再写在干活，不等清单下一圈', works and until(pg, lambda: '都排好了' in said(pg).last.inner_text() and state() == ['空着'] and pg.locator('[data-chat-running]').count() == 0 and '巡检记录整理' not in in_part(pg, 'working'), 3000), [works, state(), parts(pg)])
    # 同一个节点同时读了两次，先问的后到：不拿旧的盖新的
    late, node = [], re.search(r'node=([^&]+)', pg.url).group(1)
    pg.route(f'**/api/node-sessions?node={node}', lambda r: r.fallback() if late else late.append((r, r.fetch())))
    pg.clock.fast_forward(31_000); until(pg, lambda: late); ctl(row=['甲', 1, {'status': 'running', 'mtimeMs': pg.evaluate('Date.now()') - 750_000}])
    pg.clock.fast_forward(16_000); works = until(pg, lambda: state()[0] == '在干活'); [r.fulfill(response=a) for r, a in late]; pg.wait_for_timeout(500)
    check('同时读了两次，先问的后到：标题不退回旧的', works and state()[0] == '在干活', [works, state()])
    slow = [state(), card_says(pg, '巡检记录整理')]; check('写着在干活、可是很久没动静：标题和清单里都写出多久，签上那个一亮一暗的点也收起', all(x[0] == '在干活' and re.fullmatch(r'1[23] 分钟没有新记录', x[1]) for x in slow) and pg.locator('.wm-ss-head .wm-ss-sign > i').count() == row(pg, '巡检记录整理').locator('.wm-ss-sign > i').count() == 0, slow)
    pg.get_by_test_id('sessions-find').fill('书翻译')
    check('找的时候，三天没动的那一段自己摊开', pg.get_by_test_id('session-row').count() == 4 and row(pg, '说明书翻译 4').is_visible(), pg.get_by_test_id('session-row').all_inner_texts())
    check('这一段也没有脚本错误', not pg.errors, pg.errors); pg.context.close()
    ask = [dict(what='班次怎么排：每人连上三天，还是隔天轮？')]
    ctl(row=['甲', 40, {'waiting': []}]); ctl(row=['甲', 'claude-code:c2', {'waiting': []}])
    # 别家的那个，清单自己就带着最后一句，一列出来就知道没看过；别的还没问清楚，不能先开它
    ctl(row=['甲', 'codex:x1', {'state': 'idle'}]); ctl(mute=101); was = seen(101)
    pg = page(cfg['owner']); pg.goto(M + '/sessions'); pg.locator('.wm-ss-head').wait_for()
    check('没有在等你的：都问清楚了，才打开最近说完、你还没看的那个；有一个读不到也不耽误', opened(pg, '备件库存核对') and fresh()[0] == '备件库存核对' and '接口文档补全' in fresh() and '巡检路线更新' in in_part(pg, 'idle'), [pg.locator('.wm-ss-head h2').inner_text(), fresh()])
    ctl(row=['甲', 'codex:x1', {'state': 'lost'}]); pg.wait_for_timeout(2500)
    check('读不到的过一分钟再试，不一直催', seen(101) == was + 1, [was, seen(101)])
    row(pg, '巡检路线更新').click(); words = pg.locator('[data-chat-flow]')
    check('打开时没读到：窗口里只写原因，不带代号', until(pg, lambda: words.inner_text().strip() == '这个节点没应答，稍后会再试。'), words.inner_text())
    # 身份回得慢：先不列，免得把看过的当没看过、替人又打开看过的那个
    release = hold(pg, '**/api/auth/me')
    with pg.expect_response(lambda r: 'node=' in r.url): pg.goto(M + '/sessions', wait_until='commit')
    pg.wait_for_timeout(1500); early = [pg.get_by_test_id('session-row').count(), pg.locator('.wm-ss-head').count()]
    release(); said(pg).first.wait_for()
    check('身份回得慢：先不列；回来了打开的是真没看过的那个，看过的不再算', early == [0, 0] and opened(pg, '工单归档') and fresh() == ['工单归档', '点检排班', '夜班交接记录'], [early, fresh()])
    ctl(row=['甲', 40, {'waiting': ask}]); pg.context.close()

    # —— 一个节点没应答：别的照列，它上次的留着 ——
    pg = page(cfg['owner'], clock=True); pg.goto(M + '/sessions'); said(pg).first.wait_for()
    ctl(down='甲'); pg.clock.fast_forward(31_000)
    check('节点没应答：写明，上次读到的还在，窗口不关', until(pg, lambda: any('上面是上次读到的' in t for t in pg.get_by_test_id('session-node-problem').all_inner_texts())) and row(pg, '点检排班').count() == 1 and opened(pg, '点检排班'), pg.get_by_test_id('session-node-problem').all_inner_texts())
    unread = pg.get_by_test_id('seat-conversation-error')
    check('这时窗口里的话留着，说明没读到', until(pg, lambda: unread.count() == 1) and said(pg).count() > 1, pg.locator('.wm-ss-chat').inner_text()[-200:])
    box, out, unsent, n = pg.locator('[data-composer-input]'), pg.locator('[data-composer-card] [aria-label*=发送]:visible'), pg.get_by_test_id('seat-conversation-send-error'), said(pg).count()
    pg.get_by_test_id('session-phrases').get_by_role('button', name='接着做').click(); out.click()
    check('这时说一句没发成：输入框上面写明，写的字还在，不列成说过了', until(pg, lambda: unsent.count() == 1) and unsent.inner_text() == '节点没有接这句话，稍后再试。' and box.inner_text().strip() == '接着做' and said(pg).count() == n and pg.locator('[data-submission-echo]').count() == 0, pg.locator('.wm-ss-chat').inner_text()[-200:])
    ctl(up='甲'); pg.clock.fast_forward(31_000)
    check('节点好了，那句说明自己收起', until(pg, lambda: unread.count() == 0) and said(pg).count() > 1, pg.locator('.wm-ss-chat').inner_text()[-200:])
    out.click()
    check('再点一次「发出」就成了，没发成的那句收起', until(pg, lambda: unsent.count() == 0 and box.inner_text().strip() == '' and '接着做' in said(pg).last.inner_text()), pg.locator('.wm-ss-chat').inner_text()[-200:])
    ctl(say=[40, 'it', '排好了。']); pg.context.close()

    # —— 一直做下去：没有目标的才有；那台不认他本人的话，立不了目标，请他到那边说 ——
    ctl(goal=True); pg = page(cfg['owner']); pg.context.grant_permissions(['clipboard-read', 'clipboard-write']); pg.goto(M + '/sessions'); n, box = len(ctl()['got']), pg.locator('[data-composer-input]')
    endless, there, saying = pg.get_by_test_id('session-endless'), pg.get_by_test_id('session-endless-there'), pg.get_by_test_id('session-phrases'); at = lambda name: (row(pg, name).click(), until(pg, lambda: opened(pg, name) and saying.count() == 1), pg.wait_for_timeout(200), [endless.count(), there.count()])[-1]
    check('没有目标的，常用的话后面多一个「一直做下去」，空着、在干活的都有；目标停着的给「恢复目标」', [at('备件领用登记'), at('轴承寿命试算'), pg.get_by_test_id('seat-conversation-goal').count(), at('巡检记录整理'), at('备件领用登记')] == [[1, 0], [0, 0], 1, [1, 0], [1, 0]], [endless.count(), there.count()])
    endless.click(); first, after = pg.get_by_test_id('goal-words').input_value(), pg.get_by_test_id('goal-stops').inner_text(); pg.get_by_test_id('goal-close').click(); whole = f"/goal {first}\n{after.removeprefix('后面固定接一句：')}"
    check('点一下，就在输入框的位置上写要的结果，替他填好一句；要紧的几样仍停下等他；还没有发出去', first.startswith('接着把手上这件事做完') and '对外发送' in after and after.endswith('停下等我。') and until(pg, lambda: saying.count() == 1) and len(ctl()['got']) == n, [first, after])
    shows, text = [at('备件库存核对'), there.inner_text()], lambda: pg.evaluate("() => navigator.clipboard.readText()"); pg.evaluate("() => navigator.clipboard.writeText('别的')"); outside.clear()
    with pg.context.expect_page() as tab: there.click()
    check('旧版的那台只当代办，立不了目标：同一个位置写明去 DSH 说；点一下，要说的那段话复制好，和在这里立的一字不差，在新标签页打开那台', until(pg, lambda: outside == [cfg['sites']['乙'] + '/']) and shows == [[0, 1], '一直做下去（复制好，去 DSH 说）'] and [text(), there.inner_text()] == [whole, '已复制，在那边贴上、发出'] and go(pg, '在 DSH 打开')[0][0::3] == [cfg['sites']['乙'], '打开后按名字找：备件库存核对'], [shows, text(), there.inner_text(), outside, go(pg, '在 DSH 打开')])
    tab.value.close(); at('说明书翻译'); pg.evaluate("() => navigator.clipboard.writeText('别的')"); outside.clear()
    with pg.context.expect_page() as tab: got = copied_by(pg, there)
    check('按 http 打开、浏览器不给剪贴板的，一样复制得好；什么都没有发出去', got == whole and outside == [cfg['sites']['乙'] + '/'] and box.inner_text().strip() == '' and len(ctl()['got']) == n and not pg.errors, [got, outside, pg.errors])
    tab.value.close(); outside.clear()
    pg.context.close(); ctl(goal=False)

    # —— 叫不醒的：照那台说的为什么写，写的字还在；从 DSH 打开不看内存，点了先问一句 ——
    ctl(asleep=[[42, 'loading']]); pg = page(cfg['owner']); endless = pg.get_by_test_id('session-endless'); pg.context.grant_permissions(['clipboard-read', 'clipboard-write']); pg.goto(M + '/sessions'); row(pg, '备件领用登记').click(); until(pg, lambda: opened(pg, '备件领用登记') and saying_of(pg).count() == 1)
    box, out, unsent, asks_first = pg.locator('[data-composer-input]'), pg.locator('[data-composer-card] [aria-label*=发送]:visible'), pg.get_by_test_id('seat-conversation-send-error'), pg.locator('.ant-popconfirm:not(.ant-popover-hidden)'); n, to_dsh = said(pg).count(), pg.locator('.wm-ss-acts').get_by_text('在 DSH 打开')
    refused = lambda words: (out.click(), until(pg, lambda: unsent.all_inner_texts() == [words]), [unsent.all_inner_texts(), box.inner_text().strip()])[-1]
    saying_of(pg).get_by_role('button', name='接着做').click(); shows = refused('它正在醒过来，一时还没好。你这句还留在输入框，过半分钟再发。')
    check('正在醒过来的：写明过半分钟再发，写的字还在；内存那一关已经过了，「在 DSH 打开」照常是链接，「一直做下去」也还在', shows == [['它正在醒过来，一时还没好。你这句还留在输入框，过半分钟再发。'], '接着做'] and [len(go(pg, '在 DSH 打开')), endless.count()] == [1, 1], [shows, go(pg, '在 DSH 打开'), endless.count()])
    ctl(asleep=[[42, 'memory'], [100, '']]); full = '这台内存不够，暂时叫不醒它。你这句还留在输入框，过一会儿再发。先别去 DSH 打开它，会把整台拖停。'; shows = refused(full)
    check('那台内存不够、叫不醒它：写明白，只写一处，字还在，不列成说过了；「在 DSH 打开」不再是一点就开的链接，「一直做下去」收起', shows == [[full], '接着做'] and pg.get_by_role('alert').all_inner_texts() == [full] and said(pg).count() == n and go(pg, '在 DSH 打开') == [] and until(pg, lambda: endless.count() == 0), [shows, pg.get_by_role('alert').all_inner_texts(), said(pg).count(), n, go(pg, '在 DSH 打开'), endless.count()])
    outside.clear(); to_dsh.click(); asks_first.wait_for(); pg.wait_for_timeout(300); shows = [asks_first.inner_text(), [b.inner_text() for b in asks_first.locator('.ant-btn-primary').all()], pg.evaluate(SMALL, '.ant-popconfirm:not(.ant-popover-hidden)'), pale_in_both(pg, '.ant-popconfirm:not(.ant-popover-hidden)')]
    check('点了先问一句：写明会怎样，「先不打开」最显眼；点得中、两种配色都看得清', all(t in shows[0] for t in ['现在打开，可能把整台拖停', '装不下的话，那台上的会话会一起停', '还是打开']) and shows[1:] == [['先不打开'], [], []], shows)
    asks_first.get_by_role('button', name='先不打开').click(); shut = until(pg, lambda: asks_first.count() == 0); pg.wait_for_timeout(300); shut = shut and outside == []
    pg.reload(); until(pg, lambda: opened(pg, '备件领用登记') and to_dsh.count() == 1); pg.wait_for_timeout(300); to_dsh.click(); asks_first.wait_for(); pg.wait_for_timeout(300)
    with pg.context.expect_page() as tab: asks_first.get_by_role('button', name='还是打开').click()
    check('「先不打开」就什么都没开；刷新以后还是先问，记的只有编号和时刻；「还是打开」才到那个会话', shut and until(pg, lambda: [u.split('#')[0] for u in outside] == [cfg['sites']['甲'] + '/']) and all(isinstance(t, (int, float)) for t in marks()['seen'].values()) and '备件' not in json.dumps(marks(), ensure_ascii=False), [shut, outside, marks()])
    tab.value.close(); outside.clear(); ctl(row=['甲', 42, {'mtimeMs': time.time() * 1000}])
    check('它又动了：叫醒过了，「在 DSH 打开」照常一点就开，「一直做下去」回来', until(pg, lambda: [x[0].split('#')[-1] for x in go(pg, '在 DSH 打开')] == [f'a2a-session={cfg["talk"][:-2]}42'] and endless.count() == 1, 40_000), [go(pg, '在 DSH 打开'), endless.count()]); ctl(row=['甲', 42, {'mtimeMs': (time.time() - 26 * 3600) * 1000}])
    row(pg, '备件库存核对').click(); until(pg, lambda: opened(pg, '备件库存核对') and there_is(pg).count() == 1); saying_of(pg).get_by_role('button', name='接着做').click(); full = '暂时叫不醒它，多半是这台内存不够。你这句还留在输入框，过一会儿再发。先别去 DSH 打开它，会把整台拖停。'; shows = refused(full)
    gone = until(pg, lambda: there_is(pg).count() == 0); to_dsh.click(); asks_first.wait_for(); pg.wait_for_timeout(300); still = outside[:]
    with pg.context.expect_page() as tab: asks_first.get_by_role('button', name='还是打开').click()
    check('旧版的那台不说为什么：照实写多半是内存不够；请他去那边说的那个按钮收起；去 DSH 也先问，点了「还是打开」才开', shows == [[full], '接着做'] and gone and still == [] and until(pg, lambda: outside == [cfg['sites']['乙'] + '/']) and not pg.errors, [shows, gone, still, outside, pg.errors])
    tab.value.close(); outside.clear(); pg.context.close(); ctl(asleep=[])

    # —— 他本人的话：停着的目标一下恢复；页面脚本点的不算；那台不认了，先不发 ——
    ctl(goal=True); pg = page(cfg['owner']); pg.goto(M + '/sessions'); row(pg, '轴承寿命试算').click(); part = lambda k: pg.get_by_test_id('seat-conversation-' + k)
    box, out, unsent, receipt, goal, proxy = pg.locator('[data-composer-input]'), pg.locator('[data-composer-card] [aria-label*=发送]:visible'), part('send-error'), part('receipt'), part('goal'), part('proxy'); got = lambda: [g for g in ctl()['got'] if g['path'].endswith('/prompt') and g['body']['id'].endswith(f'{43:012d}')][-1]
    check('它的目标没做完、现在停着：输入框上面写明，旁边就是「恢复目标」', until(pg, lambda: opened(pg, '轴承寿命试算') and goal.count() == 1) and goal.inner_text().split() == ['它的目标还没做完，现在停着', '恢复目标'] and proxy.count() == 0, pg.locator('.wm-ss-chat').inner_text()[-200:])
    n = len(ctl()['got']); by_script(pg, '[data-testid=seat-conversation-goal] button')
    check('脚本替他点「恢复目标」：没有发出去，写明要他本人亲手点；「停着」那一行还在，不像是办成了', until(pg, lambda: unsent.all_inner_texts() == ['它的目标只认市场属主本人亲手点：这句没有发出去，目标没动。']) and goal.count() == 1 and receipt.count() == 0 and len(ctl()['got']) == n, [unsent.all_inner_texts(), goal.count(), ctl()['got'][n:]])
    goal.get_by_role('button').click()
    check('点一下就恢复：节点收到的是他本人说的，当场办好，写在输入框上面，不当成一句话列出来；它干起活来，那一行收起', until(pg, lambda: receipt.all_inner_texts() == ['目标恢复了，它会接着做。'] and goal.count() == 0) and unsent.count() == 0 and [got()['body']['text'], got()['by']] == ['/goal resume', 1] and pg.locator('[data-submission-echo], [data-queue-dock] li').count() == 0 and not any('/goal' in t for t in said(pg).all_inner_texts()), [got(), receipt.all_inner_texts(), goal.count()])
    pg.get_by_test_id('session-stop').click(); pg.wait_for_timeout(300); pg.get_by_test_id('dsh-conversation-stop-submit').click(); until(pg, lambda: goal.count() == 1); goal.get_by_role('button').click()
    check('恢复不了的：写明可能是哪几种、轮数用完了怎么说', until(pg, lambda: unsent.count() == 1) and '加几轮，继续做' in unsent.inner_text() and receipt.count() == 0, [unsent.all_inner_texts(), receipt.all_inner_texts()])
    # 智能体在他的页面里用脚本点「发出」：浏览器知道这一下不是人按的
    box.fill('合成脚本发的'); by_script(pg, '[data-composer-card] button[aria-label="发送消息"]')
    check('页面脚本点的「发出」：照样送到，算代办，不算他本人说的', until(pg, lambda: got()['body']['text'] == '合成脚本发的') and got()['by'] == 0 and 'speaker' not in got()['body'] and until(pg, lambda: '合成脚本发的' in said(pg).last.inner_text()) and who_last(pg).inner_text() == '合成属主（代办）', [got(), said(pg).last.inner_text()])
    ctl(voice=False); box.fill('先算第六套'); n = said(pg).count(); out.click()
    check('那台不认他本人的话了：这句没发，写明原因，字还在；跟着就写明这台当代办，「恢复目标」收起', until(pg, lambda: unsent.all_inner_texts() == ['这台现在不认你本人的话，这句没有发出去。再发一次，会按代办发。'] and proxy.all_inner_texts() == [PROXY]) and box.inner_text().strip() == '先算第六套' and said(pg).count() == n and goal.count() == 0 and got()['by'] == 1, [unsent.all_inner_texts(), proxy.all_inner_texts(), got()])
    out.click()
    check('再点一次「发出」：按代办送到', until(pg, lambda: '先算第六套' in said(pg).last.inner_text() and unsent.count() == 0) and got()['by'] == 0 and who_last(pg).inner_text() == '合成属主（代办）', [got(), said(pg).last.inner_text()])
    ctl(voice=True); pg.reload(); said(pg).first.wait_for(); check('重新配好以后：不再写代办', until(pg, lambda: opened(pg, '轴承寿命试算') and proxy.count() == 0) and not pg.errors, [proxy.count(), pg.errors])
    pg.context.close(); ctl(say=[43, 'it', '第六套算好了。'], goal=False)   # 答了才不算没人回：没回的过一分钟多一个「不用管了」

    # —— 目标走到哪、上一轮怎么断的：清单和窗口都写明；没入网、目标没做完的收成一行 ——
    def goal_at(why=None, rounds=2): return {'goal': {'id': 'g-1', 'state': 'stopped' if why else 'active', **({'why': why} if why else {}), 'rounds': rounds, 'maxRounds': 9}}
    def broke(code, **more): return {'state': 'stopped', 'why': 'error', 'failed': {'code': code, 'at': (time.time() - 600) * 1000}, **more}
    far = [[71, '冷却水水质月报', goal_at('blocked')['goal']], [72, '吊具年检排期', goal_at('disarmed', 0)['goal']]]
    ctl(goal=True, tells={43: goal_at('disarmed'), 42: goal_at('paused'), 41: broke('QUOTA')}, outside=far)
    pg = page(cfg['owner'], clock=True); goal, unsent, receipt, box = part('goal'), part('send-error'), part('receipt'), pg.locator('[data-composer-input]'); endless, apart = pg.get_by_test_id('session-endless'), pg.get_by_test_id('sessions-outside')
    quiet = lambda name: card_says(pg, name)
    def now(**k): ctl(row=['甲', 43, {'status': 'idle'}], outside=far, **k); pg.clock.fast_forward(31_000)   # 清单半分钟读一遍
    pg.goto(M + '/sessions'); said(pg).first.wait_for(); until(pg, lambda: row(pg, '轴承寿命试算').count() == 1)
    def goal_badges(): return [quiet(x) for x in ['轴承寿命试算', '备件领用登记', '夜班交接记录', '备件库存核对']]
    expected_badges = [['还没看', '目标停着 2/9 轮'], ['空着', '目标按停了 2/9 轮'], ['停了', '模型的额度用完'], ['还没看']]
    check('清单上写明目标走到哪、上一轮怎么断的，没有目标的不写', until(pg, lambda: goal_badges() == expected_badges), goal_badges())
    row(pg, '轴承寿命试算').click(); until(pg, lambda: opened(pg, '轴承寿命试算') and goal.count() == 1); shows = [state(), endless.count()]; row(pg, '备件领用登记').click()
    check('窗口标题上也写，开着看的不写还没看；停着的、按停了的都给「恢复目标」，不给「一直做下去」；看过以后，目标停着的归进「停了」，自己按停的还是空着', shows == [['停了', '目标停着 2/9 轮'], 0] and until(pg, lambda: opened(pg, '备件领用登记') and goal.count() == 1) and endless.count() == 0 and until(pg, lambda: '轴承寿命试算' in in_part(pg, 'stopped')) and '备件领用登记' in in_part(pg, 'idle'), [shows, goal.count(), endless.count(), in_part(pg, 'stopped'), in_part(pg, 'idle')])
    row(pg, '轴承寿命试算').click(); until(pg, lambda: opened(pg, '轴承寿命试算') and goal.count() == 1); part('goal-act').click()
    check('恢复以后接着数，窗口和清单都写着在转，那一条换成「停目标」', until(pg, lambda: state() == ['在干活', '目标在转 3/9 轮'] and goal.count() == 0) and part('goal-act').inner_text() == '停目标' and quiet('轴承寿命试算') == ['在干活', '目标在转 3/9 轮'] and '轴承寿命试算' in in_part(pg, 'working'), [state(), goal.count(), quiet('轴承寿命试算'), in_part(pg, 'working')])
    ours = lambda: [[g['body']['text'], g['by'], (g['body'].get('speaker') or {}).get('kind')] for g in ctl()['got'] if g['path'].endswith('/prompt') and g['body']['id'].endswith(f'{43:012d}')]
    def tell(words=None):
        n = len(ours()); words and saying_of(pg).get_by_role('button', name=words, exact=True).click(); pg.locator('[data-composer-card] [aria-label*=发送]:visible').click()
        return lambda: ours()[n:]
    was = said(pg).count(); new = tell('先别动，等我看完')
    check('目标在转的时候说「先别动，等我看完」：先按停目标、再说这一句，两样都算他本人的；写明目标停了，窗口上也是，旁边就是「恢复目标」', until(pg, lambda: new() == [['/goal pause', 1, 'owner'], ['先别动，等我看完', 1, 'owner']] and receipt.all_inner_texts() == ['目标先按停了，它不会自己开下一轮。'] and '先别动，等我看完' in said(pg).last.inner_text() and state() == ['空着', '目标按停了 3/9 轮'] and goal.count() == 1) and said(pg).count() == was + 1 and [box.inner_text().strip(), unsent.count()] == ['', 0], [new(), receipt.all_inner_texts(), state(), goal.count(), said(pg).count() - was, unsent.all_inner_texts()])
    ctl(say=[43, 'it', '好，先停在第六套。']); pg.clock.fast_forward(16_000); check('它答了以后，目标停了的那句还写着，到他下一次说', until(pg, lambda: '先停在第六套' in said(pg).last.inner_text()) and receipt.all_inner_texts() == ['目标先按停了，它不会自己开下一轮。'], receipt.all_inner_texts())
    draft_of = lambda what, **args: ctl(agent=[0, 'session_draft_' + what, args])['did']; draft_of('put', node=cfg['sites']['甲'], session=cfg['bench'].replace('44', '43'), text='接着做'); pg.clock.fast_forward(16_000); placed = until(pg, lambda: box.inner_text().strip() == '接着做'); new = tell()
    check('智能体替他拟的就是「接着做」：原样送到，智能体查得到发了；目标照旧按停着', placed and until(pg, lambda: new() == [['接着做', 1, 'owner']] and [d['state'] for d in draft_of('list')['drafts']] == ['sent']) and until(pg, lambda: part('draft').count() == 0 and box.inner_text().strip() == '') and state()[-1:] == ['目标按停了 3/9 轮'], [placed, new(), draft_of('list'), part('draft').all_inner_texts(), state()])
    kept = []
    for n, (why, sign) in enumerate({'paused': '目标按停了', 'disarmed': '目标停着', 'blocked': '它说目标做不下去', 'round-limit': '目标的轮数用完了'}.items(), 7):
        now(say=[43, 'it', f'第 {n} 套算完了。'], goal=True, tells={43: goal_at(why, 5)}); until(pg, lambda: state()[-1:] == [f'{sign} 5/9 轮'] and f'第 {n} 套算完了。' in said(pg).last.inner_text()); shows = [state(), goal.count(), endless.count()]
        for words in ('继续', None):
            box.fill(words) if words else saying_of(pg).get_by_role('button', name='接着做', exact=True).click(); words = box.inner_text().strip(); new = tell()
            sent = until(pg, lambda: new() == [[words, 1, 'owner']] and words in said(pg).last.inner_text().split('\n')) and [box.inner_text().strip(), unsent.count(), '目标' in ' '.join(receipt.all_inner_texts())]
            ctl(say=[43, 'it', f'他说「{words}」，第 {n} 套又做了一轮。']); pg.clock.fast_forward(16_000)
            kept.append([why, words, sent, until(pg, lambda: f'第 {n} 套又做了一轮' in said(pg).last.inner_text() and [state(), goal.count(), endless.count()] == shows) or [state(), goal.count(), endless.count(), shows], len(new())])
    check('目标停着的时候他打「继续」、点「接着做」：按停了、停着、它说做不下去、轮数用完了，四种都只把那几个字送到，它做完这一轮，目标还是原样停着', [k[1:] for k in kept] == [['继续', ['', 0, False], True, 1], ['接着做', ['', 0, False], True, 1]] * 4, kept)
    now(goal=True, tells={43: goal_at('blocked', 5)}); shows = until(pg, lambda: state() == ['停了', '它说目标做不下去 5/9 轮'] and goal.count() == 1) and [goal.locator('b').inner_text(), part('goal-act').inner_text(), endless.count()] or [state(), goal.all_inner_texts()]; n = len(ours()); ctl(ahead=pg.evaluate('Date.now()') - round(time.time() * 1000)); part('goal-act').click()   # 页面的钟拨快了五分钟多，节点的跟上，不然写着「5 分钟没有新记录」
    check('它自己说做不下去的：写明先答它缺什么，旁边就是「恢复目标」；点了才恢复', shows == ['它说目标做不下去 5/9 轮，先答它缺什么', '恢复目标', 0] and until(pg, lambda: ours()[n:] == [['/goal resume', 1, 'owner']] and state() == ['在干活', '目标在转 6/9 轮'] and goal.count() == 0), [shows, ours()[n:], state(), goal.count()]); ctl(ahead=0)
    now(say=[43, 'it', '第七套缺一张图。'], tells={43: goal_at('round-limit', 9)}); adds = pg.get_by_test_id('session-more-rounds'); until(pg, lambda: adds.count() == 1); shows = [state(), goal.get_by_role('button').all_inner_texts(), adds.all_inner_texts(), endless.count()]; adds.click(); more = box.inner_text().strip(); saying_of(pg).get_by_role('button', name='接着做', exact=True).click()
    check('轮数用完了的：不摆「恢复目标」，能改；给「再加 20 轮，接着做」，点了放进输入框；没改过的，点别的就换掉', shows == [['停了', '目标的轮数用完了 9/9 轮'], ['改'], ['再加 20 轮，接着做'], 0] and more == '目标再加 20 轮，接着做。' and box.inner_text().strip() == '接着做', [shows, more, box.inner_text()])
    adds.click(); new = tell(); check('点了放进输入框、他看过再发的，就是那一句', until(pg, lambda: new() == [['目标再加 20 轮，接着做。', 1, 'owner']] and '目标再加 20 轮，接着做。' in said(pg).last.inner_text()) and [box.inner_text().strip(), unsent.count()] == ['', 0], [new(), said(pg).last.inner_text(), unsent.all_inner_texts()])
    now(say=[43, 'it', '都算完了。'], tells={43: goal_at('complete', 9)}); check('目标做完了的：不再写，又能叫它一直做下去', until(pg, lambda: endless.all_inner_texts() == ['一直做下去']) and [state(), goal.count()] == [['空着'], 0], [state(), goal.count(), endless.all_inner_texts()])
    box.fill('继续'); new = tell(); check('没有要接着转的目标：他自己打的「继续」照原样说', until(pg, lambda: new() == [['继续', 1, 'owner']] and '继续' in said(pg).last.inner_text().split('\n')), [new(), said(pg).last.inner_text()])
    now(say=[43, 'it', '再核一遍也没差。'], tells={43: broke('AUTH', **goal_at('disarmed'))}); shows = until(pg, lambda: state() == ['停了', '模型的凭据不能用', '目标停着 2/9 轮'])
    check('模型的凭据不能用的：写明，说什么它都做不了，恢复和一直做都不给', shows and [goal.count(), endless.count()] == [0, 0], [state(), goal.count(), endless.count()])
    now(tells={43: broke('SERVER', **goal_at('disarmed'))}); check('模型断了的：写明，恢复目标就接着转', until(pg, lambda: state() == ['停了', '模型断了', '目标停着 2/9 轮'] and goal.count() == 1) and endless.count() == 0, [state(), goal.count(), endless.count()])
    hm, soon, shows = lambda ms: time.strftime('%H:%M', time.gmtime(ms / 1000 + 8 * 3600)), (time.time() + 1800) * 1000, []
    # 清单上写的原因在两档视口里：看得全不全，来源那一块占几行（一行二十），标志离卡片的顶多远
    REASON = "(name) => { const row = [...document.querySelectorAll('.wm-ss-scroll .wm-ss-row')].find((e) => e.querySelector('.wm-ss-name > b').innerText === name), q = row.querySelector('.wm-ss-quiet'), [a, s, m, r] = [q.querySelector('b') ?? q, q, row.querySelector('.wm-session-identity > :is(svg, img)'), row].map((e) => e.getBoundingClientRect()); return [a.right <= s.right + 0.5 && a.bottom <= s.bottom + 0.5, Math.round(q.parentElement.offsetHeight / 20), Math.round(m.top - r.top)] }"
    full, in_full = [], lambda name: full.append([pg.set_viewport_size({'width': w, 'height': h}) or pg.evaluate(REASON, name) for w, h in [(1093, 614), (1366, 768)]])
    for pickup in ({'times': 1, 'at': soon - 3_600_000, 'next': soon}, {'times': 3, 'at': soon - 3_600_000, 'over': True}):
        was = state(); now(tells={43: broke('SERVER', goal={**goal_at('disarmed')['goal'], 'pickup': pickup})}); until(pg, lambda: state() != was); shows.append([re.sub(r'(\d+年)?\d+月\d+日 ', '', ' '.join(state())), next(part for part in ('idle', 'stopped', 'waiting') if '轴承寿命试算' in in_part(pg, part))]); in_full('轴承寿命试算')
    check('那台会自己接着转的：写明几时接、第几次，不算停了；接了几次没成的，写明等他处理，回到「停了」', shows == [[f'等着接回 模型断了，{hm(soon)} 自动接回（第 2 次） 2/9 轮', 'idle'], ['停了 模型断了，自动接了 3 次没成，等你处理 2/9 轮', 'stopped']], shows)
    was = state(); now(tells={43: {'goal': {'state': 'active', 'rounds': 2, 'maxRounds': 9, 'pickup': {'times': 0, 'at': soon - 3_600_000, 'next': soon, 'why': 'rest'}}}}); until(pg, lambda: state() != was)
    check('没事可做、自己歇一会儿的：写「歇着」、几点再看，不写在转、不写断过，不算停了', re.sub(r'(\d+年)?\d+月\d+日 ', '', ' '.join(state())) == f'歇着 目标歇着，{hm(soon)} 再看 2/9 轮' and '轴承寿命试算' in in_part(pg, 'idle'), [state(), in_part(pg, 'idle')])
    # 那台电脑跟着页面的钟刚报过：不然隔久了，写的是「断了」
    renews = lambda ms=None: ctl(ahead=pg.evaluate('Date.now()') - round(time.time() * 1000), heard=True) and [ctl(ahead=0, row=[n, 'claude-code:c1', {'until': ms}]) for n in '甲乙'] and pg.clock.fast_forward(31_000); on_limit = lambda: re.sub(r'(\d+年)?\d+月\d+日 ', '', ' '.join(quiet('合同模板校对')))
    renews(); bare = until(pg, lambda: on_limit() == '停了 额度用完'); ahead_of, behind = [pg.evaluate('Date.now()') + ms for ms in (1_800_000, -7_200_000)]
    renews(ahead_of); later = until(pg, lambda: '恢复' in on_limit()) and on_limit(); in_full('合同模板校对'); renews(behind); past = until(pg, lambda: '已经' in on_limit()) and on_limit(); renews()
    check('停在额度上的：那台说了几点恢复，清单上就接着写几点；过了点的写已经恢复；没说的照旧', bare and [later, past] == [f'停了 额度用完，{hm(ahead_of)} 恢复', f'停了 额度用完，{hm(behind)} 已经恢复'] and until(pg, lambda: on_limit() == '停了 额度用完'), [bare, later, past, on_limit()])
    ctl(tells={43: {'goal': {**goal_at()['goal'], 'pickup': {'times': 1, 'at': soon - 3_600_000}}}}, row=['甲', 43, {'status': 'running'}]); pg.clock.fast_forward(31_000); until(pg, lambda: quiet('轴承寿命试算')[0] == '在干活' and '已自动接回' in quiet('轴承寿命试算')[-1]); in_full('轴承寿命试算'); in_full('备件库存核对')
    check('停下的原因在清单上写得全：放不下来源后面的，自己占一行，再长折成两行，两档都不截断；在干活的照旧只占一行；来源的标志在哪张卡片上都一样高低', len(full) == 5 and all(whole and n > 1 for seen in full[:3] for whole, n, _ in seen) and [n for seen in full[3:] for _, n, _ in seen] == [1] * 4 and len({top for seen in full for *_, top in seen}) == 1, [full, quiet('轴承寿命试算')]); now(tells={43: goal_at('disarmed')})
    shut = [apart.locator('summary').inner_text().split(), apart.locator('li:visible').count()]; apart.locator('summary').click(); mine = lambda: [[' '.join(x.locator('b').all_inner_texts()), x.locator('.wm-ss-quiet').inner_text().split(' · ')[1:]] for x in apart.locator('li:visible').all()]
    shows = [mine(), pg.evaluate(SMALL, '[data-testid=sessions-outside]'), pale_in_both(pg, '[data-testid=sessions-outside]')]; outside.clear()
    with pg.context.expect_page() as tab: apart.locator('li', has_text='吊具年检排期').get_by_role('link', name='在 DSH 打开').click()
    check('没入网、目标没做完的收成一行，点开一个一行：叫什么、目标走到哪；点「在 DSH 打开」直接到那个会话；点得中、两种配色都看得清；不算进页头的数', shut == [['没入网，目标没做完', '2'], 0] and shows == [[['冷却水水质月报', ['它说目标做不下去 2/9 轮']], ['吊具年检排期', ['目标停着 0/9 轮']]], [], []] and until(pg, lambda: [u.split('#')[0] for u in outside] == [cfg['sites']['甲'] + '/']) and '没入网' not in top(pg), [shut, shows, outside, top(pg)])
    tab.value.close(); pg.get_by_test_id('sessions-outside').locator('summary').click(); shut = mine() == []; pg.get_by_test_id('sessions-find').fill('吊具'); check('按名字也找得到它，找的时候自己摊开', shut and until(pg, lambda: mine() == [['吊具年检排期', ['目标停着 0/9 轮']]]) and pg.get_by_test_id('session-row').count() == 0 and not pg.errors, [mine(), pg.errors])
    pg.context.close(); ctl(goal=False, tells={}); outside.clear()

    # —— 停在它自己窗口的弹窗上：算「等你」，写明到哪台、找哪个窗口；只报状态的写明；好几分钟没报的归「断了」 ——
    ctl(mac=20_000); pg = page(cfg['owner']); pg.goto(M + '/'); land(pg); DIALOG = '排班提醒整理'; mine = pg.get_by_test_id('home-talk').filter(has=pg.locator('b', has_text=DIALOG))
    check('停在它自己窗口弹窗上的：全景上就在「要你动手」那张单子里，写明要到哪台上去点', [t.split('\n')[:5] for t in pg.get_by_test_id('home-todo').get_by_test_id('home-talk').all_inner_texts() if DIALOG in t] == [['停着等你', DIALOG, 'Claude Code', '合成 Mac', '它的窗口里弹着一个框，等你到那台上去点']] and branded(mine, 'Claude Code'), pg.get_by_test_id('home-talk').all_inner_texts())
    mine.click(); told, state, gone = pg.get_by_test_id('session-waiting'), pg.get_by_test_id('session-state'), pg.get_by_test_id('session-let-go'); told.wait_for(); small, pale = pg.evaluate(SMALL, '[data-testid=session-window]'), pale_in_both(pg, '[data-testid=session-window]')
    check('点过去：写明到哪台上、找叫什么的哪家窗口，答完自己消失；在这里只看得到状态，不画点不了的按钮；点得中、两种配色都看得清', opened(pg, DIALOG) and told.inner_text().split('\n') == ['它的窗口里弹着一个框，等你到那台上去点 3 小时前', f'到 合成 Mac 上，找叫「{DIALOG}」的 Claude Code 窗口，在里面点。点完，这一条自己消失。'] and state.inner_text() == '合成 Mac' and branded(pg.locator('.wm-ss-head'), 'Claude Code') and bar_says(pg) == ['停着等你'] and pg.get_by_test_id('session-n').count() == 0 and pg.get_by_test_id('session-said').inner_text() == '这是 Claude Code 的会话，在这里只看得到它的状态。要跟它说话，去它自己的窗口里说。' and pg.locator('.wm-ss-acts .ant-btn').all_inner_texts() == ['帮我盯', '钉住', '不用管了'] and small == [] and pale == [], [told.all_inner_texts(), state.inner_text(), pg.get_by_test_id('session-said').all_inner_texts(), small, pale])
    held = until(pg, lambda: DIALOG in in_part(pg, 'waiting') and '图纸归档' in in_part(pg, 'working'))
    gone.click()
    let = until(pg, lambda: DIALOG in in_part(pg, 'stopped') and DIALOG not in in_part(pg, 'waiting'))
    pg.get_by_test_id('sessions-undo').get_by_role('button').click()
    check('清单上在「等你」里；「不用管了」拿走，点错了能撤回', held and let and until(pg, lambda: DIALOG in in_part(pg, 'waiting')), [held, let, parts(pg)])
    ctl(mac=490_000); pg.reload(); until(pg, lambda: pg.get_by_test_id('session-row').count() > 5); quiet = lambda name: card_says(pg, name)
    check('那台八分钟没报：在干活的归「断了」，写明几分钟没报；停在那里等他的，此刻怎样也说不准了，签上一样写断了，还排在「等你」里，写着一件等他定', until(pg, lambda: '图纸归档' in in_part(pg, 'lost')) and '图纸归档' not in in_part(pg, 'working') and quiet('图纸归档') == ['断了', '这台 8 分钟没报了'] and DIALOG in in_part(pg, 'waiting') and quiet(DIALOG) == ['断了', '这台 8 分钟没报了'] and asks(pg, DIALOG) == [['1 件等你定'], '1 件等你定它的窗口里弹着一个框，等你到那台上去点'] and not pg.errors, [parts(pg), quiet('图纸归档'), quiet(DIALOG), asks(pg, DIALOG), pg.errors])
    pg.context.close(); ctl(mac=None)

    # —— 窗口装好不抢光标；按来源筛选 ——
    # 对话组件装好时自己把光标放进输入框：人正在选来源、找会话的，不抢走
    ctl(chats=True, mac=20_000); pg = page(cfg['owner']); boxed = lambda: pg.locator('[data-composer-input]').count() == 1
    cursor = lambda: pg.evaluate("document.activeElement.closest('[data-testid]')?.dataset.testid ?? ''")
    for way, touch, holds in [
        ('下拉开着的，还开着', lambda: pg.get_by_test_id('sessions-machine').click(), lambda: pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').count() == 1 and cursor() == 'sessions-machine'),
        ('正在找会话的，接着打的字还在那一格里', lambda: (pg.get_by_test_id('sessions-find').click(), pg.keyboard.type('比')), lambda: (pg.keyboard.type('价'), pg.get_by_test_id('sessions-find').input_value() == '比价' and cursor() == 'sessions-find')[1]),
        ('刚点了清单上一个的，照旧放进输入框', lambda: row(pg, '夜班交接记录').click(), lambda: until(pg, lambda: pg.evaluate("!!document.activeElement.closest('[data-composer-input]')"))),
    ]:
        free_it = hold(pg, re.compile('/assets/conversation-host-'), lambda r: True); pg.goto(M + '/sessions'); pg.get_by_test_id('session-state').wait_for(); touch(); free_it()
        came_up = until(pg, boxed); pg.wait_for_timeout(600); kept_it = holds()
        check('窗口装好的时候' + way, came_up and kept_it and not pg.errors, [came_up, kept_it, cursor(), pg.errors])
    into_box = lambda: pg.evaluate("!!document.activeElement.closest('[data-composer-input]')"); pg.get_by_test_id('sessions-find').click(); pg.locator('[data-composer-input]').click(); by_mouse = until(pg, into_box); pg.wait_for_timeout(500)
    # 紧挨着窗口、在它外面的一个格子
    pg.evaluate("document.querySelector('[data-testid=session-conversation]').prepend(Object.assign(document.createElement('input'), { id: 'beside' }))"); pg.locator('#beside').focus(); pg.keyboard.press('Tab')
    by_tab = until(pg, lambda: pg.evaluate("document.activeElement.id !== 'beside' && !!document.activeElement.closest('[data-testid=session-conversation]')"), 1_000)
    check('他自己从别的格子点进输入框的，光标留在输入框里；按 Tab 进窗口的，不被弹回去', by_mouse and by_tab and not pg.errors, [by_mouse, by_tab, pg.evaluate('document.activeElement.outerHTML.slice(0, 120)'), pg.errors])
    pg.context.close()

    # 两个来源的会话号相同。先从清单看最近一句，再点开核对各自的正文。
    ctl(chats=True, mac=20_000); pg = page(cfg['owner']); details = []
    pg.on('request', lambda r: '/messages?' in r.url and re.search('session=(codex|pi-web)', r.url) and details.append(r.url))
    pg.goto(M + '/sessions')
    # 等待初次选中原有会话、清单列全，再从已稳定的页面操作来源选择器。
    row(pg, '巡检脚本复核').wait_for()
    pg.get_by_test_id('session-state').wait_for()
    check('DSH 在窗口标题里也有标志和名称', branded(pg.locator('.wm-ss-head'), 'DSH'))
    open_sources(pg); order = src_rows(pg).locator('.wm-harness').all_inner_texts()
    check('来源按固定顺序排：DSH、Claude Code、Codex、Antigravity、Pi Web', order == ['DSH', 'Claude Code', 'Codex', 'Antigravity', 'Pi Web'], order)
    def choose_source(value):
        for name in src_ticked(pg) if src_rows(pg).count() else (open_sources(pg), src_ticked(pg))[1]: src_row(pg, name).click()
        check(value + ' 那一行有标志和完整名称', until(pg, lambda: src_row(pg, value).count() == 1 and branded(src_row(pg, value), value)))
        src_row(pg, value).click()
        check(value + ' 选中后和会话卡片的来源一致', until(pg, lambda: src_ticked(pg) == [value] and src_picked(pg)[0] == value and branded(pg.get_by_test_id('session-row').first, value)))
        open_sources(pg, False)
    for source, name in [('Claude Code', '排班提醒整理'), ('Antigravity', '图纸归档'), ('DSH', '巡检记录整理')]:
        choose_source(source)
        check(source + ' 与新来源共用同一个筛选，原清单仍可见', until(pg, lambda: row(pg, name).count() == 1 and not row(pg, '到货数量复核').count()))
    for source, name, state, question, answer in [
        ('Codex', '巡检脚本复核', '在干活', '漏了哪些巡检点？', '正核对三号泵的采样记录。'),
        ('Pi Web', '到货数量复核', '上一轮中断了', '到货数量和清单一致吗？', '已核对前两箱，数量一致。'),
    ]:
        choose_source(source)
        target = row(pg, name)
        expected = ['巡检脚本复核', '接口文档补全'] if source == 'Codex' else ['到货数量复核']
        names_of_source = lambda: pg.get_by_test_id('session-row').locator('.wm-ss-name b').all_inner_texts()
        check(source + ' 按来源筛选，同来源原有的会话也保留，清单带着最近回复', until(pg, lambda: sorted(names_of_source()) == sorted(expected) and answer in target.inner_text()), names_of_source())
        check(source + ' 点开前不取对话正文', not any('session=' + source.lower().replace(' ', '-') in url for url in details))
        target.click()
        pg.get_by_test_id('session-mute').wait_for()
        check(source + ' 会话标题和清单标志一致', until(pg, lambda: branded(pg.locator('.wm-ss-head'), source)))
        def shows_chat():
            lines = said(pg).all_inner_texts()
            return len(lines) == 2 and question in lines[0] and answer in lines[1] and opened(pg, name) and state in pg.locator('.wm-ss-head').inner_text()
        check(source + ' 状态和双方原话都在，只有查看提示', until(pg, shows_chat)
              and pg.get_by_test_id('session-mute').is_visible() and pg.get_by_test_id('session-mute').inner_text().endswith(f' 的 {source} 里说。')
              and pg.locator('[data-composer-card]:visible').count() == pg.get_by_test_id('session-stop').count() == 0)
        if source == 'Pi Web':
            check('中断前说过进展，正文仍写已停止', until(pg, lambda: turns(pg) == ['已停止']), turns(pg))
    all_sources(pg); open_sources(pg)
    for name in ('Claude Code', 'Codex'): src_row(pg, name).click()
    combo = on_list(pg)
    check('同时选 Claude Code 和 Codex 只列这两种', combo == sorted(['采购比价', '合同模板校对', '排班提醒整理', '巡检脚本复核', '接口文档补全']), combo)
    for name in ('DSH', 'Antigravity'): src_row(pg, name).click()
    four = src_picked(pg)
    check('选了四种：摆两个标志，再写「+2」，四个名称悬停都看得到', four == ['DSH、Claude Code、Codex、Antigravity', '+2', ['dsh', 'claude-code']], four)
    all_sources(pg)
    check('放开来源，别的会话还在', pg.locator('.wm-harness-picked').count() == 0 and row(pg, '巡检记录整理').count() == 1)
    row(pg, '合同模板校对').click()
    head = pg.locator('.wm-ss-head')
    head.locator('h2', has_text='合同模板校对').wait_for()
    for width in (1024, 992):
        pg.set_viewport_size({'width': width, 'height': 700})
        title = title_row(pg)
        check(f'{width} 宽的窗口也能看全 Claude Code，机器和状态不把按钮挤下去',
              branded(head, 'Claude Code') and title['acts'] and title['name'] > 0 and title['state'] <= 40
              and title['high'] <= 82 and head.evaluate('e => e.scrollWidth <= e.clientWidth'), title)
    pg.context.close(); ctl(chats=False, mac=None)

    # 只有未读或等人答的外部会话。接入面板可以刷新清单、复制命令，但不能取正文或执行命令。
    ctl(chats=True, onlyChats=True)
    pg = page(cfg['owner'], 1093, 614, clock=True); pg.context.grant_permissions(['clipboard-read', 'clipboard-write'])
    details, writes = [], []
    pg.on('request', lambda r: '/messages?' in r.url and details.append(r.url))
    pg.on('request', lambda r: r.method == 'POST' and '/api/node-sessions' in r.url and writes.append(r.url))
    pg.goto(M + '/sessions')
    window, opener = pg.get_by_test_id('session-window'), pg.get_by_test_id('sessions-connect')
    row(pg, '巡检脚本复核').wait_for(); pg.clock.fast_forward(31_000); pg.wait_for_timeout(500)
    check('只有外部会话，等人和未读都不自动打开或标成看过', '从左侧选择' in window.inner_text() and details == []
          and pg.get_by_test_id('sessions-unread').count() == pg.get_by_test_id('sessions-waiting').count() == 1 and 'node=' not in pg.url, [window.inner_text(), details])
    opener.click()
    panel, status, commands = pg.get_by_test_id('sessions-connect-panel'), pg.get_by_test_id('sessions-report-status'), pg.locator('.wm-ss-command')
    panel.wait_for()
    def select_node(name):
        panel.locator('.wm-ss-node .ant-select').click()
        pg.locator('.ant-select-item-option-content:visible').filter(has_text=cfg['sites'][name].split('//')[1]).click()
    def refresh_list(): panel.get_by_role('button', name='刷新清单').click()
    def hide_panel():
        pg.locator('.ant-drawer-extra button').click()
        panel.wait_for(state='hidden')
    check('多个节点时先让属主选择，不替人指定上报地址', commands.count() == status.count() == 0)
    select_node('丙')
    check('没配对的节点不生成命令，不能刷新', status.inner_text().count('市场尚未配对') == 4 and not commands.count() and panel.get_by_role('button', name='刷新清单').is_disabled())
    select_node('乙')
    check('接入面板标明 DSH 由节点直接提供，无需勾选', branded(panel.locator('section').first, 'DSH')
          and '无需上报' in panel.inner_text() and panel.get_by_role('checkbox', name='DSH').count() == 0)
    check('外部来源使用相同标志，不把 DSH 加进上报命令', status.locator('[data-harness]').count() == 4
          and all(branded(status.locator('label').filter(has_text=name), name) for name in ['Claude Code', 'Antigravity', 'Codex', 'Pi Web']))
    check('每个节点分开看，四种来源共用状态，默认保留两个生产来源', status.inner_text().count('暂未收到会话') == 4
          and status.get_by_role('checkbox', checked=True).count() == 2 and status.get_by_role('checkbox', name='Claude Code').is_checked()
          and status.get_by_role('checkbox', name='Antigravity (agy)').is_checked() and '已有程序无需改动' in panel.inner_text())
    select_node('甲')
    check('两种新增来源各有一条能读，带上报时间，其余没有', status.inner_text().count('1 个会话 · 1 个可读详情') == 2
          and status.inner_text().count('暂未收到会话') == 2 and status.inner_text().count('上报') == 2, status.inner_text())
    def toggle_source(name): status.get_by_text(name, exact=True).click()
    toggle_source('Codex'); toggle_source('Pi Web')
    option = '--sources "claude-code,antigravity,codex,pi-web"'
    got = copied_by(pg, commands.first.locator('.ant-typography-copy'))
    check('已有上报只复制新增来源所需参数，不改节点、配对、间隔、说话或开窗设置', got == option, got)
    target = cfg['sites']['甲']
    panel.locator('summary').click()
    pair = copied_by(pg, commands.nth(1).locator('.ant-typography-copy'))
    report = copied_by(pg, commands.last.locator('.ant-typography-copy'))
    check('首次接入才展开新电脑命令，复制只要上报权，四种来源用同一个程序',
          pair == f'node cli/a2a.mjs user pair --home "{target}" --scope session.report' and report == f'node cli/a2a.mjs user report --home "{target}" {option} --interval 30', [pair, report])
    panel.get_by_text('已安装版', exact=True).click(); toggle_source('Codex')
    check('已安装版加 Pi Web，原来的两种仍在，提醒先核对版本', commands.last.inner_text().startswith('a2a-net user report') and '--sources "claude-code,antigravity,pi-web"' in commands.last.inner_text() and '--help' in panel.inner_text())
    check('新增来源的参数也是完整清单，提醒未选的来源将被移除', '未选的来源' in panel.inner_text())
    select_node('乙')
    check('切换节点不会把上一节点新增的来源带过去', status.get_by_role('checkbox', checked=True).count() == 2
          and '已有程序无需改动' in panel.inner_text() and '--sources' not in commands.last.inner_text().split(' --interval')[0])
    select_node('甲')
    toggle_source('Pi Web'); toggle_source('Claude Code'); toggle_source('Antigravity (agy)')
    check('明确去掉原有来源才只上报 Pi Web，并提示原清单会变', '--sources "pi-web"' in commands.last.inner_text() and '移除' in panel.inner_text())
    toggle_source('Pi Web')
    check('不选来源就不生成命令', '请至少选择' in panel.inner_text() and not commands.count())
    for source in ['Claude Code', 'Antigravity (agy)', 'Codex']: toggle_source(source)
    panel.locator('summary').click()
    small, pale = pg.evaluate(SMALL, '.wm-ss-connect'), pale_in_both(pg, '.wm-ss-connect')
    check('接入面板在 1093×614 两种主题看得清、点得到、无需横滚',
          small == [] and pale == [] and panel.evaluate('e => e.scrollWidth <= e.clientWidth'), [small[:5], pale[:5]])
    ctl(down='甲'); refresh_list()
    check('断线时不把旧清单当成在线，暂停生成命令，左侧保留上一份摘要', until(pg, lambda: '节点清单读取失败' in status.inner_text())
          and commands.count() == 0 and row(pg, '巡检脚本复核').count() == 1)
    ctl(up='甲'); refresh_list()
    check('节点恢复，手动刷新能拿到新清单，上报选项还在，也没有读取正文或发送消息',
          until(pg, lambda: '可读详情' in status.inner_text()) and 'antigravity,codex"' in commands.first.inner_text() and not details and not writes)
    hide_panel(); row(pg, '巡检脚本复核').click(); said(pg).first.wait_for()
    check('点开后才读这一个，地址带机器和来源', 'machine=' in pg.url and details and all('session=codex' in u for u in details), details)
    ctl(chats=True, duplicate=True); opener.click(); refresh_list(); row(pg, '分厂巡检').wait_for(); hide_panel()
    n = len(details); row(pg, '分厂巡检').click()
    check('同节点同编号也能分开看摘要，详情有歧义时不向节点索取', until(pg, lambda: '另一台的进展' in window.inner_text())
          and '无法确定正文' in window.inner_text() and 'machine=branch' in pg.url and len(details) == n and not said(pg).count())
    row(pg, '到货数量复核').click(); said(pg).first.wait_for()
    ctl(chats=False); opener.click(); refresh_list()
    check('撤回上报，刷新后旧正文和摘要一起收起', until(pg, lambda: status.inner_text().count('暂未收到会话') == 4)
          and '清单里没有这个会话' in window.inner_text() and not said(pg).count() and not pg.get_by_test_id('session-row').count())
    check('接入过程没有脚本错误，也没发出写请求', not writes and not pg.errors, [writes, pg.errors])
    pg.context.close(); ctl(onlyChats=False)

    # 本机本人发话。三种来源同号，分别走原有短码、排队、发送和回读。
    ctl(chats=True, onlyChats=True, native=True, allow=None)
    pg = page(cfg['owner'], clock=True)
    pg.goto(M + '/sessions')
    send_box = pg.locator('[data-composer-input]')
    send_button = pg.locator('[data-composer-card] [aria-label*=发送]:visible')
    prompt = pg.locator('.wm-chat-confirm')
    for harness, name in [('codex', '巡检脚本复核'), ('pi-web', '到货数量复核'), ('claude-code', '出库单复核')]:
        native_id = harness + ':019b67d2-1071-70a6-b254-0123456789ab'
        # 每个来源仅有一条同号合成会话，记录发往当前会话的请求。
        def native_posts(): return [r for r in ctl()['got'] if r['body'].get('id') == native_id]
        row(pg, name).click()
        send_box.wait_for()
        peer = pg.get_by_test_id('session-as-peer')
        if harness == 'claude-code':
            saying_of(pg).wait_for()   # 常用的话那一行出来，上面的才站定
            line, edge = peer.bounding_box(), pg.locator('[data-composer-card]').bounding_box()
            check('走会话之间那条管道的 Claude Code：输入框边上写明它当成别的会话说的；看得清', peer.inner_text() == '它会当成别的会话说的，要拍板的话请到窗口里说。' and abs(line['y'] - edge['y'] - edge['height']) < 40 and pale_in_both(pg, '[data-testid=session-as-peer]') == [], [line, edge])
        else: check(harness + ' 算本人说的，不写那一句', peer.count() == 0)
        msg = name + '，请再核对一遍。'
        count = len(native_posts())
        send_box.fill(msg)
        send_button.wait_for()
        check(harness + ' 出现输入框且没有停止或切换发送方式的按钮',
              send_button.count() == 1 and not pg.get_by_test_id('session-stop').count() and not pg.get_by_test_id('session-how').count(),
              [send_button.count(), pg.get_by_test_id('session-stop').count(), pg.get_by_test_id('session-how').count()])
        send_button.click()
        if harness == 'codex':
            prompt.wait_for()
            check('第一次发话保留文字，显示短码并等待本机确认', 'HKMQ' in prompt.inner_text() and send_box.inner_text().strip() == msg)
            ctl(allow=True)
            pg.clock.fast_forward(3200)
        check(harness + ' 确认后输入框清空', until(pg, lambda: not send_box.inner_text().strip() and not prompt.count()))
        received = native_posts()[count:]
        check(harness + ' 由本人发出，重试沿用请求号且没有送到同号的其他来源',
              bool(received) and len({r['body']['request_id'] for r in received}) == 1 and
              all(r['by'] == 1 and r['body']['speaker']['kind'] == 'owner' and r['body']['text'] == msg for r in received))
        reply = name + '已核对。'
        ctl(say=[native_id, 'it', reply], live=[native_id, {'state': 'idle'}])
        pg.clock.fast_forward(6500)
        check(harness + ' 收到回复并且只显示一次本人的原话',
              until(pg, lambda: reply in said(pg).last.inner_text() and sum(msg in t for t in said(pg).all_inner_texts()) == 1))
        ctl(live=[native_id, None])
    ctl(row=['甲', native_id, {'delivery': None}]); pg.clock.fast_forward(31_000)
    check('那台改成替他在窗口里打字以后，那一句自己收起，照样能说', until(pg, lambda: peer.count() == 0) and send_box.count() == 1)
    check('三种来源发送时没有页面错误', not pg.errors, pg.errors)
    pg.context.close()
    ctl(chats=False, onlyChats=False, allow=None)

    # —— 别的机器报上来的：清单不去取，点开只取一页，取来以前先看得到它最后说的 ——
    ctl(away=True, heard=True); AWAY, WORDS = '装配图校对', '60 张都核完了，第 4 张的孔距和总图差 2 毫米。\n\n先按总图改，还是先问供方？'
    pg = page(cfg['owner'], clock=True); took, silent, first = [], [], pg.get_by_test_id('session-first')
    trail = []; pg.on('request', lambda r: '/messages?' in r.url and re.search('session=(claude|antigravity|codex)', r.url) and (trail if 'limit=100' in r.url else took).append(re.sub('.*%3Ac4&', '', r.url)))   # trail：在后台跟着看它问没问过他的那几次
    pg.route(re.compile(r'/messages\?.*%3Ac4&'), lambda r: r.fulfill(status=504, content_type='application/json', body='{"ok":false,"code":"machine-silent"}') if silent else r.fallback())
    pg.goto(M + '/sessions?s=' + urllib.request.quote(cfg['talk'])); said(pg).first.wait_for(); until(pg, lambda: AWAY in in_part(pg, 'waiting'))
    for _ in range(3): pg.clock.fast_forward(6_000); pg.wait_for_timeout(700)
    check('清单照它带来的最后一句，看得出它在等他回话，写着问的那句；不为分在哪去取别的机器上的；在后台跟着看的，每个一次，它没再动过就不再看', AWAY in in_part(pg, 'waiting') and row(pg, AWAY).locator('.wm-ss-ask').inner_text().startswith('先按总图改，还是先问供方？') and took == [] and until(pg, lambda: len(trail) == 2) and len(set(trail)) == 2, [parts(pg), took, trail])
    release = hold(pg, '**/api/node-sessions/messages?*', lambda r: '%3Ac4&' in r.request.url); row(pg, AWAY).click(); first.wait_for()
    check('点开，还在取：先看得到它最后说的整段话，写明正在取，也写着在这里只能看', first.inner_text().split('\n', 1)[1].strip() == WORDS and '线路慢的话要几秒' in pg.get_by_test_id('conversation-loading').inner_text() and pg.get_by_test_id('session-mute').inner_text() == '这个会话在这里只能看。要说话，去它自己的窗口里说。', pg.get_by_test_id('session-window').inner_text())
    release(); said(pg).first.wait_for(); until(pg, lambda: first.count() == 0); pg.wait_for_timeout(1_500); once = list(took)
    check('取来了就换成过程；只取一页，先要少一点，问的那句在更早的地方，也不自己往前连着取；往前翻的按钮在', once == ['limit=40&chars=2000'] and first.count() == 0 and said(pg).last.inner_text().startswith('60 张都核完了') and pg.locator('[data-chat-history] button').count() == 1, [once, pg.get_by_test_id('session-window').inner_text()[:300]])
    for _ in range(3): pg.clock.fast_forward(16_000); pg.wait_for_timeout(500)
    still = took[1:]; ctl(row=['甲', 'claude-code:c4', {'mtimeMs': time.time() * 1000 + 60_000}]); pg.clock.fast_forward(31_000); pg.wait_for_timeout(700); pg.clock.fast_forward(16_000)
    check('它没再动过就不重取；清单上看得出它又动了，才再取一次，只要新的', still == [] and until(pg, lambda: len(took) == 2) and re.fullmatch(r'limit=20&chars=4000&after=\d+', took[1]) is not None, [still, took])
    silent.append(1); row(pg, '夜班交接记录').click(); said(pg).first.wait_for(); row(pg, AWAY).click(); first.wait_for(); until(pg, lambda: '没应答' in pg.get_by_test_id('session-window').inner_text())
    blank = [WORDS in first.inner_text(), pg.get_by_test_id('conversation-loading').count(), '那台机器没应答，稍后会再试。' in pg.get_by_test_id('session-window').inner_text()]; silent.clear(); pg.clock.fast_forward(16_000)
    check('那台没应答：不留空白，它最后说的还在，写明没应答；过一会儿自己再取，取来就换上', blank == [True, 0, True] and until(pg, lambda: first.count() == 0 and said(pg).last.inner_text().startswith('60 张都核完了')) and not pg.errors, [blank, pg.get_by_test_id('session-window').inner_text()[:300], pg.errors])
    pg.context.close(); ctl(away=False)

    # —— 往别的电脑上开着的窗口里说话：为什么说不了；头一次要他去那台点「允许」；打不进去的、没收到答复的；换个浏览器要重新点 ——
    FAR, LONG_ONE, END = 'claude-code:c4', '第 9 张的标注和总图对不上，' * 200, '就按第二种办法改。'; ctl(away={'mute': 'off'}, say=[FAR, 'it', LONG_ONE + END], live=[FAR, {'state': 'idle'}], heard=True)
    pg = page(cfg['owner'], clock=True); mute, box, out = pg.get_by_test_id('session-mute'), pg.locator('[data-composer-input]'), pg.locator('[data-composer-card] [aria-label*=发送]:visible'); line, unsent, receipt = part('confirm'), part('send-error'), part('receipt'); took = []
    pg.on('request', lambda r: '/messages?' in r.url and '%3Ac4&' in r.url and 'limit=100' not in r.url and took.append(re.sub('.*%3Ac4&', '', r.url))); acts = []; pg.on('request', lambda r: r.method == 'POST' and r.url.endswith('/api/node-sessions/messages') and acts.append(json.loads(r.post_data)['action']))
    pg.goto(M + '/sessions?s=' + urllib.request.quote(FAR)); said(pg).first.wait_for(); whole = until(pg, lambda: END in said(pg).last.inner_text())
    check('先要少一点，长的那几句随后从断的地方接着取全，停在最后一句上', whole and at_end(pg) and took[0] == 'limit=40&chars=2000' and len(took) == 2 and re.fullmatch(r'limit=1&chars=4000&before=\d+&skip=2000', took[1]) is not None, [whole, at_end(pg), took, said(pg).last.inner_text()[-60:]])
    def listed_as(**more): ctl(ahead=pg.evaluate('Date.now()') - round(time.time() * 1000), row=['甲', FAR, more], heard=True); ctl(ahead=0); pg.clock.fast_forward(31_000); pg.wait_for_timeout(500)
    told = [mute.inner_text()]
    for why in ('window', 'exited', 'access', None):  # 窗口关掉了的，清单和对话两处一起变
        was, doing = mute.inner_text(), {'state': 'stopped', 'why': 'exited'} if why == 'exited' else {'state': 'idle', 'why': None}
        ctl(live=[FAR, doing]); listed_as(mute=why, **doing); until(pg, lambda: mute.inner_text() != was); told.append(mute.inner_text())
    check('说不了话的写明为什么、去哪说：没开「替你打字」、不在能代打的窗口里、窗口关掉了、「终端」不收字、那台没说的', told == ['那台电脑上还没打开「替你打字」，在这里只能看。要说话，去它自己的窗口里说。', '它不在能代打的窗口里（Mac 上只认「终端」和 tmux），在这里只能看。要说话，去它自己的窗口里说。', '它没开着。要接着说，到「合成办公室电脑」上重新打开。', '那台 Mac 的「终端」现在不收字，屏幕上可能有个框在等你点，在这里只能看。点过以后一两分钟，这里就又能说了。要说话，去它自己的窗口里说。', '这个会话在这里只能看。要说话，去它自己的窗口里说。'] and out.count() == 0, told)
    listed_as(can=['read', 'say']); until(pg, lambda: out.count() == 1)
    check('那台开了，就能说：输入框和常用的话都在；打进窗口的没有先后可选，也不给「一直做下去」', mute.count() == 0 and saying_of(pg).get_by_role('button').all_inner_texts() == ['按你推荐的做', '接着做', '说说做到哪了、卡在哪', '先别动，等我看完'] and pg.get_by_test_id('session-how').count() == 0 and pg.get_by_test_id('session-stop').count() == 0, pg.get_by_test_id('session-phrases').all_inner_texts())
    into = lambda: [g for g in ctl()['got'] if g['body'].get('id') == FAR]; words = lambda: [g['body']['text'] for g in into()]; ids = lambda n: sorted({g['body']['request_id'] for g in into()[n:]}); left_in = lambda: box.inner_text().strip(); says = lambda text: sum(text in t for t in said(pg).all_inner_texts())
    ONE = '第 9 张就按你说的第二种改。'; n = said(pg).count(); box.fill(ONE); out.click(); line.wait_for(); shows = [' '.join(line.inner_text().split()), left_in(), pg.evaluate(SMALL, '.wm-ss-chat'), pale_in_both(pg, '.wm-ss-chat')]
    check('头一次从这个浏览器对它说：写着短码，请他去那台点「允许」；字还在，点得中、两种配色都看得清', shows == ['第一次从这个浏览器对它说话，要你点一下：那台电脑上弹出了一个框，短码是 HKMQ 就点「允许」，这句自动送进去 不等了', ONE, [], []] and unsent.count() == 0, shows)
    pg.clock.fast_forward(3_100); twice = until(pg, lambda: len(into()) == 2); ctl(allow=True); pg.clock.fast_forward(3_100); sent = until(pg, lambda: left_in() == '' and line.count() == 0)
    check('他点了「允许」，这句自己送进去，问了几次都是同一个编号；窗口里跟着就有，标题上写在干活', twice and sent and words() == [ONE] * 3 and len(ids(0)) == 1 and until(pg, lambda: says(ONE) == 1) and until(pg, lambda: bar_says(pg) == ['在干活']) and unsent.count() == 0, [twice, sent, words(), ids(0), says(ONE), bar_says(pg), unsent.all_inner_texts()])
    key = {c['name']: c for c in pg.context.cookies(M + '/api/node-sessions')}.get('wm_browser') or {}; told_as = {json.dumps([g['by'], g['body']['speaker']['kind'], g['body']['browser']], ensure_ascii=False) for g in into()}; browser = into()[0]['body']['browser']
    check('送去的写明是他本人、从哪个浏览器：编号只在页面脚本读不到的 cookie 里，两边写的不是同一串，页面上都不露出来', [key.get('httpOnly'), key.get('sameSite')] == [True, 'Strict'] and len(told_as) == 1 and [into()[0]['by'], into()[0]['body']['speaker']['kind']] == [1, 'owner'] and browser['id'] != key['value'] and browser['name'].startswith('Chrome · ') and not any(x in pg.content() + pg.evaluate('() => document.cookie + JSON.stringify(localStorage)') for x in (browser['id'], key['value'])), [key.get('httpOnly'), key.get('sameSite'), browser['name'], len(told_as)])
    n = len(took); ctl(say=[FAR, 'it', '第 9 张改好了。'], live=[FAR, {'state': 'idle'}]); pg.clock.fast_forward(6_000)
    check('它答了：几秒里窗口就看得到，只要新的几件；清单还没报上来，标题和清单先照窗口读到的写', until(pg, lambda: '第 9 张改好了。' in said(pg).last.inner_text()) and all('after=' in x for x in took[n:]) and until(pg, lambda: bar_says(pg) == ['空着']) and AWAY not in in_part(pg, 'working') + in_part(pg, 'waiting'), [said(pg).last.inner_text(), took[n:], bar_says(pg), parts(pg)])
    ctl(live=[FAR, {'state': 'working'}]); pg.clock.fast_forward(6_000); busy = until(pg, lambda: bar_says(pg) == ['在干活']) and pg.get_by_test_id('session-how').count() == 0; n = len(into()); acts.clear(); saying_of(pg).get_by_role('button', name='接着做', exact=True).click(); out.click()
    lined = lambda: [' '.join(t.split()) for t in pg.locator('[data-queue-dock] li').all_inner_texts()]
    check('点过一次以后直接送进去；它在忙的没有先后可选，列在输入框上面排着，写明手上这一步完了就看到；是一句话，不当恢复目标', busy and until(pg, lambda: receipt.all_inner_texts() == ['送到了。它在忙，手上这一步完了就看到。']) and lined() == ['接着做 已加入队列'] and says('接着做') == 0 and words()[n:] == ['接着做'] and line.count() == 0 and left_in() == '' and acts == ['steer'], [busy, receipt.all_inner_texts(), lined(), words()[n:], left_in(), acts])
    listed_again = []; pg.on('request', lambda r: '/api/node-sessions?node=' in r.url and listed_again.append(r.url)); HERE = next(n['id'] for n in pg.request.get(M + '/api/node-sessions').json()['nodes'] if n['address'] == cfg['sites']['甲'].split('//')[1])
    # 清单跟着这个窗口又读了几次：半分钟一轮的那种两台都读，跟着读的只读它这一台
    follows = lambda: sum(1 if u.endswith(HERE) else -1 for u in listed_again)
    def often(times):
        quick = 0
        for _ in range(times): was = len(took); pg.clock.fast_forward(2_100); quick += until(pg, lambda: len(took) > was, 1_000); pg.wait_for_timeout(200)
        return quick
    before = len(took); was = follows(); quick = often(4); lists = follows() - was
    check('刚说完的半分钟里，两秒就再读一次；没有新的，清单不跟着每次都重读', quick == 4 and len(took) - before == 4 and all('after=' in x for x in took[before:]) and 1 <= lists <= 3, [quick, took[before:], lists, listed_again])
    pg.reload(); said(pg).first.wait_for(); back = until(pg, lambda: lined() == ['接着做 已加入队列']); quick = often(2); pg.clock.fast_forward(150_000); pg.wait_for_timeout(500)
    check('刷新以后还列着，写着排着，照样读得勤；它一直在忙，过了几分钟也不说没收下', back and quick == 2 and lined() == ['接着做 已加入队列'] and part('missed').count() == 0 and says('接着做') == 0 and left_in() == '', [back, quick, lined(), part('missed').all_inner_texts(), says('接着做'), left_in()])
    ctl(say=[FAR, 'it', '第 10 张也核完了。']); pg.clock.fast_forward(6_000)
    check('它做完那一步看到了：那句在它的记录里，窗口里只有一句', until(pg, lambda: '第 10 张也核完了。' in said(pg).last.inner_text()) and all(x in t.split('\n') for x, t in zip(['接着做', '第 10 张也核完了。'], said(pg).all_inner_texts()[-2:])) and says('接着做') == 1 and until(pg, lambda: pg.locator('[data-queue-dock] li, [data-submission-echo]').count() == 0) and 'wm.unseen' not in pg.evaluate('Object.keys(localStorage)'), [said(pg).all_inner_texts()[-3:], lined()]); ctl(live=[FAR, {'state': 'idle'}])
    pg.clock.fast_forward(6_000); until(pg, lambda: bar_says(pg) == ['空着']); ctl(windows=['lost']); n = len(into()); TWO = '改完把第 4 张也发我。'; box.fill(TWO); out.click(); until(pg, lambda: len(into()) == n + 1); pg.wait_for_timeout(300); waits = left_in(); pg.clock.fast_forward(3_100)
    check('打进去了、答复丢在半路：自己再送一次，同一个编号，那边只有一句', waits == TWO and until(pg, lambda: left_in() == '') and words()[n:] == [TWO] * 2 and len(ids(n)) == 1 and until(pg, lambda: says(TWO) == 1) and unsent.count() == 0, [waits, words()[n:], ids(n), says(TWO), unsent.all_inner_texts()])
    ctl(windows=['silent'] * 3); n = len(into()); THREE = '第 7 张也核一遍。'; box.fill(THREE); out.click()
    for k in (1, 2, 3): until(pg, lambda: len(into()) == n + k); pg.wait_for_timeout(300); k < 3 and pg.clock.fast_forward(3_100)
    lost = [until(pg, lambda: unsent.all_inner_texts() == ['没收到结果，不知道送到没有。先看看会话里有没有这句话；没有就再点一次，同一句不会送两遍。']), left_in(), unsent.all_inner_texts()]
    row(pg, '夜班交接记录').click(); until(pg, lambda: opened(pg, '夜班交接记录')); row(pg, AWAY).click(); until(pg, lambda: opened(pg, AWAY) and out.count() == 1); kept = left_in(); ctl(live=[FAR, {'state': 'idle'}]); pg.clock.fast_forward(16_000); until(pg, lambda: bar_says(pg) == ['空着']); out.click()
    check('一直没应答：送三次就停，写明不知道送到没有，字还在；看了别的会话再回来，字也在，再点还是同一个编号', lost[:2] == [True, THREE] and kept == THREE and until(pg, lambda: left_in() == '') and words()[n:] == [THREE] * 4 and len(ids(n)) == 1 and until(pg, lambda: says(THREE) == 1), [lost, kept, words()[n:], ids(n), says(THREE)])
    ctl(live=[FAR, {'state': 'idle'}]); pg.clock.fast_forward(6_000); rest = until(pg, lambda: bar_says(pg) != ['在干活'])
    for _ in range(4):   # 等到清单刚跟过一次
        was = follows(); pg.clock.fast_forward(2_100)
        if until(pg, lambda: follows() > was, 1_000): break
    was = follows(); ctl(say=[FAR, 'it', '第 7 张对得上。'], live=[FAR, {'state': 'idle'}]); pg.clock.fast_forward(2_100)
    check('来了新的，清单马上跟着读，不等那几秒', until(pg, lambda: follows() > was, 1_000), [was, follows(), listed_again[-6:]]); pg.clock.fast_forward(6_000)
    check('刚对它说过话的，停着也接着读：答复几秒里就看得到，不用等那台下一次报', rest and until(pg, lambda: '第 7 张对得上。' in said(pg).last.inner_text()) and bar_says(pg) == ['空着'], [rest, said(pg).last.inner_text(), bar_says(pg)])
    ctl(live=[FAR, {'state': 'working'}], windows=['gone']); pg.clock.fast_forward(6_000); until(pg, lambda: bar_says(pg) == ['在干活']); GONE = '第 11 张先别改。'; box.fill(GONE); out.click(); queued = until(pg, lambda: lined() == [GONE + ' 已加入队列']); pg.clock.fast_forward(200_000); pg.wait_for_timeout(300)
    ctl(live=[FAR, {'state': 'idle'}]); pg.clock.fast_forward(6_000); until(pg, lambda: bar_says(pg) == ['空着']); early = lined(); pg.clock.fast_forward(62_000); pg.wait_for_timeout(500); pg.clock.fast_forward(16_000); missed = part('missed'); shows = until(pg, lambda: missed.count() == 1) and [missed.locator('span').inner_text(), missed.locator('span').get_attribute('title'), lined(), pg.evaluate(SMALL, '.wm-ss-chat'), pale_in_both(pg, '.wm-ss-chat')]
    check('排着的那句，它歇下来几分钟了记录里还是没有：不再写着排队，写明可能没收下', queued and early == [GONE + ' 已加入队列'] and shows == ['没在它的记录里看到，可能没收下：' + GONE, GONE, [], [], []], [queued, early, shows, lined()])
    missed.get_by_role('button', name='放回输入框').click()
    check('点一下放回输入框，那一行收起，要不要再说由他定', until(pg, lambda: left_in() == GONE) and missed.count() == 0 and len(into()) and words()[-1] == GONE, [left_in(), missed.all_inner_texts(), words()[-1:]]); wipe(pg)
    FOUR, shows = '第 8 张先放着。', []
    for why in ('dialog', 'draft', 'view', 'closed', 'access', 'unsent'):
        # 它空着，市场先当场打，打不进去再照他选的排着：两回那台都这么答。看不出收下没有的，不再送第二回
        ctl(windows=[why] * (1 if why == 'unsent' else 2)); was = unsent.all_inner_texts(); left_in() or box.fill(FOUR); out.click(); until(pg, lambda: unsent.count() == 1 and unsent.all_inner_texts() != was); shows.append([unsent.inner_text(), left_in()])
    check('打不进去的，一样一样写明为什么、去哪弄好；字都还在', shows == [[t, FOUR] for t in ('那个窗口里弹着一道题或者一个框，要先去那边点。这句没有送过去。', '那个窗口里有你打了一半没发的字，先去发掉或删掉。这句没有送过去。', '那个窗口停在别的画面，看不到输入框。这句没有送过去。', '那个会话已经不在它的窗口里了，这句没有送过去。', '那台 Mac 的「终端」现在不收字，屏幕上可能有个框在等你点，这句没有送过去。', '看不出它收下了：可能还停在它的输入框里，也可能没打进去。去那个窗口看一眼。')] and says(FOUR) == 0, shows)
    box.fill('/clear'); out.click(); command = until(pg, lambda: unsent.all_inner_texts() == ['「/」「!」开头的是命令，要去它自己的窗口里打，这句没有送过去。']); box.fill(FOUR); n = len(into()); by_script(pg, '[data-composer-card] [aria-label*=发送]')
    check('命令不替他打；页面脚本点的「发出」不送，写明要他本人亲手点', command and until(pg, lambda: unsent.all_inner_texts() == ['别的电脑上开着的窗口只认市场属主本人亲手点：这句没有送过去。']) and len(into()) == n and left_in() == FOUR and not pg.errors, [command, unsent.all_inner_texts(), words()[n:], left_in(), pg.errors])
    listed_as(state='stopped', why='dialog'); ctl(live=[FAR, {'state': 'stopped', 'why': 'dialog'}]); pg.clock.fast_forward(31_000)
    check('停在它自己窗口弹窗上的，能说话也答不了那一题：照旧写明到哪台上去点', until(pg, lambda: pg.get_by_test_id('session-waiting').count() == 1) and pg.get_by_test_id('session-waiting').inner_text().split('\n')[1] == f'到 合成办公室电脑 上，找叫「{AWAY}」的 Claude Code 窗口，在里面点。点完，这一条自己消失。' and bar_says(pg) == ['停着等你'], [pg.get_by_test_id('session-waiting').all_inner_texts(), bar_says(pg)])
    pg.context.close(); ctl(row=['甲', FAR, {'state': 'idle', 'why': None}], live=[FAR, {'state': 'idle'}], heard=True)
    # 换一个浏览器（没有那块 cookie）：要重新点一次；矮窗口里那一行和输入框都看得见
    pg = page(cfg['owner'], 1093, 614, clock=True); box, out = pg.locator('[data-composer-input]'), pg.locator('[data-composer-card] [aria-label*=发送]:visible'); line, unsent = part('confirm'), part('send-error'); pg.goto(M + '/sessions?s=' + urllib.request.quote(FAR)); said(pg).first.wait_for(); until(pg, lambda: out.count() == 1)
    n = len(into()); box.fill(FOUR); out.click(); line.wait_for(); shown = pg.evaluate("() => [...document.querySelectorAll('.wm-chat-confirm, [data-composer-card]')].every((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight })"); line.get_by_role('button', name='不等了').click()
    gave = until(pg, lambda: line.count() == 0 and unsent.all_inner_texts() == ['没有再等，这句没有送过去，字还在。']); pg.clock.fast_forward(10_000); pg.wait_for_timeout(300); still = [len(into()) - n, left_in()]
    check('换个浏览器要重新点；点「不等了」就不再送，字还在', shown and gave and still == [1, FOUR] and into()[-1]['body']['browser']['id'] != browser['id'], [shown, gave, still, unsent.all_inner_texts()])
    out.click(); line.wait_for(); ctl(allow=False); pg.clock.fast_forward(3_100)
    check('他在那台点了「不允许」：写明，过多久能再试；字还在', until(pg, lambda: unsent.all_inner_texts() == ['这个浏览器在那台电脑上被点了「不允许」，这句没有送过去。十分钟后可以再试一次。']) and line.count() == 0 and left_in() == FOUR and says(FOUR) == 0 and len(ids(n)) == 2 and not pg.errors, [unsent.all_inner_texts(), left_in(), says(FOUR), ids(n), pg.errors])
    ctl(voice=False); out.click(); mute = pg.get_by_test_id('session-mute'); shut = until(pg, lambda: mute.count() == 1 and out.count() == 0) and mute.inner_text(); ctl(voice=True); pg.reload(); until(pg, lambda: out.count() == 1)
    check('那台不认他从这里说的话了：输入框收起，写明去哪说；重新认了又能说，没送成的那句还在', shut == '那台现在不认你从这里说的话，在这里只能看。要说话，去它自己的窗口里说。' and until(pg, lambda: left_in() == FOUR) and mute.count() == 0 and says(FOUR) == 0, [shut, out.count(), left_in(), mute.all_inner_texts()])
    pg.context.close(); ctl(away=False, live=[FAR, None])

    # —— 在干活，也有事等他定：签写它在做什么，几件另写一个小标；清单上照旧排在「等你」里 ——
    BOTH, FOURTH, NINE = '装配图校对', '第 4 张的孔距和总图对不上，按总图改，还是先问供方？建议按总图改。', '九张图今晚就发给班组，还是等第 4 张改完一起发？'; soonest = time.gmtime(time.time() + 56 * 3600); due = f'{soonest.tm_mon}月{soonest.tm_mday}日'
    held_two = [{'what': FOURTH, 'since': (time.time() - 1500) * 1000}, {'what': NINE, 'since': (time.time() - 600) * 1000, 'by': time.strftime('%Y-%m-%d', soonest)}]
    def stands_as(state='working', why=None, **more): ctl(ahead=pg.evaluate('Date.now()') - round(time.time() * 1000), away={'can': ['read', 'say'], 'state': state, **({'why': why} if why else {}), 'mtimeMs': pg.evaluate('Date.now()'), **more}, live=['claude-code:c4', {'state': state, **({'why': why} if why else {})}], heard=True); ctl(ahead=0)
    pg = page(cfg['owner'], clock=True); stands_as(waiting=held_two); pg.goto(M + '/'); land(pg); hers = pg.get_by_test_id('home-todo-item').filter(has=pg.locator('b', has_text=BOTH)); tone = lambda e: [e.get_attribute('data-tone'), e.evaluate('(x) => getComputedStyle(x).backgroundColor')]; summed = lambda: [int(re.search(r'有 (\d+) 件要你动手', pg.get_by_test_id('home-summary').inner_text())[1]), int(pg.get_by_test_id('home-todo-n').inner_text())]
    check('全景：一个会话有两件，就是两条，各写各的，有建议的那件当场能点；都写着它在干活，绿签；有期限的在前，期限只写一遍，只写了哪天的算到那天结束', [t.split('\n') for t in hers.all_inner_texts()] == [['在干活', BOTH, 'Claude Code', '合成办公室电脑', NINE, f'{due} 23:59 前', '去回话'], ['在干活', BOTH, 'Claude Code', '合成办公室电脑', '25 分钟前', FOURTH, '按你推荐的做', '去回话']] and {e.get_attribute('data-tone') for e in hers.locator('.wm-ss-sign').all()} == {'working'} and summed() == [pg.get_by_test_id('home-todo-item').count()] * 2, [hers.all_inner_texts(), summed()])
    hers.first.click(); until(pg, lambda: opened(pg, BOTH) if pg.locator('.wm-ss-head h2').count() else False); said(pg).first.wait_for(); many, strip = pg.locator('.wm-ss-head').get_by_test_id('session-n'), pg.get_by_test_id('session-todo'); held_up = lambda: [t.split('\n')[0] for t in strip.get_by_test_id('session-waiting').all_inner_texts()]
    check('点过去：标题栏是绿的，签写在干活，旁边写着 2 件等你定；两件一张一张摆在下面；清单上那一张也是绿的，还在「等你」里，页头两样都数上它', bar_says(pg) == card_says(pg, BOTH) == ['在干活'] and many.inner_text() == '2 件等你定' and held_up() == [f'{due}前 · {NINE} 10 分钟前', f'{FOURTH} 25 分钟前'] and [tone(pg.locator('.wm-ss-head')), tone(row(pg, BOTH).locator('..'))] == [['working', by_tone['working'][0]]] * 2 and BOTH in in_part(pg, 'waiting') and asks(pg, BOTH) == [['2 件等你定'], f'2 件等你定{due}前 · {NINE}'] and tone(many)[0] == 'waiting', [bar_says(pg), card_says(pg, BOTH), many.all_inner_texts(), held_up(), parts(pg), asks(pg, BOTH)])
    small, pale = pg.evaluate(SMALL, '.wm-main'), pale_in_both(pg, '.wm-main'); many.click(); folded = [strip.is_visible(), many.get_attribute('aria-expanded'), many.inner_text()]; many.click()
    check('点「2 件等你定」收起来，再点又摊开；点得中，两种配色都看得清', folded == [False, 'false', '2 件等你定'] and strip.is_visible() and many.get_attribute('aria-expanded') == 'true' and small == [] and pale == [], [folded, small[:6], pale[:6]])
    # 窗口读到它又动了一步，比清单新：记着等他定的那两件不能跟着没了
    ctl(ahead=pg.evaluate('Date.now()') + 2_000 - round(time.time() * 1000), say=['claude-code:c4', 'it', '第 5 张也对上了。']); ctl(ahead=0); left_it = pg.evaluate("(name) => { window.__gone = 0; new MutationObserver(() => { window.__gone += ![...document.querySelectorAll('[data-testid=sessions-waiting] [data-testid=session-row] b')].some((e) => e.textContent === name) }).observe(document.querySelector('.wm-ss-scroll'), { childList: true, subtree: true, characterData: true }) }", BOTH); pg.clock.fast_forward(6_000)
    check('窗口先读到它又动了：那两件还在，那一行没有离开过「等你」', until(pg, lambda: '第 5 张也对上了。' in said(pg).last.inner_text()) and many.all_inner_texts() == ['2 件等你定'] and len(held_up()) == 2 and pg.evaluate('window.__gone') == 0 and bar_says(pg) == ['在干活'], [said(pg).last.inner_text(), many.all_inner_texts(), pg.evaluate('window.__gone'), bar_says(pg)])
    SEVENTH = '第 7 张的公差按哪一版？'; which = lambda: [next((x for x in (NINE, FOURTH, SEVENTH) if x in t), t) for t in held_up()]; stands_as(waiting=[*held_two, {'what': SEVENTH, 'since': pg.evaluate('Date.now()') - 60_000}]); pg.clock.fast_forward(31_000); laid = until(pg, lambda: many.all_inner_texts() == ['3 件等你定']) and which()
    pg.goto(M + '/'); land(pg); on_home = [next(x for x in (NINE, FOURTH, SEVENTH) if x in t) for t in hers.all_inner_texts()]; hers.first.click(); said(pg).first.wait_for()
    check('开着的时候又挂来一件：接在最下面，摆出来的不挪；全景上三件都露着，有期限的在前、其余新挂的在前，重新打开也这么排', laid == [NINE, FOURTH, SEVENTH] and on_home == [NINE, SEVENTH, FOURTH] and until(pg, lambda: which() == [NINE, SEVENTH, FOURTH]), [laid, on_home, held_up()])
    stands_as(waiting=held_two[:1]); pg.clock.fast_forward(31_000); one = until(pg, lambda: many.all_inner_texts() == ['1 件等你定']) and held_up(); stands_as(waiting=[]); pg.clock.fast_forward(31_000)
    check('定了一件，写 1 件；都定了，小标和那几张收起，回到「在干活」，签一直没变', len(one) == 1 and one[0].startswith(FOURTH) and until(pg, lambda: many.count() == strip.count() == 0 and BOTH in in_part(pg, 'working')) and BOTH not in in_part(pg, 'waiting') and bar_says(pg) == ['在干活'], [one, many.all_inner_texts(), parts(pg), bar_says(pg)])
    stands_as('stopped', 'dialog', waiting=[{'what': '第 1 题：第 4 张按哪一版改？ 选项：1. 总图（推荐）：孔距不动；2. 供方的图：要重下料。去它在 Mac 上的窗口里点。', 'since': pg.evaluate('Date.now()') - 60_000}]); pg.clock.fast_forward(31_000)
    check('它停在一道题上：签换成橙的「停着等你」，只有这一件就不另数，题目和选项摆在下面', until(pg, lambda: bar_says(pg) == ['停着等你']) and tone(pg.locator('.wm-ss-head')) == ['waiting', by_tone['waiting'][0]] and many.count() == 0 and strip.inner_text().split('\n')[0].startswith('第 1 题：第 4 张按哪一版改？') and strip.get_by_test_id('todo-options').locator('li').count() == 2 and card_says(pg, BOTH) == ['停着等你'] and not pg.errors, [bar_says(pg), many.all_inner_texts(), strip.all_inner_texts(), card_says(pg, BOTH), pg.errors])
    pg.context.close()
    # 名字很长、三件等他的，笔记本屏幕也摆得下
    LENGTHY = '八张装配图和总图逐张核对，孔距、倒角、公差都对一遍，对不上的列出来'
    for w, h, most in [(1366, 768, 62), (1093, 614, 74)]:   # 窄的那档小标在第二行，高 11 像素；省出来的地方给名字
        pg = page(cfg['owner'], w, h); stands_as(name=LENGTHY, waiting=[*held_two, {'what': '第 7 张的公差按哪一版？', 'since': (time.time() - 300) * 1000}]); pg.goto(M + '/sessions?s=' + urllib.request.quote('claude-code:c4')); said(pg).first.wait_for(); pg.wait_for_timeout(300); bar, room = title_row(pg), pg.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return [Math.round(r('[data-composer-seat]').top - r('.wm-ss-chat').top), r('[data-testid=session-phrases]').bottom <= innerHeight, Math.round(r('.wm-ss-head [data-testid=session-n]').height)] }"); small, pale = pg.evaluate(SMALL, '[data-testid=session-window]'), pale_in_both(pg, '[data-testid=session-window]')
        check(f'{w}×{h}：名字很长、又有三件等他的：名字只占一行，小标写全，按钮在它右边；三件自己滚，对话至少还露着三行，输入框和常用的话都看得见', bar['full'] == LENGTHY and (bar['cut'] or w > 1093) and bar['name'] >= 100 and bar['acts'] and bar['high'] <= most and room[0] >= 60 and room[1:] == [True, 32] and pg.locator('.wm-ss-head').get_by_test_id('session-n').inner_text() == '3 件等你定' and small == [] and pale == [], [bar, room, small[:6], pale[:6]]); pg.context.close()
    # 别家报上来、只能看的：停了好些天的不占红的；中断的算歇着；点开就写着去哪台的哪一个里说
    pg = page(cfg['owner'], clock=True); LEDGER = '量具台账整理'; stands_as('stopped', 'error', name=LEDGER, harness='pi-web', can=['read'], mtimeMs=(time.time() - 56 * 86400) * 1000, said={'text': '第 3 号卡尺的校准日期没找到。', 'at': (time.time() - 56 * 86400) * 1000}); pg.goto(M + '/sessions?s=' + urllib.request.quote(cfg['talk'])); said(pg).first.wait_for(); until(pg, lambda: LEDGER in in_part(pg, 'old'))
    faint = [in_part(pg, 'old').count(LEDGER), in_part(pg, 'stopped').count(LEDGER), re.search(r'(\d+) 个停了', top(pg))[1]]
    pg.get_by_test_id('sessions-old').locator('summary').click(); faint += [row(pg, LEDGER).locator('..').get_attribute('data-tone'), card_says(pg, LEDGER), row(pg, LEDGER).locator('.wm-ss-quiet').inner_text()]
    check('停了 56 天的在「三天没动的」里，照旧写停了、为什么，不上红，页头也不数它', faint == [1, 0, '1', 'plain', ['停了', '出错'], '出错 · 合成办公室电脑'] and branded(row(pg, LEDGER), 'Pi Web'), [faint, top(pg)])
    release = hold(pg, '**/api/node-sessions/messages?*', lambda r: '%3Ac4&' in r.request.url); row(pg, LEDGER).click(); pg.get_by_test_id('conversation-loading').wait_for(); note = [pg.get_by_test_id('session-mute').inner_text(), pg.locator('[data-composer-card]:visible').count(), pg.get_by_test_id('session-phrases').count()]; release(); said(pg).first.wait_for()
    check('点开还在取，就写着在这里只能看、去哪台的哪一个里说；没有输入框，也没有常用的话，取来了还是这样', note == ['Pi Web 的会话在这里只能看。要说话，去 合成办公室电脑 的 Pi Web 里说。', 0, 0] and [pg.get_by_test_id('session-mute').inner_text(), pg.locator('[data-composer-card]:visible').count(), pg.get_by_test_id('session-phrases').count()] == note, [note, pg.get_by_test_id('session-mute').all_inner_texts()])
    stands_as('stopped', 'interrupted', name=LEDGER, harness='codex', can=['read']); pg.clock.fast_forward(31_000)
    check('一轮中断了的，算歇着：在「空着」里，写明上一轮中断了，不上红', until(pg, lambda: LEDGER in in_part(pg, 'idle')) and card_says(pg, LEDGER) == ['空着', '上一轮中断了'] and row(pg, LEDGER).locator('..').get_attribute('data-tone') == 'plain' and not pg.errors, [parts(pg), pg.errors])
    pg.context.close(); ctl(away=False, live=['claude-code:c4', None])

    # —— 智能体替他拟好的话：放在输入框里，他看过、点一次「发出」才算数 ——
    ctl(bench=True, row=['甲', 40, {'waiting': []}])
    def agent(who, tool, **args): return ctl(agent=[who, 'session_draft_' + tool, args])['did']
    def put(text, who=0): return agent(who, 'put', node=cfg['sites']['甲'], session=cfg['bench'], text=text)['id']
    fate = lambda who=0: [d['state'] for d in agent(who, 'list')['drafts']]   # 新放的在前
    reached = lambda: [[g['body']['text'], g['by']] for g in ctl()['got'] if g['path'].endswith('/prompt') and g['body']['id'] == cfg['bench']]
    FIRST = '按这张表发给班组：\n\n\t三号泵单独标红 ⚠️，下周一开始。'; put(FIRST)
    pg = page(cfg['owner'], clock=True); box, out = pg.locator('[data-composer-input]'), pg.locator('[data-composer-card] [aria-label*=发送]:visible')
    draft, gone, inbox = part('draft'), part('draft-note'), lambda: '\n'.join(x.strip('\n\u200b') for x in box.locator('p').all_inner_texts())
    row_of = lambda: row(pg, '润滑周期表').inner_text().split('\n')[-1]; line = lambda: [x for x in draft.inner_text().split('\n') if x] if draft.count() else []
    def tick(): pg.clock.fast_forward(16_000); pg.wait_for_timeout(400)   # 草稿 15 秒问一次
    pg.goto(M + '/sessions')
    check('有草稿等他发的会话进「等你」，进来先开它；输入框空着就已经放好，写明是谁拟的；节点一句都没收到', until(pg, lambda: inbox() == FIRST) and opened(pg, '润滑周期表') and line() == ['synthetic-planner 替你拟的，可以改', '不用'] and in_part(pg, 'waiting') == ['润滑周期表'] and row_of() == '1 件等你定synthetic-planner 替你拟了一句，等你发' and bar_says(pg) == ['空着'] and '1 个在等你' in top(pg) and reached() == [], [inbox(), line(), parts(pg), top(pg)])
    out.click()
    check('点一次「发出」：一字不差，按他本人说的送到；智能体查得到发了、没改过、算他本人说的；那一行收起，清单上也不再等他', until(pg, lambda: reached() == [[FIRST, 1]]) and until(pg, lambda: inbox() == '' and draft.count() == 0 and in_part(pg, 'waiting') == []) and [[d['state'], d['changed'], d['own']] for d in agent(0, 'list')['drafts'][:1]] == [['sent', False, True]] and who_last(pg).inner_text() == me + '（本人）', [reached(), inbox(), line(), parts(pg)])
    ctl(say=[44, 'it', '发给班组了。']); put('先发早班。'); put('夜班的也发一份。', 1); tick()
    check('开着的时候又来两份：框里空着，放进先来的那份，写明还有几份', until(pg, lambda: inbox() == '先发早班。') and line() == ['synthetic-planner 替你拟的，可以改', '不用', '还有 1 份'], [inbox(), line()])
    out.dblclick(); pg.wait_for_timeout(1200)
    check('双击「发出」：只发出这一份，下一份摆在旁边等他点，不自己跳进框里', reached()[1:] == [['先发早班。', 1]] and inbox() == '' and line() == ['synthetic-keeper 替你拟了一句：夜班的也发一份。', '放进输入框', '不用'] and fate(1) == ['waiting'], [reached(), inbox(), line()])
    draft.get_by_role('button', name='放进输入框').click(); placed = inbox(); box.press_sequentially('早上八点前。'); draft.get_by_role('button', name='不用').click(); undone = pg.get_by_test_id('undo-last'); undone.wait_for()
    check('点「放进输入框」就放进去；点「不用」就整句拿走，改过的也一样，智能体查得到', placed == '夜班的也发一份。' and until(pg, lambda: inbox() == '' and draft.count() == 0) and fate(1) == ['dropped'] and in_part(pg, 'waiting') == [], [placed, inbox(), line(), fate(1)])
    undone.click()
    check('点错了，「撤回」照改过的样子回来', until(pg, lambda: inbox() == '夜班的也发一份。早上八点前。' and line()[:2] == ['synthetic-keeper 替你拟的，可以改', '不用']) and fate(1) == ['waiting'], [inbox(), line(), fate(1)])
    agent(1, 'withdraw', draft=agent(1, 'list')['drafts'][0]['id']); tick()
    check('智能体收回了，他改过：他的字留着，说一声', until(pg, lambda: gone.all_inner_texts() == ['synthetic-keeper 拟的那句收回了，或者已经发过了；你改过的字还留着']) and inbox() == '夜班的也发一份。早上八点前。' and draft.count() == 0, [inbox(), gone.all_inner_texts(), line()])
    wipe(pg); pg.locator('.wm-ss-head h2').click(); taken = put('夜班的换成这一句。', 1); tick(); placed = inbox(); agent(1, 'withdraw', draft=taken); tick()
    check('他没动过：从框里拿走，也说一声', placed == '夜班的换成这一句。' and until(pg, lambda: inbox() == '') and gone.all_inner_texts() == ['synthetic-keeper 拟的那句收回了，或者已经发过了'] and draft.count() == 0, [placed, inbox(), gone.all_inner_texts(), line()])
    box.fill('先看三号泵。'); LAST = '再看备件够不够，' * 60; last = put(LAST); tick()
    check('框里有他自己打的字：不动它，草稿摆在旁边，只露开头一行，悬停看全文', inbox() == '先看三号泵。' and line()[1:] == ['放进输入框', '不用'] and draft.locator('span').first.get_attribute('title') == LAST and draft.bounding_box()['height'] <= 40, [inbox(), line(), draft.bounding_box()])
    draft.get_by_role('button', name='放进输入框').click(); both = inbox(); agent(0, 'withdraw', draft=last); out.click()
    check('点了才接在他的话后面。刚要发、智能体收回了：这一下没发，写明原因，字还在', both == '先看三号泵。\n' + LAST and until(pg, lambda: part('send-error').all_inner_texts() == ['这一份刚被收回，或者已经办了、过期了，这一下没有发出去。字还在，要发就再点一次。']) and inbox() == both and draft.count() == 0 and len(reached()) == 2, [both[:30], part('send-error').all_inner_texts(), len(reached())])
    out.click(); until(pg, lambda: len(reached()) == 3 and inbox() == '')
    check('再点一次：当他自己的话发出去', reached()[2] == [both, 1] and part('send-error').count() == 0, [reached()[2:], part('send-error').all_inner_texts()]); ctl(say=[44, 'it', '都看过了。'])
    # 换到别的会话再回来：官方输入框把没发的字存在浏览器里，草稿跟着算清楚
    away = lambda: (row(pg, '夜班交接记录').click(), until(pg, lambda: opened(pg, '夜班交接记录') and said(pg).count() > 0)); home = lambda: (row(pg, '润滑周期表').click(), until(pg, lambda: opened(pg, '润滑周期表') and said(pg).count() > 0), pg.wait_for_timeout(400))
    fifth = put('把润滑周期写进台账。'); tick(); placed = inbox(); away(); agent(0, 'withdraw', draft=fifth); tick(); home()
    check('放好了没动过、换去看别的会话，这时智能体收回了：回来框里是空的，不留一句冒充他打的', placed == '把润滑周期写进台账。' and inbox() == '' and draft.count() == 0, [placed, inbox(), line()])
    sixth = put('把润滑周期写进台账。'); tick(); box.press_sequentially('写清楚是谁核的。'); away(); home(); kept = [inbox(), line()]
    pg.reload(); until(pg, lambda: inbox() != '' and len(line()) > 1); again = [inbox(), line()]
    check('他改过的：换个会话回来、刷新以后都还在，还写着是谁拟的', kept == again == ['把润滑周期写进台账。写清楚是谁核的。', ['synthetic-planner 替你拟的，可以改', '不用']], [kept, again])
    out.click(); until(pg, lambda: len(reached()) == 4)
    check('改过再发：送到的是改过的，智能体查得到他改过', reached()[3] == [kept[0], 1] and [agent(0, 'list')['drafts'][0][k] for k in ('id', 'state', 'changed', 'own')] == [sixth, 'sent', True, True], [reached()[3:], agent(0, 'list')['drafts'][0]]); ctl(say=[44, 'it', '写好了。'])
    until(pg, lambda: inbox() == ''); box.click(); early = put('二号泵的也先不写。'); tick()
    check('他点进了空着的输入框、正要打字：不往里塞，摆在旁边', inbox() == '' and line()[1:] == ['放进输入框', '不用'], [inbox(), line()]); agent(0, 'withdraw', draft=early); tick()
    # 中文输入法：拼到一半的字，这时候塞进去会把他冲掉
    ime = pg.context.new_cdp_session(pg); ime.send('Input.imeSetComposition', {'text': 'san', 'selectionStart': 3, 'selectionEnd': 3}); seventh = put('三号泵的先不写。'); tick(); half = [inbox(), line()[1:]]; ime.send('Input.insertText', {'text': '三'})
    check('输入法拼到一半：也不往里塞，拼完的字照样进框', half == ['san', ['放进输入框', '不用']] and until(pg, lambda: inbox() == '三') and line()[1:] == ['放进输入框', '不用'], [half, inbox(), line()])
    agent(0, 'withdraw', draft=seventh)
    check('这一段也没有脚本错误', not pg.errors, pg.errors); pg.context.close(); ctl(bench=False); ctl(row=['甲', 40, {'waiting': ask}])

    # —— 它自己写的「当前任务」：摆在窗口最上面，话里收成一行；要改，就对它说一句 ——
    ctl(bench=True, row=['甲', 40, {'waiting': []}]); BODY = '\n\n---\n\n五台排好了，三台等温度。'
    # 头一行要长到 CI 上窄一半的字也放不下
    WHAT = '八台泵的润滑周期排成一张表，每台写明周期、用油和谁去做，班组照着就能干，月底以前贴到值班室墙上，下个月起照这张走；换过油的当天在表上记一笔，写清楚换了多少、是谁换的，记漏了的第二天早上补上，月底再和仓库领油的单子对一遍，对不上的当天就问清楚。'
    TASK = '【当前任务】  \n做成什么样：' + WHAT.replace('每台', '**每台**') + '  \n做到哪：五台排好，三台缺轴承温度。  \n下一步：温度一到就补这三台，<b>再</b>核一遍。  \n能动什么：能改这张表；停机时间要你点头。'
    pg = page(cfg['owner'], clock=True); box, out = pg.locator('[data-composer-input]'), pg.locator('[data-composer-card] [aria-label*=发送]:visible'); block, did = pg.get_by_test_id('session-task'), len(reached())
    tap = lambda name: pg.get_by_test_id('session-task-' + name).click()
    has = lambda name: pg.get_by_test_id('session-task-' + name).count() == 1
    top_lines = lambda: [[re.sub(r'\s+', '', x) for x in d.locator('b, span:not(button span)').all_inner_texts()] for d in block.locator(':scope > div > div').all()] if block.count() else []
    answers = lambda: [x for x in said(pg).last.inner_text().split('\n') if x]
    one_line = lambda: pg.evaluate("() => [...document.querySelectorAll('.wm-ss-task > div > div > span')].map((e) => [e.clientHeight < 30, e.scrollWidth > e.clientWidth])")
    pg.goto(M + '/sessions'); row(pg, '润滑周期表').click(); until(pg, lambda: opened(pg, '润滑周期表') and said(pg).count() > 0); pg.wait_for_timeout(400)
    check('没写过「当前任务」的会话：什么都不多，标题下面就是对话', block.count() == 0 and pg.evaluate("document.querySelector('.wm-ss-head').nextElementSibling.dataset.testid") == 'session-conversation')
    ctl(say=[44, 'it', TASK + BODY]); pg.clock.fast_forward(16_000); block.wait_for(); pg.wait_for_timeout(300)
    check('它写了：四行摆在标题下面，一件一行，加粗的记号去掉、尖括号照字面写；对话还停在最后', top_lines() == [['做成什么样', WHAT], ['做到哪', '五台排好，三台缺轴承温度。'], ['下一步', '温度一到就补这三台，<b>再</b>核一遍。'], ['能动什么', '能改这张表；停机时间要你点头。']]
        and block.locator('b b, span b').count() == 0 and pg.evaluate("document.querySelector('.wm-ss-head').nextElementSibling.dataset.testid") == 'session-task' and at_end(pg), [top_lines(), at_end(pg)])
    # 回复下面的时刻要等那一轮画完才有，在那以前最后一个还是上一句的
    wrote, under = lambda: block.get_by_test_id('session-task-at').inner_text(), lambda: pg.locator('.wm-ss-chat [data-clock]').last.inner_text().strip()
    check('写着几点写的，和它那条回复下面的一样', until(pg, lambda: wrote() == under() + ' 写的') and re.search(r'\d\d:\d\d$', under()) is not None, [wrote(), under()])
    check('话里的那几行收成一行，跟着的分隔线也不留；清单上那一句是它说的正文', answers()[:2] == ['写了当前任务', '五台排好了，三台等温度。'] and said(pg).last.locator('hr').count() == 0 and until(pg, lambda: row(pg, '润滑周期表').inner_text().endswith('五台排好了，三台等温度。')), [answers(), row(pg, '润滑周期表').inner_text()])
    said(pg).last.get_by_text('写了当前任务').click()
    check('点开还是它当时写的那几行，加粗的记号去掉', '做成什么样：' + WHAT in answers() and '下一步：温度一到就补这三台，<b>再</b>核一遍。' in answers() and '做到哪：五台排好，三台缺轴承温度。' in answers(), answers())
    said(pg).last.get_by_text('写了当前任务').click(); was = one_line(); tap('full'); pg.wait_for_timeout(100); full = one_line(); tap('full'); pg.wait_for_timeout(100)
    check('放不下的截断；点「看全」折行写全，点「收短」又是一件一行', was == [[True, True], [True, False], [True, False], [True, False]] and full[0] == [False, False] and one_line() == was, [was, full, one_line()])
    EDIT = '把当前任务改成：\n做成什么样：' + WHAT + '\n做到哪：五台排好，三台缺轴承温度。\n下一步：温度一到就补这三台，<b>再</b>核一遍。\n能动什么：能改这张表；停机时间要你点头。'
    tap('edit'); first = inbox(); pg.get_by_role('button', name='接着做', exact=True).click(); swapped = inbox(); tap('edit'); pg.wait_for_timeout(300)
    check('点「改」：四行放进输入框，还没发；没动过就点别的，换成别的，不接在后面', first == EDIT and swapped == '接着做' and inbox() == EDIT and len(reached()) == did, [first, swapped, len(reached())])
    box.press('ControlOrMeta+End'); box.press_sequentially('三号泵先停。'); out.click()
    check('他改完点「发出」：按他本人的话送到', until(pg, lambda: len(reached()) == did + 1) and reached()[-1] == [EDIT + '三号泵先停。', 1] and who_last(pg).inner_text() == me + '（本人）', reached()[did:])
    ctl(say=[44, 'it', TASK.replace('五台排好，三台缺轴承温度', '三号泵停了，其余照旧') + '\n建议改成：先发**五台**，缺温度的三台下周一补发。' + BODY]); pg.clock.fast_forward(16_000)
    check('它照着改了：上面换成新的四行，写着它建议改成的那一句', until(pg, lambda: top_lines()[1:2] == [['做到哪', '三号泵停了，其余照旧。']]) and top_lines()[4:] == [['建议改成', '先发五台，缺温度的三台下周一补发。']] and block.count() == 1, top_lines())
    tap('fold'); short = top_lines(); pg.reload(); block.wait_for(); pg.wait_for_timeout(300)
    check('收起来只露「下一步」和它建议改成的；刷新以后还是收着', short == top_lines() == [['下一步', '温度一到就补这三台，<b>再</b>核一遍。'], ['建议改成', '先发五台，缺温度的三台下周一补发。']] and has('open') and not has('edit') and has('at') and json.loads(pg.evaluate("localStorage.getItem('wm.sessions')"))['fold'] is True, [short, top_lines()])
    tap('offer'); put_in = inbox(); sent = len(reached()); out.click()
    check('点「就按这个」：那一句放进输入框，还没发；点「发出」才送到', put_in == '把当前任务改成：先发五台，缺温度的三台下周一补发。' and sent == did + 1 and until(pg, lambda: len(reached()) == did + 2) and reached()[-1] == [put_in, 1], [put_in, reached()[did:]])
    check('他回过话了，那条建议就不再提，四行还在', until(pg, lambda: top_lines() == [['下一步', '温度一到就补这三台，<b>再</b>核一遍。']]), top_lines())
    tap('open'); pg.wait_for_timeout(100); check('点「展开」：四行都写全，不用再点一次', len(top_lines()) == 4 and one_line()[0] == [False, False] and has('fold'), [top_lines(), one_line()])
    MARK = TASK.replace('五台', '九台'); ctl(say=[44, 'it', '以后照这个写：\n\n```\n' + MARK + '\n```\n\n```json\n{"台数": 9}\n```']); ctl(say=[44, 'they', MARK, 'a2a-relay']); ctl(say=[44, 'it', '记下了。']); pg.clock.fast_forward(16_000); until(pg, lambda: '记下了。' in answers())
    check('写在代码框里的、别人发给它的，都不算它的四行：上面不换，话里照原样写着', top_lines()[1] == ['做到哪', '三号泵停了，其余照旧。'] and said(pg).locator('pre', has_text='做到哪：九台排好').count() == 1 and pg.locator('[data-chat-flow-kind=user]', has_text='做到哪：九台排好').count() == 1 and pg.get_by_test_id('seat-conversation-task').count() == 2, [top_lines(), said(pg).last.inner_text()])
    inks = lambda: said(pg).locator('pre', has_text='"台数": 9').locator('span[style*="--shiki-token"]').evaluate_all('(x) => [...new Set(x.map((e) => getComputedStyle(e).color))]')
    check('写明了是哪种语言的代码照样分颜色', until(pg, lambda: len(inks()) >= 2), inks())
    ctl(say=[44, 'it', '【当前任务】\n做成什么样：八台泵排成一张表\n做到哪：五台\n下一步：补三台\n能动什么：这张表']); ctl(row=['甲', 44, {'can': ['read']}]); pg.goto(M + '/sessions'); row(pg, '润滑周期表').click(); block.wait_for(); pg.wait_for_timeout(300)
    check('只能看的会话：四行照样看得到，没有「改」；都放得下的，没有「看全」', top_lines()[1] == ['做到哪', '五台'] and len(top_lines()) == 4 and has('fold') and not has('edit') and not has('full') and pg.get_by_test_id('session-mute').count() == 1, top_lines())
    check('这一段也没有脚本错误', not pg.errors, pg.errors); pg.context.close(); ctl(row=['甲', 44, {'can': None}]); ctl(bench=False); ctl(row=['甲', 40, {'waiting': ask}])

    # —— 它说完了，最后几句在问他：进「等你」，写着问的哪句；没有要他看的收成一行 ——
    def later(ms): ctl(ahead=later.base + ms); pg.clock.fast_forward(ms - later.was); later.was = ms   # 页面和节点的钟一起走到开头以后这么久
    later.base, later.was = -600_000, 0   # 从十分钟以前走起：走完了也不超过此刻，后面几段接着用这几个会话
    ctl(ahead=later.base, bench=True, row=['甲', 40, {'waiting': []}]); pg = page(cfg['owner'], clock=later.base / 1000); box, out = pg.locator('[data-composer-input]'), pg.locator('[data-composer-card] [aria-label*=发送]:visible'); did = len(reached())
    waits, look_again = lambda: in_part(pg, 'waiting'), lambda: (later(later.was + 31_000), pg.wait_for_timeout(300)); lines_of = lambda name: row(pg, name).inner_text().split('\n')
    do = lambda name: pg.locator('li', has=pg.locator('b', has_text=re.compile(f'^{name}$'))).get_by_test_id('session-row-do').get_by_role('button')
    pg.goto(M + '/sessions'); said(pg).first.wait_for(); row(pg, '工单归档').click(); before = waits()
    ctl(say=[104, 'they', '把供应商名录对一下。', 'user']); ctl(say=[104, 'it', '对完了，有两家半年没供过货。\n\n要不要先从名录里拿掉？\n\n依据是上半年的到货单。']); look_again()
    check('它说完了、在问他要不要：进「等你」，写着问的那一句；问得太短的后面带上它前面说的；页头也数上', before == [] and until(pg, lambda: waits() == ['供应商名录整理'] and lines_of('供应商名录整理')[-2:] == [near('乙'), '要不要先从名录里拿掉？前面说的是：对完了，有两家半年没供过货。'] and '1 个在等你' in top(pg)), [before, parts(pg), lines_of('供应商名录整理'), top(pg)])
    ctl(say=[104, 'they', '[A2A direct] (task direct-3) 已验证来源 仓库组 from "仓库助理" (routed to 巡检队) sent:\n\n又来了一家报价。', 'a2a-relay']); ctl(say=[104, 'it', '收到，报价存好了。'])
    # 盯着清单：读到新的以后、看清它停在哪以前，那一行有没有离开过「等你」
    pg.evaluate("(name) => { window.__left = 0; new MutationObserver(() => { const b = [...document.querySelectorAll('[data-testid=sessions-waiting] [data-testid=session-row] b')]; window.__left += !b.some((e) => e.textContent === name) }).observe(document.querySelector('.wm-ss-scroll'), { childList: true, subtree: true, characterData: true }) }", '供应商名录整理')
    was = seen(104); look_again(); again = until(pg, lambda: seen(104) > was); pg.wait_for_timeout(500)
    check('他还没回，别的智能体插进来说了一句、它答了：那句照旧在等他，那一行不先跳走再跳回来；它手上没事了写「空着」，等他定的几件另用小标写着', again and pg.evaluate('window.__left') == 0 and waits() == ['供应商名录整理'] and lines_of('供应商名录整理')[1] == '空着' and lines_of('供应商名录整理')[-1] == '1 件等你定要不要先从名录里拿掉？前面说的是：对完了，有两家半年没供过货。', [parts(pg), lines_of('供应商名录整理')])
    row(pg, '供应商名录整理').click(); state, gone, undo = lambda: bar_says(pg), pg.get_by_test_id('session-let-go'), pg.get_by_test_id('sessions-undo')
    before, many = pg.get_by_test_id('session-owed'), pg.locator('.wm-ss-head').get_by_test_id('session-n')
    check('点开看：它后来又答了别人，他那件单独摆在窗口最上面，自己带着「不用管了」，标题栏上不再放一个；标题上写着空着、有几件等他定，看过了还在「等你」里', until(pg, lambda: opened(pg, '供应商名录整理') and state() == ['空着'] and many.all_inner_texts() == ['1 件等你定'] and before.count() == 1 and gone.count() == 0) and before.locator('.wm-decision-title').inner_text().startswith('要不要先从名录里拿掉？') and waits() == ['供应商名录整理'], [state(), many.all_inner_texts(), waits(), before.all_inner_texts(), gone.count()])
    before.get_by_test_id('owed-let-go').click(); let = until(pg, lambda: waits() == [] and before.count() == 0 and pg.get_by_test_id('undo-last').count() == 1); pg.get_by_test_id('undo-last').click()
    check('「不用管了」从「等你」里拿走，点错了能撤回', let and until(pg, lambda: waits() == ['供应商名录整理'] and before.count() == 1), [let, parts(pg)])
    box.fill('先留着。'); out.click(); until(pg, lambda: '先留着。' in said(pg).last.inner_text())
    check('他回了一句：不再算在等他', until(pg, lambda: waits() == []) and state()[0] != '停着等你', [parts(pg), state()])
    ctl(say=[104, 'it', '好，都留着。'])
    # 它写了「建议改成」：清单上就能点，点了只放进输入框
    row(pg, '工单归档').click(); until(pg, lambda: opened(pg, '工单归档') and said(pg).count() > 0)
    ctl(say=[44, 'it', TASK + '\n建议改成：先发**五台**，缺温度的三台下周一补发。' + BODY]); look_again()
    check('它建议改一下当前任务：也进「等你」，写着改成什么，下面两个按钮不用悬停就看得见', until(pg, lambda: waits() == ['润滑周期表']) and lines_of('润滑周期表')[-1] == '建议改成：先发五台，缺温度的三台下周一补发。' and do('润滑周期表').all_inner_texts() == ['就按这个', '改'] and pg.get_by_test_id('session-row-do').count() == 1, [parts(pg), lines_of('润滑周期表'), do('润滑周期表').all_inner_texts()])
    ctl(say=[44, 'they', '[A2A direct] (task direct-4) 已验证来源 仓库组 from "仓库助理" (routed to 巡检队) sent:\n\n温度表发过去了。', 'a2a-relay']); ctl(say=[44, 'it', '收到。']); free = hold(pg, reads, lambda r: 'steps=none' in r.request.url); look_again(); pg.wait_for_timeout(800)
    check('它又答了别的智能体一句：看清楚它停在哪以前，那一行留在原处', waits() == ['润滑周期表'] and lines_of('润滑周期表')[-1].startswith('建议改成：'), [parts(pg), lines_of('润滑周期表')]); free(); pg.wait_for_timeout(500)
    do('润滑周期表').first.click(); offered = until(pg, lambda: opened(pg, '润滑周期表') and inbox() == '把当前任务改成：先发五台，缺温度的三台下周一补发。') and inbox()
    do('润滑周期表').last.click(); until(pg, lambda: inbox() == EDIT); edited = inbox(); pg.wait_for_timeout(300)
    check('点「就按这个」：打开那个会话，那句话放进输入框；再点「改」，换成四行，不叠在一起；都还没发', offered == '把当前任务改成：先发五台，缺温度的三台下周一补发。' and edited == EDIT and len(reached()) == did, [offered, edited, len(reached()) - did])
    row(pg, '工单归档').click(); until(pg, lambda: opened(pg, '工单归档')); pg.wait_for_timeout(300); other = inbox(); do('润滑周期表').first.click(); until(pg, lambda: opened(pg, '润滑周期表') and inbox() == offered); again = inbox(); wipe(pg); do('润滑周期表').first.click(); back = until(pg, lambda: inbox() == offered)
    word = put('顺便看看库存。'); look_again(); both = until(pg, lambda: lines_of('润滑周期表')[-1].endswith('替你拟了一句，等你发')) and gone.count(); agent(0, 'withdraw', draft=word); look_again(); alone = until(pg, lambda: gone.count() == 1)
    check('清空了再点一次「就按这个」，那句话又放回来；还有草稿等他发时不摆「不用管了」，点了也还在「等你」里', back and both == 0 and alone and inbox() == offered, [back, both, alone, inbox()]); out.click()
    check('换到别的会话，那句话不跟过去；回来再点「就按这个」、点「发出」：按他本人的话送到，不再等他', other == '' and again == offered and until(pg, lambda: len(reached()) == did + 1) and reached()[-1] == [offered, 1] and until(pg, lambda: waits() == []), [other, again, reached()[did:], parts(pg)])
    ctl(row=['甲', 44, {'can': ['read']}], say=[44, 'it', TASK + '\n建议改成：三台下周一一起发。' + BODY]); look_again()
    check('只能看的会话：看得到它在等什么，没有按钮', until(pg, lambda: waits() == ['润滑周期表'] and pg.get_by_test_id('session-row-do').count() == 0) and lines_of('润滑周期表')[-1] == '建议改成：三台下周一一起发。', [parts(pg), lines_of('润滑周期表')])
    ctl(row=['甲', 44, {'can': None}]); ctl(say=[44, 'they', '好。', 'user']); ctl(say=[44, 'it', '改好了。'])
    # 没有要他看的：定时说一声没有变化的，回别的智能体的
    nightly = lambda text: (ctl(say=[102, 'they', '[SCHEDULE REMINDER] schedule_id: s-9 occurrence_at: 2026-12-24T14:00:00Z reminder_prompt_json: "每晚：发能耗日报。"', 'schedule']), ctl(say=[102, 'it', text])); same = '日报发了，和昨晚比没有变化。'
    row(pg, '能耗日报').click(); until(pg, lambda: opened(pg, '能耗日报') and said(pg).count() > 0); row(pg, '工单归档').click()   # 上一次的回报先看过：没看过的，例行回报不盖住它
    nightly(same); look_again(); routine = pg.get_by_test_id('sessions-routine')
    check('定时叫起来的、写明没有变化的：收成一行，不混在「说完了你还没看」里，页头也不数', until(pg, lambda: in_part(pg, 'routine') == ['能耗日报']) and ['例行的、智能体之间的', 1] in parts(pg) and not row(pg, '能耗日报').is_visible() and '能耗日报' not in fresh() and '例行' not in top(pg), [parts(pg), top(pg)])
    routine.locator('summary').click()
    check('点一下摊开，看得到它说了什么', row(pg, '能耗日报').is_visible() and '没有变化' in row(pg, '能耗日报').inner_text(), routine.inner_text())
    routine.get_by_test_id('sessions-all-seen').click(); let = until(pg, lambda: routine.count() == 0) and '能耗日报' in in_part(pg, 'idle'); undo.get_by_role('button').click()
    check('「都看过了」一下收走，能撤回', let and until(pg, lambda: in_part(pg, 'routine') == ['能耗日报']), [let, parts(pg)])
    nightly('日报没发成，表没取到。'); look_again()
    check('定时的说出了事：照旧在「说完了你还没看」里', until(pg, lambda: '能耗日报' in fresh()) and routine.count() == 0, parts(pg))
    for _ in range(12): nightly(same)
    dug = []; pg.on('request', lambda r: dug.append(r.url) if 'limit=100' in r.url and 'before=' in r.url and 'steps=none' in r.url else None); pg.reload(); said(pg).first.wait_for()
    check('后面又说了十几遍没有变化，重新打开这一页：出过的那件事还在「说完了你还没看」里，写的也是它', until(pg, lambda: '能耗日报' in fresh() and lines_of('能耗日报')[-1] == '日报没发成，表没取到。') and len(dug) == 1, [parts(pg), lines_of('能耗日报'), dug])
    row(pg, '能耗日报').click(); until(pg, lambda: opened(pg, '能耗日报') and said(pg).count() > 0); pg.wait_for_timeout(600); stays = ['能耗日报' in fresh(), lines_of('能耗日报')[-1], routine.count()]; row(pg, '供应商名录整理').click(); until(pg, lambda: opened(pg, '供应商名录整理') and said(pg).count() > 0)
    check('点开它：留在原处，写的还是出过的那件事，不当场挪进收着的那一行；点了下一个才归进空着', stays == [True, '日报没发成，表没取到。', 0] and until(pg, lambda: '能耗日报' in in_part(pg, 'idle')), [stays, parts(pg)])
    row(pg, '工单归档').click(); nightly(same)
    ctl(say=[104, 'they', '[A2A direct] (task direct-5) 已验证来源 仓库组 from "仓库助理" (routed to 巡检队) sent:\n\n上半年的到货单要一份。', 'a2a-relay']); ctl(say=[104, 'it', '到货单发过去了，少的两行补上了。']); look_again()
    check('别的智能体叫它做的，做完了归那个智能体管：也收进那一行，签上写「智能体之间」；出过的那件事他看过了，又说一遍没有变化的收进去，也不用再往前翻', until(pg, lambda: sorted(in_part(pg, 'routine')) == ['供应商名录整理', '能耗日报']) and not {'供应商名录整理', '能耗日报'} & set(fresh()) and len(dug) == 1, [parts(pg), dug])
    routine.locator('summary').click()
    check('摊开看得到各是哪一种', [row(pg, name).locator('.wm-ss-sign').inner_text() for name in ('供应商名录整理', '能耗日报')] == ['智能体之间', '没有变化'], routine.inner_text())
    check('这一段也没有脚本错误', not pg.errors, pg.errors); pg.context.close(); ctl(ahead=0, bench=False); ctl(row=['甲', 40, {'waiting': ask}])

    # —— 它停下来让他选：排在「等你」最前，点一个写进输入框 ——
    WHEN = "{id: 'when', header: '停机窗口', question: '三号泵的振动连涨三天，哪个时段停下来检查？', options: [{label: '今晚 20:00（推荐）', description: '维修班在岗，备件已经到现场'}, {label: '明早 6:00', description: '多转一夜，每小时看一次温度'}, {label: '先不停'}]}"
    SETS = "{id: 'sets', header: '轴承', question: '先领几套轴承？', options: [{label: '一套（推荐）'}, {label: '两套', description: '领完库里就空了'}]}"
    def choose(call, *asks, ms=600_000, code='const a = await tools.ask_user_question({questions: [%s]});\ninspect(JSON.stringify(a.answers))'): ctl(say=[41, 'it', '备件和人都对过了，停机的事要你定。', {'calls': [[call, 'run_code', {'description': '问停机窗口', 'timeoutMs': ms, 'code': code.replace('%s', ', '.join(asks))}]]}], row=['甲', 41, {'status': 'running'}])
    def missed(call): ctl(say=[41, 'back', call, 'Error: code run failed (timeout): execution timed out during execution (600000ms); retained variables were preserved', True])
    later.base, later.was = -2_400_000, 0; NIGHT = '夜班交接记录'
    ctl(ahead=later.base - 12_000, say=[41, 'they', '三号泵停不停、几时停，要我定的问我。', 'user']); choose('q1', WHEN, SETS); pg = page(cfg['owner'], clock=later.base / 1000); ctl(ahead=later.base)
    box, out, card, told = pg.locator('[data-composer-input]'), pg.locator('[data-composer-card] [aria-label*=发送]:visible'), part('choice'), part('choice-told'); state, gone, how = pg.get_by_test_id('session-state'), pg.get_by_test_id('session-let-go'), pg.get_by_test_id('session-how').locator('.ant-segmented-item-selected')
    sent = lambda: [[g['body']['text'], g['body']['mode'], g['by']] for g in ctl()['got'] if g['path'].endswith('/prompt') and g['body']['id'].endswith(f'{41:012d}')]; did = len(sent()); option = lambda name: card.locator('button.wm-chat-option', has=pg.locator('b', has_text=re.compile(f'^{name}$')))
    # 别的机器的清单先到、要看停在哪的先占住名额，问他的那台后到，也得轮得上
    first = next(n['id'] for n in pg.request.get(M + '/api/node-sessions').json()['nodes'] if n['address'] == cfg['sites']['甲'].split('//')[1]); behind = []; pg.on('request', lambda r, seen=behind: 'steps=none' in r.url and seen.append(r.url))
    free, later_on = hold(pg, reads, lambda r: 'steps=none' in r.request.url), hold(pg, f'**/api/node-sessions?node={first}'); pg.goto(M + '/sessions'); until(pg, lambda: len(behind) > 2); pg.wait_for_timeout(200); later_on(); early = until(pg, lambda: opened(pg, NIGHT) if pg.locator('.wm-ss-head h2').count() else False, 2000); behind = len(behind); free(); card.wait_for()
    check('它停下来让他选、等着的只有几分钟：进来先开它，不等别的看清楚；别的都迟迟读不到，也不耽误看它', early and behind == 3, [early, behind])
    check('清单上排在「等你」最前，写着几题、还剩几分钟和问的哪一句', until(pg, lambda: waits()[:1] == [NIGHT] and len(waits()) > 1) and lines_of(NIGHT)[-2:] == ['2 题 · 还剩 9 分钟 · ' + near('甲'), '三号泵的振动连涨三天，哪个时段停下来检查？'] and state.inner_text() == lines_of(NIGHT)[-2], [waits(), lines_of(NIGHT), state.inner_text()])
    first = card.inner_text().split('\n')
    check('题目和选项摆在输入框上面，写明还剩几分钟、过了会怎样、它推荐哪个；先换成「现在插话」；框里还是空的', '在等你选，还剩 9 分钟，过了它就自己往下做' in first[0] and '三号泵的振动连涨三天，哪个时段停下来检查？' in first and [x.replace('\n', '') for x in card.locator('button.wm-chat-option').all_inner_texts()] == ['今晚 20:00它推荐维修班在岗，备件已经到现场', '明早 6:00多转一夜，每小时看一次温度', '先不停'] and card.bounding_box()['y'] + card.bounding_box()['height'] <= pg.locator('[data-composer-card]').bounding_box()['y'] and how.inner_text() == '现在插话' and inbox() == '', [first, how.all_inner_texts(), inbox()])
    option('明早 6:00').click(); one = [inbox(), '先领几套轴承？' in card.inner_text()]; option('两套').click(); two = inbox(); box.press('ControlOrMeta+End'); box.press_sequentially('。先把二号泵切上去'); card.get_by_role('button', name='1 停机窗口').click(); option('今晚 20:00').click(); three = inbox()
    check('点一个就写进输入框，跟着露出下一题；两题合成一句；换着点，那一句跟着换，他自己写的字留着；都还没发', one == ['你问的「停机窗口」，我选：明早 6:00', True] and two == '你问我的，我选：\n停机窗口：明早 6:00\n轴承：两套' and three == '你问我的，我选：\n停机窗口：今晚 20:00\n轴承：两套。先把二号泵切上去' and option('今晚 20:00').get_attribute('aria-pressed') == 'true' and len(sent()) == did, [one, two, three, sent()[did:]])
    out.click()
    check('点「发出」：按他本人的话插进这一轮；不再算在等他，题目收起，写明它等到几点、过了才读得到', until(pg, lambda: len(sent()) == did + 2) and sent()[-1] == [three, 'steer', 1] and until(pg, lambda: card.count() == 0 and told.count() == 1 and NIGHT not in waits()) and re.fullmatch(r'它停在那道题上等到 \d\d:\d\d，过了才往下做、才读得到你说的话', told.inner_text()) is not None and bar_says(pg) == ['在干活'], [sent()[did:], card.count(), told.all_inner_texts(), waits(), bar_says(pg)])
    later(600_000); missed('q1'); later(612_000)
    check('过了时间，它读到了他那句：不写成没人答，那一行收起', until(pg, lambda: told.count() == 0 and three.split('\n')[1] in said(pg).last.inner_text()) and card.count() == 0 and NIGHT not in waits(), [told.count(), waits(), said(pg).last.inner_text()])
    # 他在看别的：它又问了一次，没等到，自己往下做了
    row(pg, '点检排班').click(); until(pg, lambda: opened(pg, '点检排班')); choose('q2', SETS, ms=60_000); later(644_000); asked = until(pg, lambda: waits()[:1] == [NIGHT]) and lines_of(NIGHT)[-2:]
    later(672_000); missed('q2'); ctl(say=[41, 'it', '没等到答复，先按推荐的领一套。']); ctl(row=['甲', 41, {'status': 'idle'}]); later(704_000)
    check('没人答、它自己往下做了：做完了也还在「等你」里，写明没人答和问的哪一句', asked == ['还剩不到 1 分钟 · ' + near('甲'), '先领几套轴承？'] and until(pg, lambda: NIGHT in waits() and lines_of(NIGHT)[-2:] == ['没人答，它已经自己往下做了 · ' + near('甲'), '1 件等你定先领几套轴承？'] and card_says(pg, NIGHT)[0] == '空着') and opened(pg, '点检排班'), [asked, waits(), lines_of(NIGHT)])
    row(pg, NIGHT).click(); until(pg, lambda: opened(pg, NIGHT) and card.count() == 1); shown, kept = card.inner_text().split('\n')[0], NIGHT in waits(); option('两套').click(); late = inbox(); wipe(pg); row(pg, '点检排班').click(); until(pg, lambda: opened(pg, '点检排班'))
    check('点开看：题目还在，点一个照样写进输入框，发过去就是改；看过、换到别的，才从「等你」里走', shown == '没人答，它已经自己往下做了。要改，点一个发给它' and kept and late == '你问的「轴承」，我选：两套' and until(pg, lambda: NIGHT not in waits()), [shown, kept, late, waits()])
    # 页面没开着的时候问过、过了时间：最近二十件里已经没有那一次
    pg.goto('about:blank'); later(900_000); choose('q3', SETS, ms=60_000); later(960_000); missed('q3')
    for i in range(60): ctl(say=[41, 'it', '', {'calls': [[f's{i}', 'run_code', {'description': f'比对第 {i + 1} 件', 'code': 'return check()'}]]}]); ctl(say=[41, 'back', f's{i}', '对得上'])
    ctl(say=[41, 'it', '六十件都核完了。']); ctl(row=['甲', 41, {'status': 'idle'}]); later(1_000_000); pg.goto(M + '/sessions'); said(pg).first.wait_for()
    check('页面没开着的时候问过、没人答的：清单先摆出来，再往前翻，翻到了也放进「等你」', until(pg, lambda: NIGHT in waits() and lines_of(NIGHT)[-2] == '没人答，它已经自己往下做了 · ' + near('甲'), 12_000), [waits(), lines_of(NIGHT)])
    row(pg, NIGHT).click(); until(pg, lambda: opened(pg, NIGHT) and card.count() == 1); gone.click()
    check('「不用管了」：从「等你」里走，题目也收起', until(pg, lambda: NIGHT not in waits() and card.count() == 0 and gone.count() == 0), [waits(), card.count(), gone.count()])
    # 在它自己的 DSH 里选了；没有时限的；题目是拼出来的；只能看的
    choose('q4', SETS); later(1_012_000); asked = until(pg, lambda: card.count() == 1 and NIGHT in waits()); ctl(say=[41, 'back', 'q4', '[{"id":"sets","selected":["两套"]}]']); later(1_024_000)
    check('在它自己的 DSH 里选了：题目收起，不再算在等他，也不写成没人答', asked and until(pg, lambda: card.count() == told.count() == 0 and NIGHT not in waits()), [asked, card.count(), waits(), state.inner_text()])
    ctl(say=[41, 'it', '还有一件。', {'calls': [['q5', 'ask_user_question', {'questions': [{'id': 'q', 'question': '四号泵也停吗？', 'options': [{'label': '停'}, {'label': '不停'}]}]}]]}]); later(1_036_000); forever = until(pg, lambda: card.count() == 1) and [card.inner_text().split('\n')[0], card.locator('.wm-chat-option').all_inner_texts(), card.locator('button').count(), state.inner_text()]; box.fill('先看看。'); out.click(); n = until(pg, lambda: inbox() == '')
    check('没有时限、会一直等的：说的话它读不到，写明去它自己的 DSH 里选，选项不能点；说了一句也还在「等你」里', forever == ['在等你选，它会一直等：点右上角「在 DSH 打开」，在那边选。在这里说的话，选完它才读得到', ['停', '不停'], 0, near('甲')] and n and card.count() == 1 and NIGHT in waits(), [forever, n, card.count(), waits()])
    ctl(say=[41, 'back', 'q5', '[{"id":"q","selected":["停"]}]']); choose('q6', code='const a = await tools.ask_user_question({questions: list.map((x) => ({question: x}))});'); later(1_048_000)
    check('题目是拼出来的，读不出来：写它给这一步起的名字，指去它自己的 DSH', until(pg, lambda: card.count() == 1 and '问停机窗口' in card.inner_text()) and '选项在这里读不出来，点右上角「在 DSH 打开」去选' in card.inner_text() and card.locator('.wm-chat-option').count() == 0 and lines_of(NIGHT)[-1] == '问停机窗口', [card.all_inner_texts(), lines_of(NIGHT)])
    ctl(say=[41, 'back', 'q6', '[]']); ctl(row=['甲', 41, {'can': ['read']}]); choose('q7', WHEN); later(1_080_000); banner = pg.get_by_test_id('session-choice')
    # 权限和题目分两次到，刚切成只读时横幅里可能仍是上一题。等这次的题目和选项都到了再核对。
    check('只能看的会话：题目和选项写在窗口最上面，没有能点的', until(pg, lambda: banner.count() == 1 and [re.sub(r' \S+$', '', x) if i == 0 else x for i, x in enumerate(banner.inner_text().split('\n'))] == ['三号泵的振动连涨三天，哪个时段停下来检查？', '今晚 20:00 / 明早 6:00 / 先不停']) and card.count() == 0 and NIGHT in waits(), [banner.all_inner_texts(), card.count(), waits()])
    check('这一段也没有脚本错误', not pg.errors, pg.errors); pg.context.close(); ctl(row=['甲', 41, {'can': None}]); ctl(say=[41, 'back', 'q7', '[]']); ctl(say=[41, 'they', '好。', 'user']); ctl(say=[41, 'it', '停机单写好了。']); ctl(ahead=0, row=['甲', 41, {'status': 'idle'}])

    # —— 问了一句，它没答完就停了：和办完的分得开 ——
    # 那一行是提醒的底色和字色
    TINT = "() => { const e = document.querySelector('.wm-chat-left'), i = Object.assign(document.createElement('i'), { style: 'color: var(--wm-color-warning-text); background: var(--wm-color-warning-bg)' }); e.append(i); const [a, b] = [e, i].map((x) => getComputedStyle(x)), same = a.color === b.color && a.backgroundColor === b.backgroundColor; i.remove(); return same }"
    later.base, later.was = 0, 0
    ctl(row=['甲', 40, {'waiting': []}])
    # 新版节点上的这个：先说了一句、又做了一步才断，光看说过的话像是答过了
    ctl(ahead=50, say=[42, 'they', '领了几套轴承？', 'user']); ctl(say=[42, 'it', '我先翻一下领用单。', {'calls': [['n1', 'read', {'file_path': '/备件/领用单.csv'}]]}]); ctl(ahead=2000, say=[42, 'back', 'n1', '2 套']); ctl(ahead=3000, say=[105, 'they', '说明书翻到第几章了？', 'user'])
    pg = page(cfg['owner'], clock=True); pg.goto(M + '/sessions'); said(pg).first.wait_for(); waits = lambda: in_part(pg, 'waiting'); early = waits()
    later(64_000); inlist = lambda name: row(pg, name).inner_text().split('\n')
    check('问了、没答完就停了的：头一分钟先不提，过了还没动静就进「等你」，写着问的是哪句；页头也数上', early == [] and until(pg, lambda: waits() == ['说明书翻译', '备件领用登记']) and '2 个在等你' in top(pg) and inlist('说明书翻译')[-2:] == ['没答完就停了 · ' + near('乙'), '问的是：说明书翻到第几章了？'] and card_says(pg, '说明书翻译')[0] == '停着等你' and inlist('备件领用登记')[-1] == '问的是：领了几套轴承？', [early, waits(), top(pg), inlist('说明书翻译')])
    pg.goto(M + '/sessions'); said(pg).first.wait_for(); state, gone, undo = pg.get_by_test_id('session-state'), pg.get_by_test_id('session-let-go'), pg.get_by_test_id('sessions-undo')
    check('进来先开它：问的那句下面写着没答，标题上也写', opened(pg, '说明书翻译') and until(pg, lambda: left(pg) == ['这句还没有回答，那一轮停了']) and state.inner_text() == '没答完就停了 · ' + near('乙') and pg.evaluate(TINT), [left(pg), state.inner_text(), pg.evaluate(TINT)])
    pg.evaluate("() => document.querySelectorAll('[data-chat-flow-kind=user]').forEach((e) => { e.old = 1 })")
    pg.get_by_test_id('session-phrases').get_by_role('button', name='接着做').click(); pg.locator('[data-composer-card] [aria-label*=发送]:visible').click()
    check('再说一句：那一行收起，画着的不重画，也不再算在等你', until(pg, lambda: '接着做' in said(pg).last.inner_text() and left(pg) == [] and waits() == ['备件领用登记']) and pg.evaluate("() => [...document.querySelectorAll('[data-chat-flow-kind=user]')].map((e) => !!e.old)") == [True, True, False], [left(pg), waits(), said(pg).last.inner_text()])
    ctl(say=[105, 'it', '翻到第六章。']); later(95_000); row(pg, '备件领用登记').click()
    check('问的那句不挨着停的地方：写出是哪一句', until(pg, lambda: left(pg) == ['「领了几套轴承？」\n这句还没有回答，那一轮停了']) and turns(pg)[-1] == '已停止', [left(pg), turns(pg)])
    gone.click()
    check('「不用管了」：从「等你」里拿走，原处能撤回；窗口里那一行还在', until(pg, lambda: waits() == [] and undo.count() == 1) and undo.inner_text().split('\n') == ['不再放在「等你」里', '撤回'] and gone.count() == 0 and '停了' not in state.inner_text() and len(left(pg)) == 1, [waits(), undo.all_inner_texts(), state.inner_text()])
    undo.get_by_role('button').click(); back = until(pg, lambda: waits() == ['备件领用登记'] and gone.count() == 1 and undo.count() == 0); gone.click(); pg.reload(); said(pg).first.wait_for()
    check('撤回就回来；再点一次，刷新以后也不再提，记的只有编号和时刻', back and until(pg, lambda: '备件领用登记' in in_part(pg, 'idle')) and waits() == [] and all(isinstance(t, (int, float)) for t in marks()['seen'].values()) and '轴承' not in json.dumps(marks(), ensure_ascii=False), [back, parts(pg), marks()])
    ctl(say=[42, 'they', '记上了没有？', 'user']); later(126_000); early = until(pg, lambda: '刚刚' in inlist('备件领用登记')[2] or '分钟前' in inlist('备件领用登记')[2]) and waits(); later(190_000)
    check('又问了一句、又没答：再放进「等你」，写的是新问的', early == [] and until(pg, lambda: waits() == ['备件领用登记']) and inlist('备件领用登记')[-1] == '问的是：记上了没有？', [early, waits(), inlist('备件领用登记')])
    ctl(row=['甲', 42, {'status': 'running'}]); later(206_000); n = stops(); pg.get_by_test_id('session-stop').click(); pg.wait_for_timeout(300); pg.get_by_test_id('dsh-conversation-stop-submit').click(); until(pg, lambda: stops() == n + 1 and len(left(pg)) == 1); later(280_000); pg.wait_for_timeout(1500)
    check('自己按停的：过了一分钟也不放进「等你」，窗口里照样写着没答', '备件领用登记' in in_part(pg, 'idle') and waits() == [] and gone.count() == 0 and left(pg) == ['这句还没有回答，那一轮停了'], [parts(pg), inlist('备件领用登记'), left(pg)])
    check('这一段也没有脚本错误', not pg.errors, pg.errors); pg.context.close(); ctl(ahead=0, row=['甲', 40, {'waiting': ask}])

    # —— 正在办的一轮很长：最近一百件里没有它的开头 ——
    pg = page(cfg['owner']); pg.goto(M + '/sessions'); row(pg, '夜班交接记录').wait_for(); ctl(work=[41, 120], row=['甲', 41, {'status': 'running'}]); row(pg, '夜班交接记录').click()
    check('正在办的一轮做了一百多步，清单还不知道它在干活就点开了：马上改成在干活，照样一步一行铺着，看得到此刻这一步，也写得出用时', until(pg, lambda: (listed(pg) or [''])[-1] == '代码 核第 120 件') and len(listed(pg)) == 120 and pg.locator('[data-step-process]', has_text='核第').locator('button[data-process-activity]:visible').count() == 0 and '在干活，用时 2分' in pg.locator('[data-chat-running]').inner_text() and '把这一批都核一遍。' in said(pg).last.inner_text(), [len(listed(pg)), listed(pg)[-2:], pg.locator('.wm-ss-chat').inner_text()[-300:]])
    check('节点没说能停的，在干活也没有「停下这一轮」', pg.get_by_test_id('session-stop').count() == 0)
    top = lambda: pg.evaluate("() => document.querySelector('[data-conversation-scroll]').scrollTop")
    pg.locator('[data-conversation-scroll]').hover(); pg.mouse.wheel(0, -900); pg.wait_for_timeout(400); was = top()
    ctl(say=[41, 'they', '第 7 件先放一放。'])
    check('它在干活时有人插了一句：正往上看着的不被拉到最下面，给一个「回到最新」', until(pg, lambda: '第 7 件先放一放' in said(pg).last.inner_text(), 14000) and abs(top() - was) < 3 and pg.get_by_role('button', name='回到最新').is_visible(), [was, top()])
    # 别的机器报来的清单会慢一拍：它停了，清单上的时刻还是旧的（不会比清单自己写着的最后那句还旧）。窗口为这个多读一次就够，不来回催
    asks = []; pg.on('request', lambda r: '/api/node-sessions' in r.url and asks.append(r.url)); state = pg.get_by_test_id('session-state')
    ctl(row=['甲', 41, {'status': 'idle', 'mtimeMs': (time.time() - 600) * 1000}]); rests = until(pg, lambda: '没答完就停了' in state.inner_text(), 9000); n = len(asks); pg.wait_for_timeout(3000)
    check('清单上的时刻比窗口里最后一件旧：窗口和清单不来回催着重读', rests and len(asks) - n <= 4, [rests, len(asks) - n])
    pg.context.close(); ctl(say=[41, 'it', '这一批都核完了。'], row=['甲', 41, {'status': 'idle'}])
    pg = page(cfg['owner']); pg.goto(M + '/sessions'); row(pg, '夜班交接记录').click()
    check('办完的一轮很长：打开就有问它的那句，写得出用时，不用自己往前翻', until(pg, lambda: opened(pg, '夜班交接记录') and '这一批都核完了。' in pg.locator('.wm-ss-chat').inner_text() and any('把这一批都核一遍。' in t for t in said(pg).all_inner_texts()) and re.match(r'已完成，用时 [23]分', (turns(pg) or [''])[-1])) and pg.get_by_test_id('seat-conversation-long').count() == 0, [turns(pg)[-2:], said(pg).all_inner_texts()[-3:]])
    ctl(work=[41, 280]); ctl(say=[41, 'it', '又核完一批。']); pg.reload(); long = pg.get_by_test_id('seat-conversation-long'); long.wait_for(); more = pg.locator('[data-chat-history] button'); was = turns(pg)[-1]
    more.scroll_into_view_if_needed(); more.click()
    check('再长的，往前补五段还没见到问它的那句：写明在哪里看；翻到了那一行就收起', was == '已完成' and until(pg, lambda: long.count() == 0 and re.match(r'已完成，用时 \d+分', (turns(pg) or [''])[-1])), [was, turns(pg)[-2:], long.all_inner_texts()])
    pg.context.close()

    # —— 开着的窗口里它一直在干活：离眼前够远的几轮先收起来，眼前的不动；往上翻马上摆回来，不用问那台。换几个会话，关掉的不留东西 ——
    pg = page(cfg['owner'], 1920, 940, clock=True); pg.add_init_script("{ window.__kept = new Set(); const add = window.addEventListener; window.addEventListener = function (type, on, ...rest) { if (type === 'textInput') __kept.add(on); return add.call(this, type, on, ...rest); }; }")
    rereads, further = [], []; pg.on('request', lambda r: '/messages?' in r.url and f'{41:012d}' in r.url and (further if 'before=' in r.url else rereads).append(r.url))
    ctl(row=['甲', 41, {'status': 'running'}]); pg.goto(M + '/sessions?s=session-00000000-0000-4000-8000-' + f'{41:012d}'); until(pg, lambda: '又核完一批。' in said(pg).last.inner_text()); pg.locator('[data-conversation-scroll]').hover()
    for i in range(1, 5):
        pg.mouse.wheel(0, 40); pg.wait_for_timeout(50); pg.clock.fast_forward(50_000); ctl(ahead=pg.evaluate('Date.now()') - round(time.time() * 1000), work=[41, 45]); ctl(say=[41, 'it', f'第 {i} 批核完了。\n\n' + '\n'.join(f'{k}. 第 {i} 批第 {k} 件：铭牌、润滑、紧固都对得上。' for k in range(1, 13))]); pg.clock.fast_forward(6_000); until(pg, lambda: f'第 {i} 批核完了。' in said(pg).last.inner_text())
    def rests(ms):
        """过这么久，窗口重读过一次以后，画着几行"""
        n = len(rereads); pg.clock.fast_forward(ms); until(pg, lambda: len(rereads) > n); pg.wait_for_timeout(400); return drawn()
    drawn, tail = lambda: pg.locator('[data-chat-node-key]').count(), pg.get_by_role('button', name='回到最新')
    pg.mouse.wheel(0, -900); tail.wait_for(); pg.wait_for_timeout(400); full, looking = drawn(), rests(61_000); tail.click(); until(pg, lambda: at_end(pg)); just = rests(50_000)
    pg.evaluate("getSelection().selectAllChildren([...document.querySelectorAll('[data-chat-flow-kind=assistant-step]')].at(-1))"); chosen = rests(61_000)
    check('正往上看的、一分钟里碰过的、选着字的：前面的一行都不收', [looking, just, chosen] == [full] * 3 and full > 300, [full, looking, just, chosen])
    # 眼前每一行在哪；换的时候每一刻都记一遍
    pg.evaluate("""() => { getSelection().removeAllRanges(); const box = document.querySelector('[data-conversation-scroll]'), view = () => { const s = box.getBoundingClientRect(); return JSON.stringify([...box.querySelectorAll('[data-chat-node-key]')].map((e) => [e.dataset.chatNodeKey, e.getBoundingClientRect()]).filter(([, r]) => r.height && r.bottom > s.top && r.top < s.bottom).map(([key, r]) => [key, Math.round(r.top)])); };
        window.__views = new Set([view()]); new MutationObserver(() => __views.add(view())).observe(box, { childList: true, subtree: true }); }""")
    few, views = rests(6_000), pg.evaluate('[...__views]')
    check('一分钟没碰、停在最新一句上：离眼前一屏以外的几轮收起来，眼前的一行没动过', few < full - 250 and len(views) == 1 and at_end(pg) and '把这一批都核一遍。' in said(pg).first.inner_text() and '第 2 批核完了。' in said(pg).nth(1).inner_text() and pg.get_by_test_id('seat-conversation-long').count() == 0, [full, few, [v[:160] for v in views[:3]], [t[:30] for t in said(pg).all_inner_texts()[:2]]])
    asked = len(further); pg.evaluate("() => { window.__then = []; const go = window.fetch; window.fetch = function (url, ...rest) { if (String(url).includes('before=')) __then.push(document.querySelectorAll('[data-chat-node-key]').length); return go.call(this, url, ...rest); }; }")
    check('往上翻到头：收起来的先从手上摆回来，一行不少；手上的翻完，才去问那台', until(pg, lambda: pg.mouse.wheel(0, -20_000) or (drawn() >= full and len(further) > asked)) and pg.evaluate('__then[0]') >= full, [full, few, drawn(), len(further) - asked, pg.evaluate('__then')])
    pg.set_viewport_size({'width': 1920, 'height': 1500}); ctl(row=['甲', 41, {'status': 'idle'}]); pg.clock.fast_forward(31_000); until(pg, lambda: pg.locator('[data-chat-running]').count() == 0); tail.click(); until(pg, lambda: at_end(pg)); full, folded = drawn(), rests(61_000); height = pg.evaluate("() => { const s = document.querySelector('[data-conversation-scroll]'); return [Math.round(s.scrollTop), s.clientHeight]; }")
    check('都办完、各收成一行的几轮，件数再多，离眼前不到一屏的也不收：往上一滚还是满的', folded == full or height[0] >= height[1], [full, folded, height])
    pg.set_viewport_size({'width': 1920, 'height': 940}); kept = pg.evaluate('__kept.size')
    for name in ('备件领用登记', '点检排班', '夜班交接记录'): row(pg, name).click(); until(pg, lambda: opened(pg, name) and pg.locator('[data-composer-input]').count() == 1); pg.wait_for_timeout(300)
    check('换了三个会话，整页上没有多挂监听：关掉的窗口不留在内存里', kept == 1 and pg.evaluate('__kept.size') == 1 and not pg.errors, [kept, pg.evaluate('__kept.size'), pg.errors])
    pg.context.close(); ctl(ahead=0, say=[41, 'it', '又核完一批。'], row=['甲', 41, {'status': 'idle'}])

    # —— 全景只有一张单子「要你动手」：等他本人的都在上面，有期限的在前、其余新来的在前；说完了他还没看的会话在下面，点一下就到；读不到的写明，不说「没有」 ——
    home = lambda pg, part='todo': (pg.get_by_test_id('home-todo-item') if part == 'todo' else pg.get_by_test_id('home-talks-unread').get_by_test_id('home-talk')).evaluate_all("(all) => all.map((e) => e.innerText.split('\\n').slice(e.querySelector('.wm-ss-sign') ? 1 : 0))"); signs = lambda pg: {e.locator('b').first.inner_text(): e.locator('.wm-ss-sign').inner_text() for e in pg.get_by_test_id('home-todo-item').filter(has=pg.locator('.wm-ss-sign')).all()}; heads = lambda pg: pg.locator('.wm-home .wm-sec-h h3').all_inner_texts(); line = lambda pg: pg.get_by_test_id('home-summary').inner_text()
    badge, waits = lambda pg: pg.get_by_test_id('nav-pending').inner_text(), lambda r: (lambda m: int(m[1]) * {'分钟': 1, '小时': 60, '天': 1440}[m[2]] if m else 0)(re.match(r'(\d+) (分钟|小时|天)前', r[4]))
    ctl(ahead=-20_000); choose('h1', WHEN); ctl(ahead=0, row=['甲', 'claude-code:c2', {'waiting': [{'what': '两家报价差 8%，选哪家？', 'since': (time.time() - 1480) * 1000}]}]); pg = page(cfg['owner']); going = []; pg.on('request', lambda r: '/node-sessions/messages' in r.url and going.append(r.url)); held = hold(pg, reads); pg.goto(M + '/'); pg.get_by_test_id('home-decide-loading').wait_for(); pg.wait_for_timeout(900); early = [pg.get_by_test_id('home-summary').get_attribute('aria-busy'), line(pg), pg.get_by_test_id('home-talk').count()]; behind = len(going); held(); land(pg); up, news = home(pg), home(pg, 'unread'); marked = marks()['seen']
    check('还没看清谁在等他：只有骨架，不先说有几个、也不说「没有」', early == ['true', '', 0], early)
    check('在后台看各个会话，一次最多四条在路上：浏览器对一个地址只开六条，他点开的、别的页还走得动', behind == 4 and len(going) > 4, [behind, len(going)])
    check('有期限的最前，写还剩几分钟，下面摆着是哪几样、它推荐哪一样；别的新来的在前。每件写清哪个会话、在哪台、问的哪句、点了办什么；整张单子只有一个主按钮', up[0][:6] == [NIGHT, 'DSH', near('甲'), '三号泵的振动连涨三天，哪个时段停下来检查？', '还剩 9 分钟', '去选'] and up[0][6].startswith('今晚 20:00') and '它推荐' in up[0][6] and ['采购比价', 'Claude Code', '合成办公室电脑', '两家报价差 8%，选哪家？', '去看'] in [r[:4] + r[5:6] for r in up if r[4].endswith(' 分钟前')] and len(up) > 2 and [waits(r) for r in up[1:]] == sorted(waits(r) for r in up[1:]) and pg.locator('.wm-home .wm-go-btn').all_inner_texts() == ['去选'] and heads(pg)[:2] == ['要你动手', '说完了你还没看的会话'], [up, heads(pg)])
    check('每条写着那个会话此刻怎样，和会话页上的签一样；说完了没看的那一块不写', [signs(pg).get(x) for x in (NIGHT, '点检排班')] == ['停着等你'] * 2 and signs(pg)['采购比价'] in ('在干活', '断了') and pg.get_by_test_id('home-talks-unread').locator('.wm-ss-sign').count() == 0, signs(pg))
    check('有几件只有一个数：总结句、单子标题、侧栏的角标都一样；没有要拍板的，就不另摆那一块', re.fullmatch(rf'有 {len(up)} 件要你动手。另有 \d+ 个会话说完了你还没看。', line(pg)) is not None and pg.get_by_test_id('home-todo-n').inner_text() == str(len(up)) and until(pg, lambda: badge(pg) == str(len(up))) and '等你拍板' not in heads(pg), [heads(pg), line(pg), badge(pg)])
    counts = [len(up), int(re.search(r'(\d+) 个会话', line(pg))[1])]; held = hold(pg, '**/api/node-sessions?node=*'); name = news[0][0]; pg.get_by_test_id('home-talk').filter(has=pg.locator('b', has_text=re.compile(f'^{name}$'))).click()
    check('点一下就到那个会话：清单先摆上全景读到的，不用再等一遍；只在全景上列出来的不算看过', until(pg, lambda: pg.locator('.wm-ss-head h2').count() == 1 and opened(pg, name) and row(pg, name).count() == 1 and said(pg).count() > 0, 3000) and marked == {}, [name, marked, pg.locator('.wm-ss-head h2').all_inner_texts()])
    check('在等他的会话，两处是同一批；说完了没看的，先后也一样；角标换了页还在', [n for t, n in parts(pg) if t in ('等你', '说完了你还没看')] == counts and sorted(in_part(pg, 'waiting')) == sorted(r[0] for r in up) and fresh()[:len(news)] == [r[0] for r in news] and badge(pg) == str(len(up)), [parts(pg), counts, up, news, badge(pg)]); held()
    until(pg, lambda: any(name in k or v for k, v in marks()['seen'].items())); pg.wait_for_timeout(300); held = hold(pg, '**/api/node-sessions?node=*'); pg.go_back(); land(pg)
    check('看过的回到全景就不再列，也不用等', name not in [r[0] for r in home(pg, 'unread')] and len(home(pg)) == len(up) and int(re.search(r'(\d+) 个会话说完了', line(pg) + '0 个会话说完了')[1]) == counts[1] - 1, [name, home(pg, 'unread'), line(pg)])
    pg.wait_for_timeout(2100); whose = hold(pg, '**/api/auth/me'); pg.locator('nav[aria-label="工作"] .wm-nav-item', has_text='会话').click(); pg.wait_for_timeout(700); early = pg.get_by_test_id('session-row').count(); whose()
    check('到会话页先问到了有哪几台、后问清是谁：各台的清单还没回，照样先摆上一页读到的', early == 0 and until(pg, lambda: pg.get_by_test_id('session-row').count() > len(up), 3000), [early, pg.get_by_test_id('session-row').count()]); held(); pg.go_back(); land(pg)
    for k in range(110, 116): ctl(say=[k, 'it', '补充一句：结果在台上。'])   # 说完超过一天的不再摆出来，要多几个刚说完的
    pg.evaluate("() => { const m = JSON.parse(localStorage.getItem('wm.sessions')), top = new URLSearchParams(document.querySelector('[data-testid=home-talk]').getAttribute('href').split('?')[1]); localStorage.setItem('wm.sessions', JSON.stringify({ ...m, since: Date.now() - 59 * 3600000, pins: [`${top.get('node')} ${top.get('s')}`] })) }"); pg.reload(); land(pg); more = pg.get_by_test_id('home-more-unread'); n = int(re.search(r'(\d+) 个会话说完了', line(pg))[1])
    check('钉在「会话」页最上面的，在等他就照样在单子上；说完了没看的只列最近五个，还有几个写明，点了到「会话」', [r[0] for r in home(pg)] == [r[0] for r in up] and len(home(pg, 'unread')) == 5 and more.inner_text() == f'还有 {n - 5} 个，到「会话」看全部 →' and more.get_attribute('href') == '/sessions', [home(pg), n, more.all_inner_texts()])
    ctl(row=['甲', 'claude-code:c1', {'waiting': [{'what': '第 1 题：第七条按哪一版改？ 选项：1. 旧版：少改两处；2. 新版（推荐）：和附件对得上。去它在 Mac 上的窗口里点。', 'since': (time.time() - 600) * 1000}]}]); pg.reload(); land(pg); offered = next((r for r in home(pg) if r[0] == '合同模板校对'), []); ctl(row=['甲', 'claude-code:c1', {'waiting': []}])
    check('别家的窗口把题目和选项写成一句的：拆开，问的是哪句、一样一行、哪一样是推荐的、去哪里点', offered[1:2] + offered[3:4] + offered[6:] == ['Claude Code', '第 1 题：第七条按哪一版改？', '旧版少改两处', '新版它推荐和附件对得上', '去它在 Mac 上的窗口里点'], offered)
    todo = [{'source': 'mcp-access', 'source_id': str(i), 'category': 'grant', 'title': f'MCP 会话 合成会话{i} 申请工具：list_rows', 'waiting_for': f'mcp:合成会话{i}', 'since': '2026-11-12T00:00:00Z', 'answers': ['approve', 'reject'], 'object': '', 'phase': '', 'link': f'/mcp-gateways?access_request={i}', 'mine': True} for i in (9001, 9002)]
    attention = lambda items, status=200: (pg.unroute(re.compile(r'/api/attention$')), pg.route(re.compile(r'/api/attention$'), lambda r: r.fulfill(status=status, content_type='application/json', body=json.dumps({'items': items, 'counts': {'total': len(items)}, 'sources': {}})))); kinds = lambda pg: [e.get_attribute('data-kind') for e in pg.get_by_test_id('home-todo-item').all()]
    attention(todo); pg.reload(); land(pg); order = [heads(pg), kinds(pg)]
    check('等他拍板的也在这一张上，一样排：放了一个多月的在最后；能当场点的还在原处点；主按钮还是只有最先要办的那一个', order == [['要你动手', '说完了你还没看的会话', *order[0][2:]], [*['talk'] * len(up), 'decide', 'decide']] and line(pg).startswith(f'有 {len(up) + 2} 件要你动手。') and badge(pg) == str(len(up) + 2) and pg.get_by_test_id('decision-card').count() == 2 and pg.locator('.wm-home').locator('.wm-go-btn, .ant-btn-primary').count() == 1, [order, line(pg), badge(pg)])
    hue = pg.evaluate("() => { const ink = (e) => { const i = document.createElement('i'); i.style.color = getComputedStyle(e).getPropertyValue('--wm-state-ink'); e.append(i); const c = getComputedStyle(i).color; i.remove(); return c }; return [...document.querySelectorAll('[data-testid=home-todo-item], [data-testid=home-talks-unread] li')].map((e) => [e.dataset.tone, getComputedStyle(e).backgroundColor, [...e.querySelectorAll('.wm-decision-head > .ant-tag:first-child')].every((t) => getComputedStyle(t).color === ink(e))]) }")
    check('全景上要他动手的都是橙卡，说完了没看的是蓝卡，和会话页一个颜色；橙卡上写着是哪一类的签也是橙的，不和蓝卡混', sorted({(t, c) for t, c, same in hue}) == sorted((t, by_tone[t][0]) for t in ('waiting', 'unread')) and all(same for *_, same in hue) and pg.locator('.wm-todos .wm-decision-head > .ant-tag').count() == 2, hue)
    attention([{**todo[0], 'source_id': str(9001 + i), 'since': f'2026-11-{10 + i}T00:00:00Z'} for i in range(9)]); pg.reload(); land(pg); early = [len(home(pg)), pg.get_by_test_id('home-todo-more').inner_text()]; pg.get_by_test_id('home-todo-more').click()
    check('多了先摆八件，点一下在原处看全', early == [8, f'再看 {len(up) + 1} 件'] and len(home(pg)) == len(up) + 9 and pg.get_by_test_id('home-todo-more').count() == 0, [early, len(home(pg))])
    attention([{**todo[0], 'mine': False}, todo[1]]); pg.reload(); land(pg)
    check('别人的事不进这张单子，另列在下面，写明可以代办', len(home(pg)) == len(up) + 1 and '另有 ' in line(pg) and '1 件别人的事你可以代办' in line(pg) and pg.get_by_test_id('decisions-proxy').get_by_test_id('decision-card').count() == 1, [line(pg), kinds(pg)])
    attention([], 500); pg.reload(); land(pg)
    check('等他拍板的读不到：先说单子上还有几件，再说读不到；别的几样照列', line(pg).startswith(f'有 {len(up)} 件要你动手。') and '等你拍板的事' in line(pg) and len(home(pg)) == len(up) and pg.get_by_test_id('home-decide-failed').count() == 1, [line(pg), heads(pg)]); pg.unroute(re.compile(r'/api/attention$')); pg.context.close()
    pg = page(cfg['owner'], clock=True); veiled(pg, True)
    asked, lost = [], []; counted = lambda r: '/api/node-sessions' in r.url and not r.url.endswith('/held')   # 还有哪几句没送，藏在后面的标签页也要问
    pg.on('request', lambda r: counted(r) and asked.append(r.url)); pg.on('requestfailed', lambda r: counted(r) and lost.append(r.url)); pg.goto(M + '/'); land(pg); early = len(home(pg)); until(pg, settled); n = len(asked); pg.clock.fast_forward(61_000); pg.wait_for_timeout(600); calm = len(asked) - n
    pg.evaluate("() => { window.told = []; const e = document.querySelector('[data-testid=home-summary]'); new MutationObserver(() => told.push(e.innerText)).observe(e, { childList: true, characterData: true, subtree: true }) }"); held = hold(pg, re.compile(r'/api/node-sessions$')); pg.evaluate('look()'); again = until(pg, lambda: len(asked) > n, 2000); pg.wait_for_timeout(1200); held(); land(pg)
    check('开在后台的标签页：读一遍就摆好，之后不再问；翻到这一页马上重读，摆着的不收走，也不先说「没有」', early == len(up) and calm == 0 and again and len(home(pg)) == len(up) and all('还在读' not in t and '没有' not in t for t in pg.evaluate('told')), [early, calm, again, line(pg), pg.evaluate('told')])
    held = hold(pg, re.compile(r'/api/node-sessions$')); pg.reload(); pg.evaluate('look()'); slow = until(pg, lambda: '会话还在读' in line(pg), 6000); early = line(pg); held(); land(pg)
    check('连有几台机器都迟迟问不到：先摆别的，写明会话还在读，问到了补上', slow and '没有' not in early and until(pg, lambda: len(home(pg)) == len(up) and line(pg).startswith(f'有 {len(up)} 件要你动手。')), [early, line(pg)])
    held = hold(pg, '**/api/node-sessions?node=*'); pg.reload(); pg.evaluate('look()'); lost.clear(); until(pg, lambda: sum('?node=' in u for u in asked[-3:]) >= 2); pg.wait_for_timeout(300); pg.evaluate('look(false)'); cut = until(pg, lambda: len(lost) >= 2, 2000); held(); n = len(asked); pg.wait_for_timeout(700); quiet = len(asked) == n; pg.evaluate('look()'); land(pg)
    check('切到别的标签页：在路上的当场不等了，也不再问；切回来马上重读，不当成哪台没应答', cut and quiet and until(pg, lambda: len(home(pg)) == len(up)) and pg.get_by_test_id('home-talks-missed').count() == 0 and '没读到' not in line(pg), [cut, quiet, lost, line(pg)]); pg.context.close()
    ctl(down='甲'); pg = page(cfg['owner']); pg.goto(M + '/'); land(pg); gap = pg.get_by_test_id('home-talks-missed')
    check('有一台没读到：写明是哪台，不说「没有」；没接通的那台不提', until(pg, lambda: gap.count() == 1) and gap.inner_text() == near('甲') + ' 的会话这会儿没读到。' and '1 台机器的会话没读到' in line(pg) and '没有' not in line(pg), [gap.all_inner_texts(), line(pg)])
    ctl(up='甲'); pg.context.clear_cookies(); pg.context.add_cookies([{'name': 'session_id', 'value': cfg['person'], 'url': M}]); asked = []; pg.on('request', lambda r: '/api/node-sessions' in r.url and asked.append(r.url)); pg.evaluate("() => window.dispatchEvent(new Event('focus'))"); gone = until(pg, lambda: pg.get_by_test_id('home-talk').count() == 0 and gap.count() == 0, 9000); n = len(asked); pg.wait_for_timeout(1500)
    check('同一个浏览器换了人登录：列着的会话马上收走，也不再去问；角标也不留着上一个人的数', gone and len(asked) == n and '会话' not in line(pg) and '动手' not in line(pg) and pg.get_by_test_id('home-todo').count() == 0 and not pg.errors, [gone, asked[n:], line(pg), pg.errors])
    pg.context.close(); ctl(say=[41, 'back', 'h1', '[]']); ctl(say=[41, 'it', '停机单写好了。'], row=['甲', 41, {'status': 'idle'}]); ctl(row=['甲', 'claude-code:c2', {'waiting': []}])

    # —— 智能体请他办的事、等他点「允许」的：写清做什么、建议哪样、为什么、几点前，能当场办的当场办。点了先走开、留几秒撤回，再当他本人的话发进那个会话 ——
    sess = lambda n: n if isinstance(n, str) else cfg['talk'][:-12] + f'{n:012d}'; iso = lambda s: time.strftime('%Y-%m-%dT%H:%M:%S+08:00', time.gmtime(time.time() + s + 8 * 3600)); ms = lambda s: (time.time() + s) * 1000
    def ask_him(who, n, title, node='甲', **more): return agent(who, 'put', **{'node': cfg['sites'][node], 'session': sess(n), 'title': title, 'advice': '就按这个办', **more})   # 一个会话同时最多两件
    def fate_of(who=0): d = agent(who, 'list')['drafts'][0]; return [d.get(k) for k in ('state', 'picked', 'delivered', 'own')]
    heard = lambda: [[g['body']['text'], g['by'], g['body']['id'][-3:]] for g in ctl()['got'] if g['path'].endswith('/prompt')]
    def since(was): was = was[:]; return [h for h in heard() if h not in was or was.remove(h)]   # 收到的按节点分开列着，新来的不一定在最后
    card_of = lambda title: pg.get_by_test_id('home-todo-item').filter(has=pg.locator('.wm-decision-title', has_text=title)); says = lambda title: [x for x in card_of(title).inner_text().split('\n') if x][card_of(title).locator('.wm-ss-sign').count():]; press = lambda title, name: card_of(title).get_by_role('button', name=name, exact=True).click()
    asks_now = lambda: pg.locator('[data-testid=home-todo-item]:is([data-kind=entry], [data-kind=click]) .wm-decision-title').all_inner_texts(); toasts = lambda: ' '.join(pg.locator('.ant-message-notice').all_inner_texts()); total = lambda: [int(re.search(r'有 (\d+) 件要你动手', line(pg))[1]), int(pg.get_by_test_id('home-todo-n').inner_text()), int(badge(pg))]
    card = lambda text, who='planner', own='，本人点的': f'{text}\n（首页卡片，synthetic-{who} 放的{own}）'   # 卡片上点的，发进会话的末尾另起一行写着是谁放的；那台不认他本人的话，就没有「本人点的」
    STOP, KEYS, ALLOW = '给二号泵停机选个时段', '把备件柜的钥匙还回值班室', '「<b>合成</b>整理程序」（短码 K7QX-2M9D）想替你在这台上办事'
    ctl(clicks=[dict(id='p-0', kind='terminal', name='过了点的', since=ms(-700), until=ms(-1), link='/__dsh_a2a_nexus/?pairing=p-0'), dict(id='p-1', kind='terminal', name='<b>合成</b>整理程序', code='K7QX-2M9D', scope=['session.list', 'session.read'], days=90, since=ms(-120), until=ms(480), link='/__dsh_a2a_nexus/?pairing=p-1')])
    ask_him(1, 42, KEYS, why='夜班要领密封圈', steps=['到二楼值班室', '找值班的人登记一下', '钥匙挂回 3 号钩']); ask_him(0, 41, STOP, advice='今晚 23:00 到明早 5:00', why='<i>备件</i>到了，白天停一次要赔半天产量', by=iso(5 * 3600), answers=[{'label': '今晚停', 'text': '同意今晚 23:00 停机，按你的单子办'}, {'label': '改周末', 'text': '改到周六早上停，先盯着温度'}])
    pg = page(cfg['owner'], clock=True); pg.goto(M + '/'); land(pg); until(pg, lambda: len(asks_now()) == 3); was = total(); told_him = says(STOP)
    check('智能体请他办的事：哪个会话、此刻怎样、在哪台、谁放的、几点前、做什么、建议哪样、为什么，后面就是能点的回答；几步的写成几行；写的都当普通文字显示', card_of(STOP).locator('.wm-ss-sign').all_inner_texts() == ['空着'] and told_him[:2] + told_him[3:] == [NIGHT, near('甲') + ' · synthetic-planner 放的', STOP, '建议：今晚 23:00 到明早 5:00', '为什么：<i>备件</i>到了，白天停一次要赔半天产量', '今晚停', '改周末', '不用'] and re.fullmatch(r'(今天|明天) \d\d:\d\d 前', told_him[2]) is not None and says(KEYS)[4:] == ['建议：就按这个办', '为什么：夜班要领密封圈', '到二楼值班室', '找值班的人登记一下', '钥匙挂回 3 号钩', '办好了', '不用'], [told_him, says(KEYS)])
    check('有程序等他点「允许」的也在单子上：在哪台、谁、短码、要什么权限、管多久；名字是对方自己报的，只当文字；过了点的不列。有期限的都在前', says(ALLOW)[:2] + says(ALLOW)[3:] == [near('甲'), '要你点一次「允许」', ALLOW, '短码和它自己那边显示的一样，才点「允许」', '它要的权限：看会话清单、看会话内容，管 90 天', '去点「允许」'] and '分钟' in says(ALLOW)[2] and asks_now() == [ALLOW, STOP, KEYS] and [e.get_attribute('data-kind') for e in pg.get_by_test_id('home-todo-item').all()][:2] == ['click', 'entry'] and len(set(was)) == 1, [says(ALLOW), asks_now(), was])
    with pg.context.expect_page() as tab: card_of(ALLOW).get_by_role('link', name='去点「允许」').click()
    check('「去点「允许」」开在新标签页，直接到那台自己的那一行；这一页不动，也不替他点', until(pg, lambda: outside == [cfg['sites']['甲'] + '/__dsh_a2a_nexus/?pairing=p-1']) and pg.url == M + '/' and card_of(ALLOW).count() == 1, [outside, pg.url]); tab.value.close(); outside.clear()
    n = heard(); hint = card_of(STOP).get_by_role('button', name='今晚停', exact=True).get_attribute('title'); press(STOP, '今晚停'); pg.wait_for_timeout(500); gone = [STOP in asks_now(), toasts(), total()]; pg.get_by_test_id('undo-last').click(); back = until(pg, lambda: STOP in asks_now()); pg.clock.fast_forward(6_000); pg.wait_for_timeout(600)
    check('点了回答：这一件马上走开，三处的数一起少一件，写明要发的是哪一句；几秒里能撤回，撤回了就一个字都没发，还在原处等他', hint == '会发：' + card('同意今晚 23:00 停机，按你的单子办') and gone[0] is False and f'这就发给「{NIGHT}」：同意今晚 23:00 停机，按你的单子办' in gone[1] and gone[2] == [x - 1 for x in was] and back and since(n) == [] and total() == was and fate_of() == ['waiting', None, None, None], [hint, gone, back, since(n), fate_of()])
    # 亲不亲手，点下去那一刻就认定了：真发出去的时候，浏览器早就不算「刚点过」。快进页面的钟会被它当成有人在点，所以直接让它这么答
    press(STOP, '今晚停'); early = since(n); pg.evaluate("Object.defineProperty(navigator, 'userActivation', { value: { isActive: false }, configurable: true })"); pg.clock.fast_forward(5_100); until(pg, lambda: since(n) != []); pg.evaluate('delete navigator.userActivation')
    check('过了那几秒：悬停时写着的那一句一字不差、当他本人说的发进那个会话，末尾写着卡是谁放的、他本人点的；智能体查得到他点了哪个、送到了、是他本人点的', early == [] and until(pg, lambda: since(n) == [[card('同意今晚 23:00 停机，按你的单子办'), 1, '041']]) and until(pg, lambda: f'已经发给「{NIGHT}」' in toasts()) and fate_of() == ['sent', '今晚停', True, True] and STOP not in asks_now(), [early, since(n), toasts(), fate_of()]); ctl(say=[41, 'it', '好，今晚停。'], row=['甲', 41, {'status': 'idle'}])
    ask_him(0, 42, '点检表给谁签', answers=[{'label': '给班长', 'text': '点检表给夜班班长签'}]); ask_him(0, 41, '旧轴承留不留', answers=[{'label': '留一套', 'text': '旧轴承留一套，别的报废'}]); tick(); until(pg, lambda: len(asks_now()) == 4); n = heard()
    # 双击的第二下会落在顶上来的下一件上
    at = card_of('点检表给谁签').get_by_role('button', name='给班长').bounding_box(); pg.mouse.dblclick(at['x'] + at['width'] / 2, at['y'] + at['height'] / 2); pg.wait_for_timeout(700); twice = [asks_now(), len(since(n))]
    check('双击只算一下：顶上来的下一件不会跟着被点掉', twice == [[ALLOW, KEYS, '旧轴承留不留'], 0], twice)
    press('旧轴承留不留', '留一套'); soon = until(pg, lambda: [h[0] for h in since(n)] == [card('点检表给夜班班长签')], 3000); pg.reload(); flushed = until(pg, lambda: [h[:2] for h in since(n)] == [[card('点检表给夜班班长签'), 1], [card('旧轴承留一套，别的报废'), 1]]); land(pg)
    check('接着又点一件，前一件马上发出去；还没过那几秒就刷新、关掉，也照样发出去，不会悄悄没了', soon and flushed and until(pg, lambda: asks_now() == [ALLOW, KEYS]), [soon, since(n), asks_now()]); ctl(say=[42, 'it', '都记下了。'], row=['甲', 42, {'status': 'idle'}]); ctl(say=[41, 'it', '都记下了。'], row=['甲', 41, {'status': 'idle'}])
    lost = ask_him(0, 42, '领不领润滑脂', answers=[{'label': '领两桶', 'text': '润滑脂领两桶'}])['id']; tick(); until(pg, lambda: '领不领润滑脂' in asks_now()); n = heard(); ctl(down='甲'); press('领不领润滑脂', '领两桶'); pg.clock.fast_forward(5_100)
    shows = until(pg, lambda: '领不领润滑脂' in asks_now() and pg.locator('.ant-message-warning').count() == 1); why = toasts(); ctl(up='甲'); kept = fate_of(); agent(0, 'withdraw', draft=lost); pg.wait_for_timeout(700); press('领不领润滑脂', '领两桶'); pg.clock.fast_forward(5_100)
    check('没发成的回到单子上，写明为什么；点的时候智能体刚好收回了：说一声，不再摆着', shows and why != '' and '已经发给' not in why and kept == ['waiting', None, None, None] and until(pg, lambda: '这一份刚被收回，或者已经办了、过期了，这一下没有发出去。' in toasts()) and '领不领润滑脂' not in asks_now() and until(pg, lambda: pg.get_by_test_id('undo-last').count() == 0) and since(n) == [[card('润滑脂领两桶'), 1, '042']], [shows, why, kept, toasts(), asks_now(), since(n)])
    big = ask_him(0, 42, '密封圈先领哪一批', answers=[{'label': '先领旧的', 'text': '密封圈先领旧的那批'}])['id']; tick(); until(pg, lambda: '密封圈先领哪一批' in asks_now()); ctl(asleep=[[42, 'memory']]); press('密封圈先领哪一批', '先领旧的'); pg.clock.fast_forward(5_100)
    shows = until(pg, lambda: '这台内存不够，暂时叫不醒它。这件事还在单子上，过一会儿再点。先别去 DSH 打开它，会把整台拖停。' in toasts() and '密封圈先领哪一批' in asks_now()); kept = fate_of(); ctl(asleep=[]); agent(0, 'withdraw', draft=big); tick(); until(pg, lambda: '密封圈先领哪一批' not in asks_now())
    check('那台内存不够、叫不醒那个会话的：写明为什么、这件事还在单子上，不引他去 DSH 打开', shows and kept == ['waiting', None, None, None], [toasts(), kept, asks_now()])
    ask_him(0, 'claude-code:c2', '两家的报价选一家', answers=[{'label': '选南厂', 'text': '按南厂下样'}, {'label': '选北厂', 'text': '按北厂下样'}]); ask_him(1, 104, '名录里那两家留不留', node='乙', answers=[{'label': '先留着', 'text': '那两家先留着，下个月再看'}]); tick(); until(pg, lambda: len(asks_now()) == 4); proxied = says('名录里那两家留不留')[-1]; n = heard()
    press('两家的报价选一家', '选南厂'); pg.clock.fast_forward(5_100); kept = until(pg, lambda: '记下了。「采购比价」在这里说不了话，放这件事的智能体会来看你点了哪个。' in toasts()); at = [fate_of(), len(since(n))]; pg.wait_for_timeout(700); hinted = card_of('名录里那两家留不留').get_by_role('button', name='先留着', exact=True).get_attribute('title'); press('名录里那两家留不留', '先留着'); pg.clock.fast_forward(5_100)
    plainly = card('那两家先留着，下个月再看', 'keeper', '')
    check('那个会话在这里说不了话：点的是哪个照样记下，智能体来看；那台不认他本人的话：点之前就写明会当成代办，悬停时写着的和发出去的一样没有「本人点的」', kept and at == [['sent', '选南厂', False, True], 0] and proxied == '这台会当成代办的话' and hinted == f'会发：{plainly}' and until(pg, lambda: since(n) == [[plainly, 0, '104']]) and fate_of(1)[:3] == ['sent', '先留着', True], [kept, at, proxied, hinted, since(n), fate_of(1)])
    n = heard(); press(KEYS, '不用'); dropped = until(pg, lambda: KEYS not in asks_now() and fate_of(1)[0] != 'x'); state = [d['state'] for d in agent(1, 'list')['drafts'] if d.get('title') == KEYS]; pg.get_by_test_id('undo-last').click()
    check('不用办了：点「不用」就收起，智能体查得到；点错了「撤回」就回来', dropped and state == ['dropped'] and until(pg, lambda: KEYS in asks_now()) and [d['state'] for d in agent(1, 'list')['drafts'] if d.get('title') == KEYS] == ['waiting'] and since(n) == [], [dropped, state, asks_now()])
    # 鼠标停在单子上：新来的先接在最后，手上正要点的不跳走。这会儿也许还来了别的，也都在后面
    queue = lambda: pg.get_by_test_id('home-todo-item').evaluate_all("(all) => all.map((e) => (e.querySelector('.wm-decision-title') ?? e.querySelector('.wm-talk-who b') ?? e).innerText)")
    pg.locator('.wm-todos').hover(); placed_so = queue(); ask_him(0, 42, '马上要定的一件', by=iso(240), answers=[{'label': '定了', 'text': '马上定'}]); tick(); until(pg, lambda: '马上要定的一件' in asks_now()); under = queue(); pg.mouse.move(4, 4)
    check('鼠标停在单子上时谁都不挪位置，新来的接在最后；移开了再照期限排', len(placed_so) > 1 and under[:len(placed_so)] == placed_so and '马上要定的一件' in under[len(placed_so):] and until(pg, lambda: asks_now()[0] == '马上要定的一件'), [placed_so, under, asks_now()]); press('马上要定的一件', '不用'); until(pg, lambda: '马上要定的一件' not in asks_now()); pg.wait_for_timeout(700)
    ctl(row=['甲', 40, {'waiting': []}]); ask_him(1, 42, '给新来的席位开权限', link='/access'); ask_him(1, 40, '看一眼新的点检表，行就发出去', link='https://docs.synthetic.invalid/plan', text='点检表我看过了，就按这个发。'); tick(); until(pg, lambda: len(asks_now()) == 4)
    with pg.context.expect_page() as tab: card_of('看一眼新的点检表').get_by_role('link', name='打开 docs.synthetic.invalid').click()
    until(pg, lambda: outside != []); far = [outside[:], pg.url]; tab.value.close(); outside.clear(); inner = says('给新来的席位开权限')[-3:]; card_of('给新来的席位开权限').get_by_role('link', name='去「谁能做什么」').click(); stood = until(pg, lambda: pg.url == M + '/access'); pg.go_back(); land(pg)
    check('写了去处的：外面的网址写明是哪个网站，开在新标签页；市场自己的页面写页面名，就在这一页打开', far == [['https://docs.synthetic.invalid/plan'], M + '/'] and inner == ['去「谁能做什么」', '办好了', '不用'] and stood, [far, inner, stood])
    n = heard(); card_of('看一眼新的点检表').get_by_role('link', name='去看那句话').click(); top_card = pg.get_by_test_id('session-todo'); top_card.wait_for(); until(pg, lambda: opened(pg, '点检排班') and '点检表我看过了' in pg.locator('[data-composer-input]').inner_text()); there = [x for x in top_card.inner_text().split('\n') if x]
    check('附了一句话的：「去看那句话」到那个会话，事情写在窗口最上面，那句话已经在输入框里', there[0] == 'synthetic-keeper 放的' and there[2:] == ['看一眼新的点检表，行就发出去', '建议：就按这个办', '拟好的话放在下面的输入框里，看过再点「发出」。', '打开 docs.synthetic.invalid'] and pg.locator('[data-composer-input]').inner_text().strip('\n\u200b') == '点检表我看过了，就按这个发。' and row(pg, '点检排班').count() == 1, there)
    pg.locator('[data-composer-card] [aria-label*=发送]:visible').click(); check('他点了「发出」，这件事就办完了，窗口上面也收起', until(pg, lambda: [h[:2] for h in since(n)][-1:] == [['点检表我看过了，就按这个发。', 1]]) and until(pg, lambda: top_card.count() == 0), [since(n), top_card.all_inner_texts()]); ctl(say=[40, 'it', '发出去了。'], row=['甲', 40, {'status': 'idle'}])
    ask_him(0, 40, '下周的班次要不要一起排', answers=[{'label': '一起排', 'text': '下周的一起排'}]); tick(); top_card.wait_for(); n = heard(); top_card.get_by_role('button', name='一起排').click(); pg.clock.fast_forward(5_100)
    check('在会话窗口里也能直接点回答，和全景上一样', until(pg, lambda: [h[:2] for h in since(n)][-1:] == [[card('下周的一起排'), 1]]) and until(pg, lambda: top_card.count() == 0) and fate_of() == ['sent', '一起排', True, True], [since(n), fate_of()]); ctl(say=[40, 'it', '一起排好了。'], row=['甲', 40, {'status': 'idle', 'waiting': ask}])
    ctl(clicks=[]); pg.goto(M + '/'); land(pg); note = lambda: [t for t in pg.locator('.wm-home').inner_text().split('\n') if '这里还看不到' in t]; some = [ALLOW in asks_now(), note()]; ctl(clicks=None); pg.clock.fast_forward(31_000); until(pg, lambda: note() != some[1])
    check('他在那台点过了，这一条就走开；哪台还说不出有没有人在等「允许」，写明是哪台，不当成没有', some == [False, [near('乙') + ' 上有没有程序在等你点「允许」，这里还看不到，要等那边升级。']] and note() == ['有没有程序在等你点「允许」，这里还看不到，要等那边升级。'] and not pg.errors, [some, note(), pg.errors])
    for who in (0, 1): [agent(who, 'withdraw', draft=d['id']) for d in agent(who, 'list')['drafts'] if d['state'] == 'waiting']
    pg.context.close()

    # —— 在全景上直接答：会话问他的，写明了怎么回、或者旁边就有它的建议的，先看它说的整段再点；几件的各点各的，两样选一样的各一个按钮。发出去的写明答的是哪一件 ——
    STOCK = '备件台账对完了，312 行里有 9 行对不上，都是同一批轴承。\n\n- 账上写 40 套，货架上是 36 套\n- 领用单少了一张，日期在 12 月 19 日 <img src=x onerror="window.hit = 1">\n- 供方的送货单写的是 40 套，签收人和日期都齐 ![送货单](https://docs.synthetic.invalid/a.png)\n\n我建议按**「货架上的 36 套」**改账，**少的那张领用单**让库房补签，月底以前补齐就行。\n\n这样改可以吗？'
    ROLL = '名录对完了，一共 43 家。有两家半年没供过货，电话也换了，上一次到货还是六月的那批密封圈；另有一家改了名字，地址没变，已经把旧名字记在备注里，找起来两个名字都认得。\n\n剩下的 40 家都照旧，联系人也核过一遍，缺电话的 3 家补上了，传真号都不用了，已经清掉。\n\n建议把那两家先从名录里拿掉，资料留着，以后要用再加回来。\n\n先拿掉可以吗？'
    TWO_STOPS = '停机的两件事都备好了：\n\n1. 三号泵今晚停两小时换密封，班组已经排开。同意就回「今晚停」。\n2. 备用泵的保养往后挪到周五，不影响生产。同意就回「周五做」。'
    NOTED, FAR_ONE, ANSWERED, HERE_IS = '两家报价差 8%，选哪家？建议选近的那家。', '装配图校对', '「这样改可以吗？」：按你推荐的做', '备件领用登记'
    in_todo = lambda name: pg.get_by_test_id('home-todo-item').filter(has=pg.locator('.wm-talk-who b', has_text=re.compile(f'^{name}$'))); offers = lambda name: in_todo(name).locator('.wm-decision-actions .ant-btn').all_inner_texts(); reply_to = lambda name, what: in_todo(name).get_by_role('button', name=what, exact=True).click(); body_of = lambda name: in_todo(name).get_by_test_id('todo-whole')
    ctl(ahead=0, row=['甲', 40, {'waiting': []}])
    for n, who, what in [(41, '停机的事准备一下。', TWO_STOPS), (104, '把名录对一遍。', ROLL), (42, '把备件台账对一遍。', STOCK)]: ctl(say=[n, 'they', who, 'user']); ctl(say=[n, 'it', what]); time.sleep(.02)
    pg = page(cfg['owner'], clock=True); pg.goto(M + '/'); land(pg); in_todo(HERE_IS).wait_for(); was, n = total(), heard()
    drawn = body_of(HERE_IS).evaluate("(e) => [e.querySelectorAll('li').length, [...e.querySelectorAll('strong')].map((b) => b.textContent).join('、'), e.querySelectorAll('img').length, e.innerText.includes('**'), window.hit ?? null, e.innerText.trim().endsWith('这样改可以吗？')]")
    check('会话问他的、旁边就有它自己的建议：最前那件自己摊开，它说的整段照排版摆着，按钮在下面；写的网页不执行，外面的图不去取；整张单子还是只有一个主按钮', pg.get_by_test_id('home-todo-item').first.locator('.wm-talk-who b').inner_text() == HERE_IS and drawn == [3, '「货架上的 36 套」、少的那张领用单', 0, False, None, True] and offers(HERE_IS) == ['按你推荐的做', '去回话', '不用管了'] and pg.locator('.wm-home').locator('.wm-go-btn, .ant-btn-primary').all_inner_texts() == ['按你推荐的做'] and outside == [], [drawn, offers(HERE_IS), outside, home(pg)])
    shut = [offers('供应商名录整理'), in_todo('供应商名录整理').locator('.wm-decision-title').inner_text(), body_of('供应商名录整理').count()]; reply_to('供应商名录整理', '看它说的全文')
    check('长的、不在最前的先收着，只写问的那一句：看过全文才有回答的按钮；那台不认他本人的话，点之前写明会当成代办', shut == [['看它说的全文', '去回话', '不用管了'], '先拿掉可以吗？', 0] and '传真号都不用了' in body_of('供应商名录整理').inner_text() and offers('供应商名录整理') == ['按你推荐的做', '去回话', '不用管了'] and '这台会当成代办的话' in in_todo('供应商名录整理').inner_text(), [shut, offers('供应商名录整理'), in_todo('供应商名录整理').inner_text()[-60:]])
    reply_to(HERE_IS, '按你推荐的做'); pg.wait_for_timeout(500); gone = [in_todo(HERE_IS).count(), toasts(), total(), HERE_IS in [r[0] for r in home(pg, 'unread')]]; pg.get_by_test_id('undo-last').click(); back = until(pg, lambda: offers(HERE_IS)[:1] == ['按你推荐的做']); pg.clock.fast_forward(6_000); pg.wait_for_timeout(700)
    check('点了先走开，写明要发的是哪几个字、答的是哪一句，三处的数一起少一件；撤回了就一个字都没发，还在原处', gone[0] == 0 and f'这就发给「{HERE_IS}」：{ANSWERED}' in gone[1] and gone[2] == [x - 1 for x in was] and not gone[3] and back and since(n) == [] and total() == was, [gone, back, since(n), total()])
    hint = in_todo(HERE_IS).get_by_test_id('todo-reply').get_attribute('title'); reply_to(HERE_IS, '按你推荐的做'); pg.evaluate("Object.defineProperty(navigator, 'userActivation', { value: { isActive: false }, configurable: true })"); pg.clock.fast_forward(5_100); until(pg, lambda: since(n) != []); pg.evaluate('delete navigator.userActivation'); done = until(pg, lambda: f'已经发给「{HERE_IS}」' in toasts()); pg.wait_for_timeout(400)
    check('过了那几秒：悬停时看得到的那几个字一字不差、当他本人的话发进那个会话；单子上不再有它，也不转去「说完了你还没看」；浏览器里不留它说的话', hint == f'会发：{ANSWERED}' and since(n) == [[ANSWERED, 1, '042']] and done and in_todo(HERE_IS).count() == 0 and HERE_IS not in [r[0] for r in home(pg, 'unread')] and '轴承' not in pg.evaluate("localStorage.getItem('wm.sessions')"), [hint, since(n), toasts(), home(pg), home(pg, 'unread')]); ctl(say=[42, 'it', '好，改好了。'])
    choices, send_it = in_todo(NIGHT).get_by_test_id('todo-say'), in_todo(NIGHT).get_by_test_id('todo-reply'); fresh_look = [in_todo(NIGHT).locator('.wm-decision-title').inner_text(), choices.all_inner_texts(), send_it.is_disabled()]; choices.last.click(); one_of = [send_it.inner_text(), send_it.get_attribute('title')]; choices.first.click(); n = heard(); pg.wait_for_timeout(700); label = send_it.inner_text(); send_it.click(); pg.clock.fast_forward(5_100)
    LINES = ['「1. 三号泵今晚停两小时换密封，班组已经排开。同意就回『今晚停』。」：今晚停', '「2. 备用泵的保养往后挪到周五，不影响生产。同意就回『周五做』。」：周五做']
    check('两件各有各的回答：写明有几件，各是一个能选上的，没选不能发；只选一件的，写明答的是那一件；两件一起答，一行一件', fresh_look == ['有 2 件等你答', ['今晚停', '周五做'], True] and one_of == ['发出', '会发：' + LINES[1]] and label == '发出这 2 句' and until(pg, lambda: since(n) == [['\n'.join(LINES), 1, '041']]), [fresh_look, one_of, label, since(n)])
    ctl(say=[41, 'it', '停机单改好了。点检表要不要加一栏温度？回「加」或者「不加」，我接着排。']); pg.clock.fast_forward(31_000); either = until(pg, lambda: offers(NIGHT) == ['加', '不加', '去回话', '不用管了']); n = heard(); pg.wait_for_timeout(700); reply_to(NIGHT, '不加'); pg.clock.fast_forward(5_100)
    check('写着回这个或者那个的：两个按钮并排，点哪个就发哪个', either and until(pg, lambda: since(n) == [['「点检表要不要加一栏温度？回『加』或者『不加』，我接着排。」：不加', 1, '041']]), [either, offers(NIGHT), since(n)]); ctl(say=[41, 'it', '好，不加。'])
    # 别的电脑上开着的窗口，它自己记着等他定的一件：头一次要去那台点「允许」；那台要等它自己收起来，回过了先不再提
    clock_of, noted_at = lambda: pg.evaluate('Date.now()'), ms(-300); far_row = lambda **k: ctl(ahead=clock_of() - time.time() * 1000, heard=True, away={'can': ['read', 'say'], 'waiting': [{'what': NOTED, 'since': noted_at}], **k}); reread = lambda: (pg.clock.fast_forward(31_000), pg.wait_for_timeout(500))
    far_row(); ctl(say=['claude-code:c4', 'they', '先按总图改。', 'user'])   # 它在记录里问过的一句，他早回过了
    far_row(delivery='native', said={'text': '两家都报了。\n\n还等你一句：选哪家？', 'at': ms(-200)}); reread(); there = until(pg, lambda: offers(FAR_ONE) == ['按你推荐的做', '去回话'])
    says = in_todo(FAR_ONE).locator('.wm-decision-actions .wm-ss-quiet').all_inner_texts(); check('走会话之间那条管道的窗口：点之前写明那边会当成别的会话说的', says == ['它会当成别的会话说的，要拍板的话请到窗口里说。'], says); n = heard(); reply_to(FAR_ONE, '按你推荐的做'); pg.clock.fast_forward(5_100)
    held_back = until(pg, lambda: in_todo(FAR_ONE).count() == 1 and pg.locator('.ant-message-warning').count() == 1); why = toasts(); ctl(allow=True); n = heard(); pg.wait_for_timeout(700); reply_to(FAR_ONE, '按你推荐的做'); pg.clock.fast_forward(5_100); through = until(pg, lambda: f'已经发给「{FAR_ONE}」' in toasts()) and since(n) == [[f'「{NOTED}」：按你推荐的做', 1, ':c4']]
    check('别的电脑上开着的窗口也答得了：没送过去的回到单子上，写明去那台点「允许」、短码是什么；点过再答就打进去了', there and held_back and '第一次从这个浏览器对它说话，这句没有送过去' in why and '短码 HKMQ' in why and through, [there, held_back, why, since(n), offers(FAR_ONE)])
    reread(); quiet_now, told_marks = in_todo(FAR_ONE).count(), pg.evaluate("() => Object.keys(JSON.parse(localStorage.getItem('wm.sessions')).seen).filter((k) => k.includes(' told ')).length"); ctl(live=['claude-code:c4', None]); far_row(said={'text': '近的那家下周才有货，先记下。', 'at': clock_of() + 1_000}); pg.clock.fast_forward(2_000); reread()
    check('回过的那一件，那台还没收起来也不再提；它后来又说了话、那一件还挂着的，再摆出来，写明几点回过它，不再给现成的回答', quiet_now == 0 and told_marks == 1 and until(pg, lambda: in_todo(FAR_ONE).count() == 1) and re.search(r'你 (\S+ )?\d\d:\d\d 回过它，它还挂着', in_todo(FAR_ONE).inner_text()) is not None and in_todo(FAR_ONE).get_by_test_id('home-talk').count() == 1 and in_todo(FAR_ONE).get_by_role('button').count() == 0, [quiet_now, told_marks, in_todo(FAR_ONE).all_inner_texts()])
    n = heard(); reply_to('供应商名录整理', '按你推荐的做'); pg.reload(); left_page = until(pg, lambda: [h[:2] for h in since(n)] == [['「先拿掉可以吗？」：按你推荐的做', 0]])
    check('还没过那几秒就刷新、关掉：照样发出去，不会悄悄没了', left_page and not pg.errors, [since(n), pg.errors]); pg.context.close(); ctl(ahead=0, away=None, say=[104, 'it', '好，拿掉了。'])
    for w, h in [(1366, 768), (1093, 614)]:
        ctl(say=[42, 'they', '再对一遍。', 'user']); ctl(say=[42, 'it', STOCK]); ctl(say=[41, 'they', '停机的事准备一下。', 'user']); ctl(say=[41, 'it', TWO_STOPS])
        pg = page(cfg['owner'], w, h); pg.goto(M + '/'); land(pg); in_todo(NIGHT).wait_for(); in_todo(NIGHT).get_by_test_id('todo-say').first.click(); until(pg, lambda: offers(HERE_IS) != []); offers(HERE_IS)[:1] == ['看它说的全文'] and reply_to(HERE_IS, '看它说的全文'); pg.wait_for_timeout(300)
        spot = pg.evaluate("() => { const r = (e) => e.getBoundingClientRect(), m = document.querySelector('.wm-main'); return [m.scrollWidth - m.clientWidth, ...[...document.querySelectorAll('.wm-told')].map((e) => { const acts = e.parentElement.querySelector('.wm-decision-actions'); return [e.scrollWidth <= e.clientWidth, r(acts).top >= r(e).bottom, Math.round(r(acts.firstElementChild).left - r(e).left)] })] }"); tiny, pale = pg.evaluate(SMALL, '.wm-main'), pale_in_both(pg, '.wm-main')
        check(f'{w}×{h}：全文和能选的几件都摊开以后，按钮就在它们下面、左边对齐；不横着滚，点得中，浅色深色都看得清', spot == [0, [True, True, 0], [True, True, 0]] and tiny == [] and pale == [], [spot, tiny[:6], pale[:6]]); pg.context.close()
    for n, words in [(42, '好，改好了。'), (41, '好，都照办。')]: ctl(say=[n, 'they', '都照办。', 'user']); ctl(say=[n, 'it', words]); time.sleep(.02)
    ctl(row=['甲', 40, {'waiting': ask}])

    # —— 两档桌面视口，再加一档宽屏 ——
    for t, s in [(-300_000, ['they', '库里还剩几套？', 'user']), (-299_000, ['it', '我看一下。', {'calls': [['n2', 'read', {'file_path': '/备件/库存.csv'}]]}]), (-290_000, ['back', 'n2', '214 件'])]: ctl(ahead=t, say=[42, *s])
    LONG = '轴承寿命试算：十二套轴承按三种转速、两种载荷各算一遍，再和上一年换下来的记录对一遍，差得多的单列出来'
    ctl(ahead=0, goal=True); ctl(row=['甲', 43, {'name': LONG}]); ctl(bench=True); put('\n'.join(f'{i + 1}. 第 {i + 1} 号泵：按上个月的振动值和轴承温度重算周期，差得超过三天的单列出来。' for i in range(20))); ctl(say=[44, 'it', TASK + '\n建议改成：先发**五台**，缺温度的三台下周一补发，不等齐了再发，月底以前都补上，补完再贴到值班室墙上。' + BODY])
    ctl(say=[104, 'it', TASK + '\n建议改成：先并**同名**的，剩下的下周再说。' + BODY])
    long = '。停机前先把二号泵切上去，值班的每小时看一次轴承座温度，涨过两度就提前停' ; choose('w1', WHEN.replace('备件已经到现场', '备件已经到现场' + long).replace('每小时看一次温度', '每小时看一次温度' + long).replace('哪个时段停下来检查？', '联轴器一侧有异响，备件和人都对过了，哪个时段停下来检查？'), SETS)
    for w, h in [(1366, 768), (1093, 614), (1920, 940)]:
        pg = page(cfg['owner'], w, h); pg.goto(M + '/sessions'); said(pg).first.wait_for(); pg.locator('.wm-ss-scroll .wm-state-card').first.wait_for()  # 会话可能比清单先打开
        pg.add_style_tag(content='::-webkit-scrollbar { width: 15px; height: 15px }')  # Windows 上滚动条要占地方，苹果电脑上不占
        if h == 768:
            # 两段、六张都写满两行字：段标题、卡片、间隔加起来不超过清单的高度
            tall = pg.evaluate("() => { const h = (s) => Math.max(...[...document.querySelectorAll(s)].map((e) => e.offsetHeight)); return [document.querySelector('.wm-ss-scroll').clientHeight, h('.wm-ss-scroll div.wm-ss-part'), h('.wm-state-card:not(:has(.wm-ss-do))'), parseFloat(getComputedStyle(document.querySelector('.wm-ss-scroll ul')).rowGap)] }")
            check(f'{w}×{h}：清单一屏放得下六张完整的卡片', tall[2] > 60 and 2 * tall[1] + 6 * tall[2] + 4 * tall[3] <= tall[0], tall)
        ctl(row=['甲', 1, {'status': 'running'}]); row(pg, '巡检记录整理').click(); said(pg).first.wait_for(); machine(pg, near('甲')); pg.wait_for_timeout(500)
        # 字有没有写全：格子里的字按它自己的字体量一遍，再加上右边的箭头、叉占的地方
        LINE = "() => { const boxes = [...document.querySelectorAll('.wm-ss-find > :not(a)')], r = boxes.map((e) => e.getBoundingClientRect()), a = document.querySelector('.wm-ss-find > a')?.getBoundingClientRect(), ink = document.createElement('canvas').getContext('2d'); const fits = boxes.map((e) => { const t = e.querySelector('.ant-select-selection-item, .ant-select-selection-placeholder') ?? e.querySelector('input'), c = getComputedStyle(t); ink.font = c.font; const marks = t.querySelector('.wm-harness-picked'); return marks ? marks.scrollWidth <= marks.clientWidth && [...marks.children].every((k) => k.getBoundingClientRect().right <= e.getBoundingClientRect().right - 21) : ink.measureText(t.placeholder ?? t.innerText).width <= t.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) + 0.5; }); return [new Set(r.map((b) => b.top)).size, r.slice(1).every((b, i) => b.left - r[i].right >= 4), fits, a ? [a.top >= r[0].bottom, Math.abs(a.left - r[0].left) < 1, Math.abs(a.right - r.at(-1).right) < 1] : []] }"
        line = pg.evaluate(LINE); pg.locator('[data-testid=sessions-machine] .ant-select-clear').click(); open_sources(pg)
        for name in ('DSH', 'Claude Code', 'Codex'): src_row(pg, name).click()
        open_sources(pg, False); three = pg.evaluate(LINE); marks = src_picked(pg)[2]; all_sources(pg); none = pg.evaluate(LINE); machine(pg, near('甲'))
        check(f'{w}×{h}：机器、来源、按名字找在一行，字和标志都摆得全；选了机器，「打开这台」在下一行，一样宽', line == [1, True, [True] * 3, [True] * 3] and three == none == [1, True, [True] * 3, []] and len(marks) == 3, [line, three, none, marks])
        check(f'{w}×{h}：标题那一行的五个按钮都在右边一行，不把名字和状态挤没了', pg.locator('.wm-ss-head .ant-btn').count() == 5 and title_row(pg)['acts'] and title_row(pg)['state'] <= 40 and title_row(pg)['high'] <= 82, title_row(pg))
        inside = pg.evaluate("() => ['[data-composer-card]', '[data-testid=session-phrases]'].every((s) => { const r = document.querySelector(s).getBoundingClientRect(); return r.top > 0 && r.bottom <= innerHeight && r.right <= innerWidth })")
        check(f'{w}×{h}：说话框和常用的话不用滚就看得见，页面不横着滚', inside and pg.evaluate("() => { const m = document.querySelector('.wm-main'); return m.scrollWidth <= m.clientWidth && m.scrollHeight <= m.clientHeight + 1 }"))
        edge = pg.evaluate("() => { const at = (s) => document.querySelector(s).getBoundingClientRect().bottom; return at('[data-conversation-scroll]') - at('[data-composer-card]') }")
        check(f'{w}×{h}：输入框的下边线和滚动区的边隔着 1 像素，翻上去看时不会被切掉', edge >= 0.9, edge)
        # 上游把这一栏限在 680～920 宽、居中。这里跟着窗口走：输入框、常用的话左右对齐，表格用满，字一行到 960 为止
        col = pg.evaluate("() => { const r = (e) => { const b = (typeof e === 'string' ? document.querySelector(e) : e).getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right)] }, wide = (e) => Math.round(e.getBoundingClientRect().width), box = r('.wm-ss-chat'), card = r('[data-composer-card]'), flow = r('[data-chat-flow]'); return { sides: [card[0] - box[0], box[1] - card[1]], phrase: r('[data-testid=session-phrases] button')[0] - card[0], flow: [flow[0] - card[0], card[1] - flow[1]], table: Math.max(...[...document.querySelectorAll('.wm-chat-answer table')].map(wide)) - (flow[1] - flow[0]), text: Math.max(...[...document.querySelectorAll('.wm-chat-answer > * > p')].map(wide)), room: flow[1] - flow[0], handles: [...document.querySelectorAll('[data-width-handle]')].filter((e) => wide(e)).length } }")
        check(f'{w}×{h}：聊天那一栏跟着窗口宽，表格用满，字一行不超过 960，输入框和常用的话左边对齐', max(col['sides']) <= 36 and col['phrase'] == 0 and col['flow'] == [8, 8] and col['table'] == 0 and col['text'] == min(col['room'], 960) and col['handles'] == 0, col)
        small = pg.evaluate(SMALL, '.wm-main')
        check(f'{w}×{h}：点得到的地方都不小于 32×32', small == [], small)
        pale = pale_in_both(pg, '.wm-main')
        check(f'{w}×{h}：字和图标都看得清，浅色深色都是', pale == [], pale[:6])
        table = said(pg).locator('table'); table.hover(); wide = table.evaluate("(t) => [t.rows[0].cells.length, t.parentElement.scrollWidth - t.parentElement.clientWidth, getComputedStyle(t.parentElement).overflowX, Math.min(...[...t.rows[0].cells].map((c) => c.clientWidth))]")
        pg.locator('[data-chat-flow-kind=turn-process] button', has_text='用时 4分0秒').click(); pg.wait_for_timeout(200)
        unfold(pg, 'button[data-process-activity]'); unfold(pg, '[data-step-process-body]:not([hidden]) [role=button]')
        small, pale = pg.evaluate(SMALL, '.wm-ss-chat'), pale_in_both(pg, '.wm-ss-chat')
        check(f'{w}×{h}：每一步都点开以后，点得到的地方还是不小于 32×32，字和图标浅色深色都看得清，也不横着滚', steps(pg).count() > 10 and small == [] and pale == [] and pg.evaluate("() => { const s = document.querySelector('[data-conversation-scroll]'); return s.scrollWidth <= s.clientWidth }"), [steps(pg).count(), small[:6], pale[:6]])
        check(f'{w}×{h}：七列的表不用横着滚就看得全，最窄的一列也放得下四个字；真放不下的，横滚条一直在', wide[:3] == [7, 0, 'auto'] and wide[3] >= 52, wide)
        row(pg, '备件领用登记').click(); until(pg, lambda: left(pg)); pg.wait_for_timeout(300)
        small, pale = pg.evaluate(SMALL, '.wm-main'), pale_in_both(pg, '.wm-main')
        check(f'{w}×{h}：没答完就停了的那个：「不用管了」和另外两个按钮在一行，点得中；那几个字浅色深色都看得清', left(pg) == ['「库里还剩几套？」\n这句还没有回答，那一轮停了'] and pg.get_by_test_id('session-let-go').is_visible() and title_row(pg)['acts'] and title_row(pg)['state'] <= 40 and title_row(pg)['high'] <= 62 and small == [] and pale == [], [left(pg), title_row(pg), small[:6], pale[:6]])
        above = lambda k: pg.evaluate("(k) => { const e = document.querySelector(`[data-testid=seat-conversation-${k}]`).getBoundingClientRect(), c = document.querySelector('[data-composer-card]').getBoundingClientRect(), s = document.querySelector('[data-conversation-scroll]').getBoundingClientRect(); return [Math.round(e.height), e.bottom <= c.top, c.bottom <= innerHeight && e.top >= s.top] }", k)
        row(pg, NIGHT).click(); part('choice').wait_for(); pg.wait_for_timeout(300); at, small, pale = above('choice'), pg.evaluate(SMALL, '[data-composer-seat]'), pale_in_both(pg, '.wm-ss-chat'); talk = pg.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return [Math.round(r('[data-composer-seat]').top - r('.wm-ss-chat').top), r('[data-testid=session-phrases]').bottom <= innerHeight] }"); part('choice').locator('button.wm-chat-option').first.click(); pg.wait_for_timeout(200); filled = above('choice')
        check(f'{w}×{h}：它让他选的题目摆在输入框上面，长了自己滚，不把输入框顶出去，对话至少还露着三行；点得中，浅色深色都看得清；点过了、框里有字也一样', 120 <= at[0] <= 354 and at[1:] == [True, True] and talk[0] >= 60 and talk[1] and small == [] and pale == [] and pale_in_both(pg, '.wm-chat-choice') == [] and filled[1:] == [True, True], [at, talk, filled, small[:6], pale[:6]])
        for name, node, k, tall in [(LONG, '甲', 'goal', 32), ('备件库存核对', '乙', 'proxy', 24), ('润滑周期表', '甲', 'draft', 32)]:
            machine(pg, near(node)); row(pg, name).click(); pg.get_by_test_id('seat-conversation-' + k).wait_for(); pg.wait_for_timeout(300)
            # 长草稿把输入框撑高了：量法要把目标滚到正中，正中被输入框盖着。这时只量输入框这一块，整个窗口在下面草稿摆在旁边时量。
            # 先滚到底再量：没在底下时浮着的「回到最新」会盖住滚到正中的那几个。光标也先离开输入框：在里面时下面不留边，滚到正中的会挨着输入框
            at, small, pale = above(k), pg.evaluate(SMALL, '[data-composer-seat]' if k == 'draft' else '.wm-ss-chat'), pale_in_both(pg, '.wm-ss-chat')
            check(f'{w}×{h}：输入框上面的「{dict(goal='恢复目标', proxy='当成代办', draft='谁替你拟的')[k]}」那一行只占一行，不挡输入框，也没被顶出去，点得中，浅色深色都看得清', at[0] <= tall and at[1:] == [True, True] and small == [] and pale == [], [at, small[:6], pale[:6]])
            if k == 'draft':
                words, box = pg.get_by_test_id('seat-conversation-draft').inner_text(), pg.locator('[data-composer-input]'); shown = pg.evaluate("() => { const s = document.querySelector('[data-input-scroll]'); return [s.scrollTop, s.scrollHeight > s.clientHeight] }")
                wipe(pg); pg.get_by_role('button', name='放进输入框').wait_for(); pg.evaluate("() => { document.activeElement.blur(); const s = document.querySelector('[data-conversation-scroll]'); s.scrollTop = s.scrollHeight }"); pg.wait_for_timeout(300); at, small, pale = above(k), pg.evaluate(SMALL, '.wm-ss-chat'), pale_in_both(pg, '.wm-ss-chat')
                check(f'{w}×{h}：长的草稿从头一行露起，写明多少字；摆在旁边的只露开头，也只占一行', re.search(r'共 \d+ 字，看完再发', words) is not None and shown == [0, True] and at[0] <= tall and at[1:] == [True, True] and small == [] and pale == [], [words, shown, at, small[:6], pale[:6]])
                # 窗口最上面的「当前任务」：没点过的，矮的窗口先收着
                rows_of = lambda: pg.evaluate("() => [...document.querySelectorAll('.wm-ss-task > div > div')].map((e) => Math.round(e.getBoundingClientRect().height))"); first = rows_of(); small, pale = pg.evaluate(SMALL, '.wm-ss-task'), pale_in_both(pg, '.wm-ss-task')
                check(f'{w}×{h}：「当前任务」{'先收着，只露两行' if h < 700 else '摊开着，一件一行'}；点得中，浅色深色都看得清', first == ([32, 32] if h < 700 else [24, 24, 24, 24, 32]) and small == [] and pale == [], [first, small[:6], pale[:6]])
                # 都摊开、长的草稿也放进框里：窗口再矮，它自己滚，「发出」、常用的话、「收起」还在窗口里
                tap = pg.get_by_test_id('session-task-open' if h < 700 else 'session-task-full'); tap.count() and tap.click(); pg.get_by_role('button', name='放进输入框').click(); pg.wait_for_timeout(400)
                fits = pg.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), pane = r('[data-testid=session-window]'), send = r('[data-composer-card] [aria-label*=发送]'), chat = r('.wm-ss-chat'), fold = r('[data-testid=session-task-fold]'); return { chat: Math.round(chat.height), talk: Math.round(r('[data-composer-seat]').top - chat.top), block: Math.round(r('.wm-ss-task').height), send: send.bottom <= chat.bottom && send.top >= chat.top, words: r('[data-testid=session-phrases]').bottom <= pane.bottom + 1, fold: fold.top >= pane.top && fold.bottom <= chat.top, wide: [...document.querySelectorAll('.wm-ss-task, .wm-ss-task > div')].every((e) => e.scrollWidth <= e.clientWidth) } }"); small = pg.evaluate(SMALL, '.wm-ss-task')
                check(f'{w}×{h}：四行都写全、框里又是长草稿：对话至少还露着三行，「发出」、常用的话、「收起」都看得见，不横着滚', fits['talk'] >= 60 and fits['block'] >= 60 and all(fits[k] for k in ('send', 'words', 'fold', 'wide')) and small == [], [fits, pg.get_by_test_id('session-todo').all_inner_texts(), small[:6]])
            if k == 'goal':
                bar = title_row(pg)
                check(f'{w}×{h}：名字很长也只占一行，放不下的截断，悬停看全名；按钮还在右边，不掉到下一行', bar['full'] == LONG and (bar['cut'] or w > 1093) and bar['name'] >= 150 and bar['acts'] and bar['high'] <= 62, bar)
            if k == 'proxy':
                two = pg.get_by_test_id('session-row-do').get_by_role('button'); small, pale = pg.evaluate(SMALL, '.wm-ss-scroll'), pale_in_both(pg, '.wm-ss-scroll')
                check(f'{w}×{h}：清单上的「就按这个」「改」一直看得见，点得中，浅色深色都看得清，清单不横着滚', two.all_inner_texts() == ['就按这个', '改'] and two.last.is_visible() and small == [] and pale == [] and pg.evaluate("() => { const s = document.querySelector('.wm-ss-scroll'); return s.scrollWidth <= s.clientWidth }"), [two.all_inner_texts(), small[:6], pale[:6]])
        # 全景：四种都在这一张单子上——会话在等的、智能体请他办的、等他点「允许」的、等他拍板的；下面是说完了没看的会话，一行一个
        ask_him(0, 'claude-code:c2', '两家轴承的报价选一家，选定了我今天就把样品单发过去，月底以前能到货', advice='南厂：贵一点，七天能到，坏了包换', why='库里只剩两套，再等三周二号泵就没有备件可换；北厂便宜百分之八，可是要等三周，上回还发错过型号', by=iso(3 * 3600), answers=[{'label': '就按南厂下样', 'text': '按南厂下样'}, {'label': '等北厂的', 'text': '等北厂的'}, {'label': '两家各要一套', 'text': '两家各要一套'}])
        ask_him(1, 104, '把名录贴到值班室', node='乙', why='夜班打电话要用', link='https://docs.synthetic.invalid/list', steps=['打印两份，一份贴在值班室门后面，一份放进交接本', '旧的那张撕下来'])
        ctl(clicks=[dict(id='p-2', kind='terminal', name='合成整理程序', code='K7QX-2M9D', scope=['session.list', 'session.read', 'session.prompt', 'session.owner-voice'], days=90, since=ms(-60), until=ms(500), link='/__dsh_a2a_nexus/?pairing=p-2')])
        pg.evaluate("() => { const m = JSON.parse(localStorage.getItem('wm.sessions')); localStorage.setItem('wm.sessions', JSON.stringify({ ...m, since: Date.now() - 59 * 3600000 })) }"); pg.route(re.compile(r'/api/attention$'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'items': todo, 'counts': {'total': 2}, 'sources': {}}))); pg.goto(M + '/'); land(pg); until(pg, lambda: len(asks_now()) == 3)
        if pg.get_by_test_id('home-todo-more').count(): pg.get_by_test_id('home-todo-more').click()
        seen_at = pg.evaluate("() => { const r = (e) => e.getBoundingClientRect(), all = (s) => [...document.querySelectorAll(s)], items = all('[data-testid=home-todo-item]'), news = all('[data-testid=home-talks-unread] [data-testid=home-talk]'), m = document.querySelector('.wm-main'), wide = (l, s) => Math.min(...l.map((e) => Math.round(r(e.querySelector(s)).width))); return { kinds: [...new Set(items.map((e) => e.dataset.kind))].sort().join(), high: Math.max(...items.map((e) => Math.round(r(e).height))), right: new Set(items.map((e) => Math.round(r(e.querySelector('.wm-decision-actions, .wm-go-btn, .wm-talk-go')).right))).size, whole: items.filter((e) => r(e).bottom <= innerHeight).length, words: wide(items, '.wm-talk-said, .wm-decision-title'), news: [...new Set(news.map((e) => Math.round(r(e).height)))].join(), said: wide(news, '.wm-talk-said'), go: new Set(news.map((e) => Math.round(r(e.lastElementChild).left))).size, over: m.scrollWidth - m.clientWidth, lead: all('.wm-home :is(.wm-go-btn, .ant-btn-primary)').length } }"); small, pale = pg.evaluate(SMALL, '.wm-main'), pale_in_both(pg, '.wm-main')
        check(f'{w}×{h}：四种都在「要你动手」这一张单子上，按钮都在右边对齐、整张只有一个主按钮，头三件不用滚就看得全，写得长的也不撑成一大块；说完了没看的一个占一行；不横着滚，点得中，浅色深色都看得清', seen_at['kinds'] == 'click,decide,entry,talk' and seen_at['lead'] == 1 and seen_at['right'] == 1 and seen_at['whole'] >= 3 and seen_at['high'] <= 200 and seen_at['words'] >= 300 and seen_at['news'] == '48' and seen_at['said'] >= 200 and seen_at['go'] == 1 and seen_at['over'] <= 0 and small == [] and pale == [], [seen_at, small[:6], pale[:6]])
        ctl(clicks=None); [agent(who, 'withdraw', draft=d['id']) for who in (0, 1) for d in agent(who, 'list')['drafts'] if d['state'] == 'waiting' and d.get('title')]
        pg.context.close()

    # —— 普通员工 ——
    n = -1
    while n != (n := ctl()['reads']): time.sleep(.4)   # 前几页关掉时还在路上的那一次先落地
    pg = page(cfg['person']); asked = []
    pg.on('request', lambda r: asked.append(r.url) if 'node=' in r.url or '/drafts' in r.url else None)
    any_of = []; pg.on('request', lambda r: '/api/node-sessions' in r.url and any_of.append(r.url))
    pg.goto(M + '/'); pg.wait_for_selector('[data-testid=wm-side]'); pg.wait_for_timeout(500)
    check('普通员工：菜单里没有「会话」，全景上也没有，一条请求都不发', pg.locator('nav[aria-label="工作"] .wm-nav-item', has_text='会话').count() == 0 and pg.get_by_test_id('home-talk').count() == pg.get_by_test_id('home-todo').count() == 0 and any_of == [], any_of)
    pg.goto(M + '/sessions'); pg.get_by_test_id('sessions-problem').wait_for()
    check('普通员工看不到外部会话接入入口', pg.get_by_test_id('sessions-connect').count() == 0)
    check('直接打开地址：只有一句话，没有清单，也不去问节点，浏览器里也不记', '只有市场属主' in pg.get_by_test_id('sessions-problem').inner_text() and pg.get_by_test_id('session-row').count() == 0 and asked == [] and ctl()['reads'] == n and pg.evaluate("localStorage.getItem('wm.sessions')") is None, asked)
    pg.context.close(); b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-900:])
print(f'sessions-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
