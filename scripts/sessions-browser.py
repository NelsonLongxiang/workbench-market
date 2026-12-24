# -*- coding: utf-8 -*-
"""「会话」页（/sessions，只给市场属主）浏览器回归；由 scripts/sessions-browser.mjs 起合成实例和三个假节点后调用，参数为配置 JSON 路径。
只用鼠标走完主要的事（属主 2026-12-24 的 OA 产品设计规范）：
  · 从首页点进来，第一个等你的已经打开；点一句常用的话、点发出，节点真的收到——三下；
  · 在干活的：排在后面还是现在插话，是看得见的两个按钮；停下这一轮也是，点了先问；
  · 清单按 等你、说完了你还没看、停了、断了、在干活、空着、三天没动的 分，按机器筛、按名字找；没接通、没应答的节点各说一句，别的照列；
  · 说完了你还没看：一个接一个点着看，看完的走开；宿主插的提示不算它说话；刷新还记着，又说了再回来；「都看过了」能撤回；
  · 常用的钉在最上面，刷新还在；记的东西只在这个浏览器里，没有会话的内容；
  · 窗口里写明每句话谁说的；写的内容不当网页执行，外面的图不去取；
  · 节点来了新话自己出现；往前翻时停在原处；刷新回到同一个会话；
  · 两档桌面视口里，点得到的地方都不小于 32×32，没有横向溢出，说话框和常用的话不用滚就看得见；
  · 普通员工：菜单里没有，直接打开地址也只有一句话，一次都不去问节点。"""
import json, re, sys, traceback, urllib.request
from playwright.sync_api import sync_playwright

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
        if clock: pg.clock.install()
        pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg
    row = lambda pg, name: pg.get_by_test_id('session-row').filter(has=pg.locator('b', has_text=re.compile(f'^{name}$'))).first
    said = lambda pg: pg.locator('[data-testid=seat-conversation-message]')
    opened = lambda pg, name: pg.locator('.wm-ss-head h2').inner_text() == name

    # —— 从首页到说完一句：三下，不碰键盘 ——
    pg = page(cfg['owner']); taps = []
    def tap(loc, what): taps.append(what); loc.click()
    pg.goto(M + '/'); pg.wait_for_selector('[data-testid=wm-side]')
    names = pg.locator('nav[aria-label="工作"] .wm-nav-item').all_inner_texts()
    check('菜单：「会话」跟在「事项」后面', [n.strip() for n in names][1:3] == ['事项', '会话'], names)
    tap(pg.locator('nav[aria-label="工作"] .wm-nav-item', has_text='会话'), '会话')
    said(pg).first.wait_for()
    check('进来就打开了等得最久的那一个，不用先点', opened(pg, '点检排班'), pg.locator('.wm-ss-head h2').inner_text())
    check('它在等你定的事写在窗口最上面', '班次怎么排' in pg.get_by_test_id('session-waiting').inner_text())
    top = lambda pg: pg.locator('.wm-ss .wm-top').inner_text()
    check('页头一句话说清现在有什么', until(pg, lambda: top(pg).endswith('2 个在等你，3 个说完了你还没看，1 个停了，1 个断了，1 个在干活')), top(pg))
    say = pg.get_by_test_id('session-phrases')
    tap(say.get_by_role('button', name='按你推荐的做'), '按你推荐的做')
    box = pg.locator('[data-composer-input]')
    check('点一句常用的话就填进输入框', box.inner_text().strip() == '按你推荐的做', box.inner_text())
    out = pg.locator('[data-composer-card] button:visible')
    check('「发出」写着字，不是只有图标', out.count() == 1 and '发出' in out.evaluate("(e) => getComputedStyle(e, '::after').content"), out.count())
    tap(out, '发出')
    check('节点收到这一句，是对着这个会话说的', until(pg, lambda: [(g['body']['id'], g['body']['text']) for g in ctl()['got']] == [(cfg['ask'], '按你推荐的做')]), ctl()['got'])
    check('从首页到说完，点了三下', len(taps) == 3, taps)
    check('这句话接着出现在窗口里，写着是自己说的', until(pg, lambda: '合成属主' in said(pg).last.inner_text() and '按你推荐的做' in said(pg).last.inner_text()), said(pg).last.inner_text())
    check('输入框空了', box.inner_text().strip() == '')

    # —— 清单 ——
    parts = lambda pg: pg.evaluate("() => [...document.querySelectorAll('.wm-ss-part > h2')].map((h) => [h.firstChild.textContent, Number(h.querySelector('.wm-sec-n').textContent)])")
    in_part = lambda pg, part: pg.locator(f'[data-testid=sessions-{part}] .wm-ss-name b').all_text_contents()
    check('清单分段：等你的、说完了你还没看的在前，空着的、三天没动的在后', parts(pg) == [['等你', 2], ['说完了你还没看', 3], ['停了', 1], ['断了', 1], ['在干活', 1], ['空着', 16], ['三天没动的', 6]], parts(pg))
    check('只被宿主插了一条提示的不算它说完，时间写它最后说话的那一刻', '能耗日报' in in_part(pg, 'idle') and '2 天前' in row(pg, '能耗日报').inner_text(), row(pg, '能耗日报').inner_text())
    check('写着它最后说的那句，只写字，不带标题号、加粗、链接的写法', '备件对完了 账上 214 件，实数 212 件，差的两件在 二号柜，要不要补记？' in row(pg, '备件库存核对').inner_text(), row(pg, '备件库存核对').inner_text())
    check('只去看最近变过的那几个，每个看一次', sorted(i for i, chars in ctl()['reads'] if chars == 200) == [100, 101, 102], ctl()['reads'])
    old = pg.get_by_test_id('sessions-old'); folded = not old.get_by_test_id('session-row').first.is_visible()
    old.locator('summary').click()
    check('三天没动的收成一行，点一下摊开', folded and old.get_by_test_id('session-row').first.is_visible(), old.inner_text()[:200])
    check('写着「3 天前」的都在三天没动的那一段，不还留在空着里', '3 天前' in old.inner_text() and '3 天前' not in pg.get_by_test_id('sessions-idle').inner_text(), pg.get_by_test_id('sessions-idle').inner_text()[-300:])
    check('没接通的节点说一句', '还没和它接通' in pg.get_by_test_id('session-node-problem').inner_text())
    pg.get_by_test_id('sessions-machine').click(); pg.wait_for_timeout(400)
    pg.locator('.ant-select-item-option', has_text='合成车间乙').click(); pg.wait_for_timeout(200)
    check('按机器筛：只剩这台上的', [r.split('\n')[0] for r in pg.get_by_test_id('session-row').all_inner_texts()] == ['点检排班', '夜班交接记录'], pg.get_by_test_id('session-row').all_inner_texts())
    pg.get_by_test_id('sessions-machine').hover(); pg.locator('[data-testid=sessions-machine] .ant-select-clear').click()
    pg.get_by_test_id('sessions-find').fill('比价')
    check('按名字找', pg.get_by_test_id('session-row').count() == 1 and '采购比价' in row(pg, '采购比价').inner_text())
    row(pg, '采购比价').click()
    check('别家的会话在这里还打不开：看得到它问什么、最后说了什么，和去它自己界面的按钮', '在这里还打不开' in pg.get_by_test_id('session-said').inner_text() and pg.get_by_role('link', name='去它自己的界面').get_attribute('rel') == 'noopener noreferrer'
          and pg.locator('[data-composer-card]').count() == 0, pg.get_by_test_id('session-window').inner_text())
    pg.get_by_test_id('sessions-find').fill('')

    # —— 在干活的：谁说的、内容安全、插话、停下 ——
    heard = lambda: ([{}] + [g['body'] for g in ctl()['got'] if g['body']['id'] == cfg['talk']])[-1]
    row(pg, '巡检记录整理').click()
    pg.get_by_test_id('session-how').wait_for()
    until(pg, lambda: '14 条排好' in said(pg).last.inner_text())
    who = pg.evaluate("() => [...document.querySelectorAll('[data-testid=seat-conversation-who]')].map((e) => e.textContent)")
    check('每句话写着谁说的：定时提醒、本人、别的智能体、替属主说的、它自己', who[-6:] == ['定时提醒', '巡检记录整理', '合成属主', '巡检记录整理', '仓库助理', '巡检统筹（替属主说）'] or who[-7:-1] == ['定时提醒', '巡检记录整理', '合成属主', '巡检记录整理', '仓库助理', '巡检统筹（替属主说）'], who[-8:])
    notes = pg.get_by_test_id('seat-conversation-notes')
    check('宿主插的提示（报时、催办）收成一行，不写成有人在说话；点开看得到原文', notes.count() == 1 and notes.locator('summary').inner_text() == '系统提示 3 条' and notes.locator('pre').nth(1).text_content().startswith('Time sampled'), notes.all_inner_texts())
    report = said(pg).filter(has_text='三号泵的振动值连续三天在涨')
    check('表格、加粗、列表照样画；图不去取；到不了的本机路径不做成链接', report.locator('table').count() == 1 and report.locator('strong', has_text='先停机检查').count() == 1 and report.locator('ol > li').count() == 2 and report.locator('img').count() == 0 and report.locator('a').count() == 1, report.inner_html()[:400])
    ctl(say=[1, 'assistant', '合成新话：<b>不当标签</b> <img src=x onerror="window.__bad=1"> [点我](javascript:window.__bad=2)'])
    check('它又说了一句，不用刷新自己出现', until(pg, lambda: '合成新话' in said(pg).last.inner_text(), 14000), said(pg).last.inner_text()[:80])
    check('写的内容不当网页执行', '<b>不当标签</b>' in said(pg).last.inner_text() and said(pg).last.locator('b, img, a').count() == 0 and pg.evaluate('window.__bad') is None, said(pg).last.inner_html()[:300])
    how = pg.get_by_test_id('session-how')
    check('在干活时，两种发法看得见，先选着不打断的', how.inner_text().split('\n') == ['排在后面', '现在插话'] and '排在后面' in how.locator('.ant-segmented-item-selected').inner_text(), how.inner_text())
    say.get_by_role('button', name='接着做').click(); say.get_by_role('button', name='说说做到哪了、卡在哪').click()
    check('再点一句：换成新的，不叠在一起', box.inner_text().strip() == '说说做到哪了、卡在哪', box.inner_text())
    how.get_by_text('现在插话').click(); out.click()
    check('选了现在插话，节点收到的就是插话', until(pg, lambda: heard().get('mode') == 'steer'), heard())
    how.get_by_text('排在后面').click(); box.fill('先把三号泵的写完'); say.get_by_role('button', name='接着做').click()
    check('自己写了字再点常用的话：接在后面，不丢写的', box.inner_text().split() == ['先把三号泵的写完', '接着做'], box.inner_text())
    out.click()
    check('选了排在后面，节点收到的就是排队', until(pg, lambda: heard().get('mode') == 'queue' and heard()['text'].split() == ['先把三号泵的写完', '接着做']), heard())
    stops = lambda: sum(g['path'].endswith('/stop') for g in ctl()['got'])
    pg.get_by_test_id('session-stop').click(); pg.get_by_role('dialog').wait_for(); pg.wait_for_timeout(300)
    pg.get_by_role('dialog').get_by_role('button', name='取消').click(); pg.wait_for_timeout(500)
    check('停下先问，点取消就什么都不发', stops() == 0, stops())
    pg.get_by_test_id('session-stop').click(); pg.wait_for_timeout(300); pg.get_by_test_id('dsh-conversation-stop-submit').click()
    check('确认以后停下；清单里它不再在干活，停下和插话的按钮收起', until(pg, lambda: stops() == 1 and pg.get_by_test_id('session-stop').count() == 0 and pg.get_by_test_id('session-how').count() == 0), stops())

    # —— 往前翻、刷新 ——
    first = said(pg).first.inner_text(); y = lambda: pg.evaluate("(t) => [...document.querySelectorAll('[data-testid=seat-conversation-message]')].find((e) => e.innerText === t).getBoundingClientRect().top", first)
    pg.evaluate("() => { document.querySelector('[data-conversation-scroll]').scrollTop = 0 }"); pg.wait_for_timeout(200); was, n = y(), said(pg).count()
    pg.get_by_test_id('seat-conversation-older').click()
    check('往前翻：多出更早的，正看着的那一句没有跳走', until(pg, lambda: said(pg).count() > n) and abs(y() - was) < 3, [was, y(), n, said(pg).count()])
    check('不在最下面时给一个「回到最新」', pg.get_by_test_id('seat-conversation-latest').is_visible())
    check('清单里写的还是它最后说的那句，不因为往前翻换成早先的', '合成新话' in row(pg, '巡检记录整理').inner_text(), row(pg, '巡检记录整理').inner_text())
    pg.reload(); said(pg).first.wait_for()
    check('刷新页面还是这个会话', opened(pg, '巡检记录整理') and cfg['talk'] in pg.url, pg.url)
    check('全程没有脚本错误，也没有往外面取过东西', not pg.errors and not outside, [pg.errors, outside])
    pg.context.close()

    # —— 说完了你还没看、都看过了、钉住：记在这个浏览器里 ——
    ctl(row=['甲', 1, {'status': 'running'}]); pg = page(cfg['owner'], clock=True); pg.goto(M + '/sessions')
    fresh = lambda: in_part(pg, 'unread')
    until(pg, lambda: len(fresh()) == 3); release = hold(pg, '**/api/node-sessions/messages?*', lambda r: f'{101:012d}' in r.request.url)
    n = len(ctl()['reads']); pg.goto(M + '/sessions'); until(pg, lambda: {i for i, chars in ctl()['reads'][n:] if chars == 200} == {100, 102}); pg.wait_for_timeout(500)
    check('一遍都看完了才一起摆上去，不一个个往上冒', '备件库存核对' in in_part(pg, 'idle'), fresh())
    release(); until(pg, lambda: len(fresh()) == 3)
    marks = lambda: json.loads(pg.evaluate("localStorage.getItem('wm.sessions')") or '{"seen": {}}')
    read = lambda n: until(pg, lambda: any(k.endswith(f'{n:012d}') for k in marks()['seen']))
    row(pg, '备件库存核对').click()
    check('点开一个没看过的：看完还留在原来的位置，页头和清单数的一样', read(100) and fresh() == ['备件库存核对', '巡检路线更新', '夜班交接记录'] and '3 个说完了你还没看' in top(pg), [fresh(), top(pg)])
    row(pg, '巡检路线更新').click()
    check('点下一个，看过的那个才走开', until(pg, lambda: fresh() == ['巡检路线更新', '夜班交接记录']) and '备件库存核对' in in_part(pg, 'idle') and '2 个说完了你还没看' in top(pg), [fresh(), top(pg)])
    read(101); pg.reload(); said(pg).first.wait_for()
    check('刷新以后，看过的还算看过', until(pg, lambda: fresh() == ['夜班交接记录']) and opened(pg, '巡检路线更新'), fresh())
    kept = marks()
    check('这个浏览器里只记了编号和时刻，没有会话的名字和内容', sorted(kept) == ['pins', 'seen', 'since', 'who'] and all(isinstance(t, (int, float)) for t in kept['seen'].values()) and not any(w in json.dumps(kept, ensure_ascii=False) for w in ['备件', '巡检', '路线']), kept)
    seen = lambda n: sum(i == n and chars == 200 for i, chars in ctl()['reads']); was = seen(103)
    ctl(say=[100, 'assistant', '补记好了，账实一致。']); ctl(say=[103, 'user', '[SCHEDULE CHANGE] A scheduled task involving this session was changed outside this session.']); pg.clock.fast_forward(31_000)
    check('它又说了一句就回到「说完了你还没看」，写着新说的；宿主插提示的那个不进来', until(pg, lambda: fresh() == ['备件库存核对', '夜班交接记录'] and seen(103) == was + 1) and '补记好了' in row(pg, '备件库存核对').inner_text() and '工单归档' in in_part(pg, 'idle'), [fresh(), seen(103), was])
    # 正开着的又说了一句，窗口这时还没读到：清单里不挪；窗口读到了就算看过
    release = hold(pg, '**/api/node-sessions/messages?*', lambda r: 'chars=200' not in r.request.url); was = seen(101)
    ctl(say=[101, 'assistant', '路线又补了一段。']); pg.clock.fast_forward(31_000)
    check('正开着的又说了一句：清单写上新说的，不把它跳进「说完了你还没看」', until(pg, lambda: '又补了一段' in row(pg, '巡检路线更新').inner_text()) and seen(101) == was + 1 and '巡检路线更新' in in_part(pg, 'idle') and '2 个说完了你还没看' in top(pg), [fresh(), top(pg)])
    release(); pg.clock.fast_forward(16_000)
    check('窗口读到以后就算看过', until(pg, lambda: '又补了一段' in said(pg).last.inner_text()) and until(pg, lambda: max(marks()['seen'].values()) == next(t for k, t in marks()['seen'].items() if k.endswith(f'{101:012d}'))), marks())
    pg.get_by_test_id('sessions-all-seen').click(); undo = pg.get_by_test_id('sessions-undo')
    check('「都看过了」：一下清空，原处能撤回', undo.inner_text().split('\n')[0].startswith('2 个记成看过了') and fresh() == [] and '说完了' not in top(pg), [undo.inner_text(), fresh(), top(pg)])
    undo.get_by_role('button').click()
    check('撤回：原来那两个回来', fresh() == ['备件库存核对', '夜班交接记录'] and undo.count() == 0, fresh())
    row(pg, '夜班交接记录').click(); read(41); pg.get_by_test_id('sessions-all-seen').click()
    check('正开着的那个看过了也留着时点「都看过了」：一起走，只数真没看过的', fresh() == [] and undo.inner_text().startswith('1 个记成看过了'), [fresh(), undo.inner_text()])
    row(pg, '工单归档').click()
    check('接着看别的，撤回的那一行就收了', until(pg, lambda: undo.count() == 0) and opened(pg, '工单归档'))
    pg.get_by_test_id('session-pin').click()
    check('钉住：「常用」在最上面，写着它的状态；别的段里不再出现', parts(pg)[0] == ['常用', 1] and in_part(pg, 'pinned') == ['工单归档'] and '空着' in row(pg, '工单归档').inner_text() and '工单归档' not in in_part(pg, 'idle'), parts(pg))
    pg.reload(); said(pg).first.wait_for()
    check('刷新以后还钉着', until(pg, lambda: pg.get_by_test_id('sessions-pinned').count() == 1) and pg.get_by_test_id('session-pin').inner_text() == '不再钉住')
    pg.get_by_test_id('session-pin').click()
    check('再点一下就不钉了，回到原来的段', pg.get_by_test_id('sessions-pinned').count() == 0 and '工单归档' in in_part(pg, 'idle'), parts(pg))
    ctl(say=[100, 'assistant', '账也改好了。']); pg.clock.fast_forward(31_000); until(pg, lambda: fresh() == ['备件库存核对'])
    row(pg, '备件库存核对').click(); until(pg, lambda: '账也改好了' in said(pg).last.inner_text()); stays = fresh()
    ctl(row=['甲', 100, {'status': 'running'}]); pg.clock.fast_forward(31_000); works = until(pg, lambda: '备件库存核对' in in_part(pg, 'working'))
    ctl(row=['甲', 100, {'status': 'idle'}]); pg.clock.fast_forward(31_000)
    check('开着的又干起活来、再停下：窗口里都看得到，不再算没看过', stays == ['备件库存核对'] and works and until(pg, lambda: '备件库存核对' in in_part(pg, 'idle')), [stays, works, parts(pg)])
    pg.get_by_test_id('sessions-find').fill('翻译 4')
    check('找的时候，三天没动的那一段自己摊开', pg.get_by_test_id('session-row').count() == 1 and row(pg, '说明书翻译 4').is_visible(), pg.get_by_test_id('session-row').all_inner_texts())
    check('这一段也没有脚本错误', not pg.errors, pg.errors); pg.context.close()
    ask = [dict(what='班次怎么排：每人连上三天，还是隔天轮？')]
    ctl(row=['乙', 40, {'waiting': []}]); ctl(row=['甲', 'claude-code:c2', {'waiting': []}])
    # 别家的那个，清单自己就带着最后一句，一列出来就知道没看过；别的还没问清楚，不能先开它
    ctl(row=['甲', 'codex:x1', {'state': 'idle'}]); ctl(mute=101); was = seen(101)
    pg = page(cfg['owner']); pg.goto(M + '/sessions'); pg.locator('.wm-ss-head').wait_for()
    check('没有在等你的：都问清楚了，才打开最近说完、你还没看的那个；有一个读不到也不耽误', opened(pg, '备件库存核对') and fresh()[0] == '备件库存核对' and '接口文档补全' in fresh() and '巡检路线更新' in in_part(pg, 'idle'), [pg.locator('.wm-ss-head h2').inner_text(), fresh()])
    ctl(row=['甲', 'codex:x1', {'state': 'lost'}]); pg.wait_for_timeout(2500)
    check('读不到的过一分钟再试，不一直催', seen(101) == was + 1, [was, seen(101)])
    # 身份回得慢：先不列，免得把看过的当没看过、替人又打开看过的那个
    release = hold(pg, '**/api/auth/me')
    with pg.expect_response(lambda r: 'node=' in r.url): pg.goto(M + '/sessions', wait_until='commit')
    pg.wait_for_timeout(1500); early = [pg.get_by_test_id('session-row').count(), pg.locator('.wm-ss-head').count()]
    release(); said(pg).first.wait_for()
    check('身份回得慢：先不列；回来了打开的是真没看过的那个，看过的不再算', early == [0, 0] and opened(pg, '点检排班') and fresh() == ['点检排班', '夜班交接记录'], [early, fresh()])
    ctl(row=['乙', 40, {'waiting': ask}]); pg.context.close()

    # —— 一个节点没应答：别的照列，它上次的留着 ——
    pg = page(cfg['owner'], clock=True); pg.goto(M + '/sessions'); said(pg).first.wait_for()
    ctl(down='乙'); pg.clock.fast_forward(31_000)
    check('节点没应答：写明，上次读到的还在，窗口不关', until(pg, lambda: any('上面是上次读到的' in t for t in pg.get_by_test_id('session-node-problem').all_inner_texts())) and row(pg, '点检排班').count() == 1 and opened(pg, '点检排班'), pg.get_by_test_id('session-node-problem').all_inner_texts())
    ctl(up='乙'); pg.context.close()

    # —— 两档桌面视口 ——
    for w, h in [(1366, 768), (1093, 614)]:
        pg = page(cfg['owner'], w, h); pg.goto(M + '/sessions'); said(pg).first.wait_for()
        ctl(row=['甲', 1, {'status': 'running'}]); row(pg, '巡检记录整理').click(); said(pg).first.wait_for(); pg.wait_for_timeout(500)
        inside = pg.evaluate("() => ['[data-composer-card]', '[data-testid=session-phrases]'].every((s) => { const r = document.querySelector(s).getBoundingClientRect(); return r.top > 0 && r.bottom <= innerHeight && r.right <= innerWidth })")
        check(f'{w}×{h}：说话框和常用的话不用滚就看得见，页面不横着滚', inside and pg.evaluate("() => { const m = document.querySelector('.wm-main'); return m.scrollWidth <= m.clientWidth && m.scrollHeight <= m.clientHeight + 1 }"))
        small = pg.evaluate(SMALL, '.wm-main')
        check(f'{w}×{h}：点得到的地方都不小于 32×32', small == [], small)
        pg.context.close()

    # —— 普通员工 ——
    n = ctl()['reads']; pg = page(cfg['person']); asked = []
    pg.on('request', lambda r: asked.append(r.url) if 'node=' in r.url else None)
    pg.goto(M + '/'); pg.wait_for_selector('[data-testid=wm-side]'); pg.wait_for_timeout(500)
    check('普通员工：菜单里没有「会话」', pg.locator('nav[aria-label="工作"] .wm-nav-item', has_text='会话').count() == 0)
    pg.goto(M + '/sessions'); pg.get_by_test_id('sessions-problem').wait_for()
    check('直接打开地址：只有一句话，没有清单，也不去问节点，浏览器里也不记', '只有市场属主' in pg.get_by_test_id('sessions-problem').inner_text() and pg.get_by_test_id('session-row').count() == 0 and asked == [] and ctl()['reads'] == n and pg.evaluate("localStorage.getItem('wm.sessions')") is None, asked)
    pg.context.close(); b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-900:])
print(f'sessions-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
