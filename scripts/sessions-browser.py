# -*- coding: utf-8 -*-
"""「会话」页（/sessions，只给市场属主）浏览器回归；由 scripts/sessions-browser.mjs 起合成实例和三个假节点后调用，参数为配置 JSON 路径。
只用鼠标走完主要的事（属主 2026-12-24 的 OA 产品设计规范）：
  · 从首页点进来，第一个等你的已经打开；点一句常用的话、点发出，节点真的收到——三下；
  · 在干活的：排在后面还是现在插话，是看得见的两个按钮；停下这一轮也是，点了先问；
  · 清单按 等你、停了、断了、在干活、空着 分，按机器筛、按名字找；没接通、没应答的节点各说一句，别的照列；
  · 窗口里写明每句话谁说的；写的内容不当网页执行，外面的图不去取；
  · 节点来了新话自己出现；往前翻时停在原处；刷新回到同一个会话；
  · 两档桌面视口里，点得到的地方都不小于 32×32，没有横向溢出，说话框和常用的话不用滚就看得见；
  · 普通员工：菜单里没有，直接打开地址也只有一句话，一次都不去问节点。"""
import json, sys, traceback, urllib.request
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
    row = lambda pg, name: pg.get_by_test_id('session-row').filter(has=pg.locator('b', has_text=name)).first
    said = lambda pg: pg.locator('[data-testid=seat-conversation-message]')
    opened = lambda pg, name: pg.locator('[data-testid=session-window] h2').inner_text() == name

    # —— 从首页到说完一句：三下，不碰键盘 ——
    pg = page(cfg['owner']); taps = []
    def tap(loc, what): taps.append(what); loc.click()
    pg.goto(M + '/'); pg.wait_for_selector('[data-testid=wm-side]')
    names = pg.locator('nav[aria-label="工作"] .wm-nav-item').all_inner_texts()
    check('菜单：「会话」跟在「事项」后面', [n.strip() for n in names][1:3] == ['事项', '会话'], names)
    tap(pg.locator('nav[aria-label="工作"] .wm-nav-item', has_text='会话'), '会话')
    said(pg).first.wait_for()
    check('进来就打开了等得最久的那一个，不用先点', opened(pg, '点检排班'), pg.locator('[data-testid=session-window] h2').inner_text())
    check('它在等你定的事写在窗口最上面', '班次怎么排' in pg.get_by_test_id('session-waiting').inner_text())
    check('页头一句话说清现在有什么', pg.locator('.wm-ss .wm-top').inner_text().endswith('2 个在等你，1 个停了，1 个断了，1 个在干活'), pg.locator('.wm-ss .wm-top').inner_text())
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
    parts = pg.evaluate("() => [...document.querySelectorAll('.wm-ss-part')].map((h) => [h.firstChild.textContent, Number(h.querySelector('.wm-sec-n').textContent), h.parentElement.querySelectorAll('[data-testid=session-row]').length])")
    check('清单分段：等你、停了、断了、在干活、空着；空着的先列二十个', parts == [['等你', 2, 2], ['停了', 1, 1], ['断了', 1, 1], ['在干活', 1, 1], ['空着', 25, 20]], parts)
    pg.get_by_test_id('sessions-more').click()
    check('「再看」点开列全', pg.get_by_test_id('session-row').count() == 30, pg.get_by_test_id('session-row').count())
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
    pg.reload(); said(pg).first.wait_for()
    check('刷新页面还是这个会话', opened(pg, '巡检记录整理') and cfg['talk'] in pg.url, pg.url)
    check('全程没有脚本错误，也没有往外面取过东西', not pg.errors and not outside, [pg.errors, outside])
    pg.context.close()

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
    check('直接打开地址：只有一句话，没有清单，也不去问节点', '只有市场属主' in pg.get_by_test_id('sessions-problem').inner_text() and pg.get_by_test_id('session-row').count() == 0 and asked == [] and ctl()['reads'] == n, asked)
    pg.context.close(); b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-900:])
print(f'sessions-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
