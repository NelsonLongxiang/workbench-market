# -*- coding: utf-8 -*-
"""会话用平常的话问过他、他还没答的几件：问了就在，答了才撤（全景、会话页，只给市场属主）浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-asks-browser.py
  · 问过以后，它到点办了别的、别的会话又叫它做了别的，那一件还在「要你动手」里，写着它那时怎么说的；
  · 一段里写着两件的，答了一件，另一件还在，题目换成那一件；别的会话的不动；
  · 别的会话替他答了的，从「要你动手」挪出来另列，写明是谁、怎么答的、答的是哪一件；他看过、点过「知道了」才退；
  · 刷新以后照样，头一句说的就是对的数；浏览器里只记编号和时刻，照着编号读回来，不从头翻；
  · 在它的窗口里：那几件摆在最上面，看得到它那时说的；点了回答只放进输入框；他自己说了一句，以前问的都算答过，马上收走；
  · 一张单子列着几件、每件各有建议的，一件一个按钮，字一样也只勾一件；要他亲手办的写「我弄好了」，窗口里那排现成的话也跟着换；
  · 列着的几件里，有几件它另外记着、各有自己一张的：不摆两遍，单子上只剩别的那几件；
  · 他在那个窗口里打给程序的命令（/usage、!ls）：不算答了它问的那一件，也不算一句没人答的话，折成一行，写着打了什么；
  · 昨天以前问的、没写期限的收成一行「早先没答的 N 件」，不算进件数；点开才列，在原处能答；「都不用管了」一下全收，点错了能撤回；
  · 他在别处答了的、它自己说不用定了的，也跟着撤；「不用管了」只收那一件，点错了能撤回，刷新也不回来；
  · 别的电脑上的一次只看一个，读不到的过一分钟再试；
  · 两档桌面视口：上面摆着几件，下面又有选项、四行「当前任务」或者长草稿，对话至少还露着三行，「发出」看得见；点得中，不横着滚，浅色深色都看得清；
  · 普通员工：一次都不去问，浏览器里也什么都不记。ASKS_SHOT_DIR 写了就存图。"""
import json, os, re, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M = cfg['base']
SMALL, SHOTS = open('scripts/lib/mouse-targets.js', encoding='utf-8').read(), os.environ.get('ASKS_SHOT_DIR', '')
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:900])
def ctl(**k): return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))
def until(pg, test, ms=6000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())
def hold(pg, url, which):
    """扣住这几样读取；返回的函数一调，扣着的和以后的都照常走"""
    late, go = [], []
    pg.route(url, lambda r: r.fallback() if go or not which(r.request) else late.append(r))
    def release(): go.append(1); [r.fallback() for r in late]
    return release
def talk(*all):
    """一句一句说过去。来历写 user 的是他本人，a2a-relay 是别的会话，schedule 是定时的"""
    for n, who, text, *more in all: ctl(say=[n, who, text, *more]); time.sleep(.02)

READS = re.compile(r'/api/node-sessions(/messages)?\?')   # 清单、会话里的话，读的那几样
NIGHT, STORE, OIL, LIST, BOOK = '夜班交接记录', '备件领用登记', '润滑周期表', '供应商名录整理', '说明书翻译'   # 会话 41、42、44，和旧版节点上的 104、105
TIMER = '[SCHEDULE REMINDER] schedule_id: s-2 occurrence_at: 2026-12-24T00:30:00Z reminder_prompt_json: "把夜班的记录归档"'
relay = lambda what: f'[A2A direct] (task direct-6) 已验证来源 仓库组 from "仓库助理" (routed to 巡检队) sent:\n\n{what}'
clock = [0]   # 节点的钟比真的快多少毫秒：页面往前拨，它跟着走，只往前、不往回
def keep(ms=0): clock[0] = max(clock[0], ms); ctl(ahead=clock[0], heard=True)
minute = lambda: time.strftime('%H:%M', time.gmtime(time.time() + clock[0] / 1000 + 8 * 3600))   # 那边几点了，北京时间
SEAL = '三号泵的密封圈要不要这周换？'
JOBS = ['1. 备件柜换一把新锁，钥匙配两把。同意就回「换新锁」。', '2. 旧货架月底前拆掉，腾出来放滤芯。同意就回「月底前拆」。']
quoted = lambda job, words: '「' + job.replace('「', '『').replace('」', '』') + f'」：{words}'
def answered_for(n, ask, how):
    """它问了一件，别的会话写明「几点几分问的」替他答了，它照着办完"""
    first = minute(); talk((n, 'they', '接着排。', 'user'), (n, 'it', ask)); when = '、'.join(dict.fromkeys([first, minute()]))
    said = f'你 {when} 问的那件我替属主定了：{how}。'; talk((n, 'they', relay(said), 'a2a-relay'), (n, 'it', '照这个写进表里了。'))
    return f'仓库助理替你答了：「{said}」'
def aside(n, what='夜班的记录归档好了，一共 14 份。'): talk((n, 'they', TIMER, 'schedule'), (n, 'it', what))   # 到点叫它办的一件别的
heard = lambda: [[g['body']['text'], g['by'], g['body']['id'][-3:]] for g in ctl()['got'] if g['path'].endswith('/prompt')]
def since(was): was = was[:]; return [h for h in heard() if h not in was or was.remove(h)]

def walk(p):
    b = p.chromium.launch(); outside = []
    def page(who, w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.clock.install(time=time.time() + clock[0] / 1000); keep()
        pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e))); pg.log = []
        pg.on('request', lambda r: '/node-sessions/messages?' in r.url and pg.log.append({k: v[0] for k, v in urllib.parse.parse_qs(r.url.split('?', 1)[1]).items()}))
        return pg
    def look(pg, ms=31_000):
        """过了半分钟：清单重读一遍，动过的几个再往后看一看。节点的钟一起走"""
        pg.clock.fast_forward(ms); keep(pg.evaluate('Date.now()') - time.time() * 1000); pg.wait_for_timeout(500); pg.clock.fast_forward(2_100); pg.wait_for_timeout(500)
    def land(pg): until(pg, lambda: pg.get_by_test_id('home-summary').count() == 1 and pg.get_by_test_id('home-summary').get_attribute('aria-busy') == 'false', 9000)
    def home(pg): pg.goto(M + '/'); land(pg); look(pg)
    named = lambda loc, pg, name: loc.filter(has=pg.locator('b', has_text=re.compile(f'^{name}$')))
    item, row, answered = lambda pg, name: named(pg.get_by_test_id('home-todo-item'), pg, name), lambda pg, name: named(pg.get_by_test_id('session-row'), pg, name).first, lambda pg: pg.get_by_test_id('home-answered-item')
    title, acts = lambda pg, name: item(pg, name).locator('.wm-decision-title').all_inner_texts(), lambda pg, name: item(pg, name).locator('.wm-decision-actions .ant-btn').all_inner_texts()
    line, unread = lambda pg: pg.get_by_test_id('home-summary').inner_text(), lambda pg: pg.get_by_test_id('home-talks-unread').locator('b').all_inner_texts()
    total = lambda pg: [int(re.search(r'有 (\d+) 件要你动手', line(pg))[1]), int(pg.get_by_test_id('home-todo-n').inner_text()), int(pg.get_by_test_id('nav-pending').inner_text())]
    waiting = lambda pg: pg.get_by_test_id('sessions-waiting').get_by_test_id('session-row').locator('b').all_inner_texts()
    toasts = lambda pg: ' '.join(pg.locator('.ant-message-notice').all_inner_texts())
    opened = lambda pg, name: pg.locator('.wm-ss-head h2').all_inner_texts() == [name]
    owed, box, out = lambda pg: pg.get_by_test_id('session-owed'), lambda pg: pg.locator('[data-composer-input]'), lambda pg: pg.locator('[data-composer-card] [aria-label*=发送]:visible')
    follows = lambda pg, n: [r for r in pg.log if r['session'].endswith(n) and r.get('limit') == '100' and r.get('steps') == 'none' and 'before' not in r]   # 跟着往后看的那几次

    # —— 后来又做了别的，以前问他的还在；别的会话替他答了的另列 ——
    ctl(bench=True); talk((41, 'they', '把八台泵都看一遍。', 'user'), (41, 'it', f'八台都看过了，只有三号泵的密封圈在渗油，别的都正常。\n\n{SEAL}')); aside(41)
    talk((42, 'they', '库房的两件事理一下。', 'user'), (42, 'it', '库房的两件事要你定：\n\n' + '\n'.join(JOBS)), (42, 'they', relay('二号柜的钥匙换了位置，登记一下。'), 'a2a-relay'), (42, 'it', '二号柜的钥匙位置登记好了。'))
    by = answered_for(44, '八台泵排好了七台，还差四号泵。\n\n四号泵写周几？我建议写周五，那天本来就停机。', '写周五，照你的建议办')
    pg = page(cfg['owner']); pg.goto(M + '/'); land(pg); up = until(pg, lambda: item(pg, NIGHT).count() == item(pg, STORE).count() == answered(pg).count() == 1, 9000)
    check('到点办了别的、别的会话又叫它做了别的：以前问他的还在「要你动手」里，写着它那时怎么说的，不当成「说完了你还没看」；几处的数都一样', up and title(pg, NIGHT) == [SEAL] and '只有三号泵的密封圈在渗油' in item(pg, NIGHT).get_by_test_id('todo-whole').inner_text() and acts(pg, NIGHT) == ['去回话', '不用管了'] and title(pg, STORE) == ['有 2 件等你答'] and not {NIGHT, STORE} & set(unread(pg)) and until(pg, lambda: len(set(total(pg))) == 1), [title(pg, NIGHT), acts(pg, NIGHT), title(pg, STORE), unread(pg), line(pg)])
    done = answered(pg).inner_text()
    check('别的会话替他答了的另列在下面：写明是谁、怎么答的、答的是哪一件；不算要他动手的，第一句里另说有几件', by in done and '问的是：四号泵写周几？' in done and item(pg, OIL).count() == 0 and OIL not in unread(pg) and '1 件别的会话替你答了' in line(pg), [done, by, line(pg)])

    # —— 一段里写着两件的，一件一件地答 ——
    was, n = total(pg), heard(); item(pg, STORE).get_by_test_id('todo-say').first.click(); item(pg, STORE).get_by_test_id('todo-reply').click(); pg.clock.fast_forward(5_100); sent = until(pg, lambda: since(n) == [[quoted(JOBS[0], '换新锁'), 1, '042']]); look(pg)
    check('答了一件：写明答的是哪一件；另一件还在，题目换成那一件，只剩那一个回答；别的会话的不动，几处的数不变', sent and until(pg, lambda: title(pg, STORE) == [JOBS[1]]) and acts(pg, STORE) == ['月底前拆', '去回话', '不用管了'] and title(pg, NIGHT) == [SEAL] and total(pg) == was, [since(n), title(pg, STORE), acts(pg, STORE), title(pg, NIGHT), was, total(pg)])

    # —— 刷新以后照样 ——
    kept = pg.evaluate("localStorage.getItem('wm.asks')"); pg.log.clear(); pg.add_init_script("window.told = []; new MutationObserver(() => { const e = document.querySelector('[data-testid=home-summary]'); if (e?.innerText && told.at(-1) !== e.innerText) told.push(e.innerText) }).observe(document, { childList: true, subtree: true, characterData: true })")
    # 照编号读回来的几次先扣着，页面的钟一格一格走一秒：还差着几件的时候，头一句不能先说个少的数
    slow = hold(pg, READS, lambda r: 'limit=1&' in r.url); pg.clock.pause_at(pg.evaluate('Date.now()') / 1000 + 1); pg.reload()
    for _ in range(20): pg.clock.run_for(50); pg.wait_for_timeout(50)
    slow(); pg.clock.resume(); land(pg); same = until(pg, lambda: title(pg, NIGHT) == [SEAL] and title(pg, STORE) == [JOBS[1]] and answered(pg).count() == 1 and by in answered(pg).inner_text()); told = pg.evaluate('told')
    check('刷新以后照样，头一句说的就是对的数；浏览器里只记着编号和时刻，没有原话', same and len(told) > 0 and all(f'有 {was[0]} 件要你动手' in t and '1 件别的会话替你答了' in t or '还在读' in t for t in told) and kept is not None and re.search('[\u4e00-\u9fff]', kept) is None, [title(pg, NIGHT), title(pg, STORE), answered(pg).all_inner_texts(), told, kept])
    back = {k: [sum(r['session'].endswith(k) and r.get('limit') == '1' and 'before' in r for r in pg.log), sum('after' not in r for r in follows(pg, k))] for k in ('041', '042', '044')}
    check('照着编号读回来：挂着的一件读一次，替他答了的另读答的那句；不从头再翻一遍', back == {'041': [1, 0], '042': [1, 0], '044': [2, 0]}, back)

    # —— 在它的窗口里 ——
    item(pg, NIGHT).get_by_role('link', name='去回话', exact=True).click(); owed(pg).first.wait_for(); shut = owed(pg).all_inner_texts(); owed(pg).get_by_test_id('owed-read').click(); whole = owed(pg).get_by_test_id('owed-whole')
    check('点过去，那一件摆在窗口最上面，标题栏上写着几件；它那时说的在原处就看得到，不用往回翻', len(shut) == 1 and shut[0].startswith(SEAL) and '渗油' not in shut[0] and '只有三号泵的密封圈在渗油' in whole.inner_text() and pg.locator('.wm-ss-head').get_by_test_id('session-n').all_inner_texts() == ['1 件等你定'] and waiting(pg)[:1] != [] and NIGHT in waiting(pg), [shut, whole.all_inner_texts(), waiting(pg)])
    aside(41, '今天的也归档了，3 份。'); look(pg); stays = whole.count(); box(pg).fill('这周换，排在周四夜班。'); slow = hold(pg, READS, lambda r: r.method == 'GET'); out(pg).click(); gone = until(pg, lambda: owed(pg).count() == 0, 2500); slow()
    check('它又办了一件别的，摊开着的还摊开着；他自己说了一句，以前问的都算答过，马上收走，不等清单重读', stays == 1 and gone and until(pg, lambda: NIGHT not in waiting(pg)), [stays, owed(pg).all_inner_texts(), waiting(pg)])
    talk((41, 'it', '好，排在周四夜班。')); row(pg, STORE).click(); until(pg, lambda: opened(pg, STORE) and owed(pg).count() == 1); first = owed(pg).get_by_test_id('owed-reply').count(); owed(pg).get_by_test_id('owed-read').click(); n = heard(); say = owed(pg).get_by_test_id('owed-reply'); say.click(); say.click(); until(pg, lambda: box(pg).inner_text().strip() != ''); draft = box(pg).inner_text().strip()
    check('先看它那时说的，回答才摆出来；点了只放进输入框，写明答的是哪一件，再点一次也不叠两句；还没发', first == 0 and draft == quoted(JOBS[1], '月底前拆') and since(n) == [] and '放进输入框了，看过再点「发出」' in owed(pg).inner_text(), [first, draft, since(n), owed(pg).all_inner_texts()])
    out(pg).click(); sent = until(pg, lambda: since(n) == [[draft, 1, '042']])
    check('看过点「发出」：当他本人的话送到，那一件收走', sent and until(pg, lambda: owed(pg).count() == 0 and STORE not in waiting(pg)), [since(n), owed(pg).all_inner_texts(), waiting(pg)]); talk((42, 'it', '好，月底前拆。'))
    told = row(pg, OIL).get_by_test_id('session-row-answered').all_inner_texts(); row(pg, OIL).click(); strip = pg.get_by_test_id('session-answered'); shown = until(pg, lambda: opened(pg, OIL) and strip.count() == 1) and strip.inner_text(); aside(44); look(pg); look(pg); stays = strip.count()
    row(pg, NIGHT).click(); until(pg, lambda: opened(pg, NIGHT)); row(pg, OIL).click(); until(pg, lambda: opened(pg, OIL)); pg.wait_for_timeout(400)
    check('替他答了的：清单那一行、它的窗口上面都写着谁、怎么答的；开着时不收，看过、换到别的会话再回来就不再提', told != [] and by in told[0] and by in (shown or '') and '问的是：四号泵写周几？' in (shown or '') and stays == 1 and strip.count() == 0, [told, shown, stays, strip.all_inner_texts()])

    # —— 收走的几种：不用管了、知道了、他在别处答了、它自己说不用定了 ——
    FILTER, OILS, KEYS = '五号泵的滤网要不要先拆下来洗？', '八号泵的润滑油要不要换成冬季的？', '备件柜的钥匙留不留在值班室？'
    talk((41, 'they', '再看一遍。', 'user'), (41, 'it', f'只剩五号泵。\n\n{FILTER}')); aside(41); by = answered_for(44, OILS, '换成冬季的'); talk((42, 'they', '钥匙的事理一下。', 'user'), (42, 'it', KEYS)); aside(42)
    talk((104, 'they', '把名录再核一遍。', 'user'), (104, 'it', '名录核完了，一共 43 家。\n\n两家半年没供过货的，要不要从名录里拿掉？'), (104, 'they', relay('又来了一家报价。'), 'a2a-relay'), (104, 'it', '报价存好了。'))
    home(pg); up = until(pg, lambda: [title(pg, x) for x in (NIGHT, STORE, LIST)] == [[FILTER], [KEYS], ['两家半年没供过货的，要不要从名录里拿掉？']] and answered(pg).count() == 1, 9000); was = total(pg)
    item(pg, NIGHT).get_by_test_id('todo-let-go').click(); let = until(pg, lambda: item(pg, NIGHT).count() == 0 and f'「{FILTER}」不用管了' in toasts(pg) and total(pg) == [x - 1 for x in was]); pg.get_by_test_id('undo-last').click(); again = until(pg, lambda: item(pg, NIGHT).count() == 1 and total(pg) == was)
    pg.wait_for_timeout(700); answered(pg).get_by_test_id('answered-seen').click(); seen = until(pg, lambda: answered(pg).count() == 0 and '知道了，收起来了' in toasts(pg)); pg.get_by_test_id('undo-last').click(); undone = until(pg, lambda: answered(pg).count() == 1)
    check('「不用管了」只收那一件，「知道了」收走替他答了的那件；点错了都能撤回，数跟着变', up and let and again and seen and undone and [title(pg, x) != [] for x in (STORE, LIST)] == [True, True], [up, [title(pg, x) for x in (NIGHT, STORE, LIST)], let, again, seen, undone, was, total(pg), toasts(pg)])
    pg.wait_for_timeout(700); item(pg, NIGHT).get_by_test_id('todo-let-go').click(); pg.wait_for_timeout(700); answered(pg).get_by_test_id('answered-seen').click(); until(pg, lambda: answered(pg).count() == 0); talk((42, 'they', '留在值班室。', 'user'), (42, 'it', '好，留在值班室。'), (104, 'they', relay('那两家采购下月还要用。'), 'a2a-relay'), (104, 'it', '两家半年没供过货的，不用你定了：采购下月还要用，先留着。')); look(pg)
    left = until(pg, lambda: item(pg, STORE).count() == item(pg, LIST).count() == 0); pg.reload(); land(pg); look(pg)
    check('他在别处答了的、它自己说不用定了的，这里跟着撤；收走的几件刷新以后也不回来', left and [item(pg, x).count() for x in (NIGHT, STORE, LIST)] == [0, 0, 0] and answered(pg).count() == 0 and not pg.errors and outside == [], [left, [title(pg, x) for x in (NIGHT, STORE, LIST)], answered(pg).all_inner_texts(), pg.errors, outside]); pg.context.close()

    # —— 一张单子列着几件，每件各有建议的；要他亲手办的 ——
    THREE = ['1. 二号柜换一把新锁。', '2. 门禁的登录过期了，领用单传不上去。', '3. 旧货架月底前拆掉：建议拆，腾出来放滤芯。']; BEST, DONE = '按你推荐的做', '我弄好了'
    talk((42, 'they', '库房还有哪些要我办的？', 'user'), (42, 'it', f'等你定的三件，每件都附了建议：\n\n{THREE[0]}\n   - 建议：换。\n   - 理由：旧锁上个月卡了两回。\n{THREE[1]}\n   - 建议：你有空时在值班室那台电脑上点一下登录。\n{THREE[2]}'))
    talk((41, 'they', '昨晚的采集怎么停了？', 'user'), (41, 'it', '采集停了两小时，是登录过期了，别的都正常。\n\n请你到二号库的电脑上点一下「重新登录」，建议今天下班前。'))
    pg = page(cfg['owner']); pg.goto(M + '/'); land(pg); up = until(pg, lambda: title(pg, STORE) == ['有 3 件等你答'] and acts(pg, NIGHT) == [DONE, '去回话', '不用管了'], 9000)
    says = item(pg, STORE).get_by_test_id('todo-matters').locator('li'); lines = [t.split('\n') for t in says.all_inner_texts()]; tap = lambda i: says.nth(i).get_by_role('button').click(); on = lambda: [b.get_attribute('aria-pressed') for b in item(pg, STORE).get_by_test_id('todo-say').all()]
    tap(0); one = on(); tap(2); two = on(); tap(2); back = on()
    check('一张单子列着三件、每件各有建议的，一件一个按钮：字一样，勾的也只是那一件；要他亲手办的写「我弄好了」', up and lines == [[THREE[0], BEST], [THREE[1], DONE], [THREE[2], BEST]] and [one, two, back] == [['true', 'false', 'false'], ['true', 'false', 'true'], ['true', 'false', 'false']], [title(pg, STORE), acts(pg, NIGHT), lines, one, two, back])
    n = heard(); item(pg, STORE).get_by_test_id('todo-reply').click(); pg.clock.fast_forward(5_100); sent = until(pg, lambda: since(n) == [[quoted(THREE[0], BEST), 1, '042']]); look(pg); rest = until(pg, lambda: title(pg, STORE) == ['有 2 件等你答']); tap(0); m = heard(); item(pg, STORE).get_by_test_id('todo-reply').click(); pg.clock.fast_forward(5_100); then = until(pg, lambda: since(m) == [[quoted(THREE[1], DONE), 1, '042']]); look(pg)
    check('答一件走一件：发出去的写明答的是哪一件，剩下的还在；只剩一件了，按钮摆在下面', sent and rest and then and until(pg, lambda: title(pg, STORE) == [THREE[2]]) and acts(pg, STORE) == [BEST, '去回话', '不用管了'], [since(n), rest, then, title(pg, STORE), acts(pg, STORE)])
    phrase = lambda: pg.get_by_test_id('session-phrases').get_by_role('button').all_inner_texts()[:2]; item(pg, NIGHT).get_by_role('link', name='去回话', exact=True).click(); until(pg, lambda: opened(pg, NIGHT) and phrase() != []); first = phrase(); put = lambda what: (pg.get_by_test_id('session-phrases').get_by_role('button', name=what).click(), until(pg, lambda: box(pg).inner_text().strip().endswith(what)), box(pg).inner_text().strip())[2]; draft = [put(DONE), put('接着做'), put(DONE)]; n = heard(); out(pg).click(); sent = until(pg, lambda: since(n) == [[DONE, 1, '041']])
    talk((41, 'it', '核过了，登录是好的，采集接着跑。')); look(pg); check('在它的窗口里，那排现成的话头一句也是「我弄好了」：点了先放进输入框，换点别的一句就换掉；发出去，它核过了，又换回平常那几句', first == [DONE, '接着做'] and draft == [DONE, '接着做', DONE] and sent and until(pg, lambda: phrase() == [BEST, '接着做']) and not pg.errors, [first, draft, since(n), phrase(), pg.errors]); pg.context.close(); talk((42, 'they', '货架也拆。', 'user'), (42, 'it', '好，月底前拆。'))

    # —— 列着的几件里，有两件它另外记着、各有自己的一张：办公室电脑的窗口里那个 ——
    WALL, FAR = '装配图校对', 'claude-code:c4'; OWN = ['二号柜要不要换一把新锁？推荐换：旧锁上个月卡了两回。', '门禁的登录过期了，领用单传不上去，请你去值班室点一下登录。']
    SAYS = f'等你定的三件，每件都附了建议：\n\n{THREE[0]}\n   - 建议：换。\n{THREE[1]}\n   - 建议：你有空时去点一下登录。\n{THREE[2]}'; talk((FAR, 'they', '库房还差哪几件？', 'user'), (FAR, 'it', SAYS)); since_then = time.time() * 1000 + clock[0]
    notes = lambda *own: ctl(away={'can': ['read', 'say'], 'said': {'text': SAYS, 'at': since_then}, 'mtimeMs': since_then, 'waiting': [{'what': what, 'since': since_then} for what in own]}, heard=True)
    notes(*OWN); pg = page(cfg['owner']); home(pg); cards = lambda: sorted(title(pg, WALL)); up = until(pg, lambda: cards() == sorted([*OWN, THREE[2]]), 9000); shown = [cards(), item(pg, WALL).get_by_test_id('todo-matters').count(), len(set(total(pg)))]
    notes(); look(pg); left = until(pg, lambda: cards() == [THREE[2]]); pg.reload(); land(pg); look(pg)
    check('列着三件、有两件它另外记着的：一件只摆一张，单子上只剩第三件；记着的那两件收走了，列着的也不再冒出来', up and shown[1:] == [0, 1] and left and not pg.errors, [shown, left, cards(), pg.errors]); pg.context.close(); ctl(away=None)

    # —— 他在那个窗口里打给程序的命令：不算答了，也不算没人答 ——
    SPEC, LS = '图上的垫片规格改不改？', '!ls ' + ' '.join(f'图纸/{i}号柜' for i in range(40)); talk((FAR, 'they', '垫片那张图核一下。', 'user'), (FAR, 'it', f'核过了，别的都对。\n\n{SPEC}'))
    spoke = lambda: ctl(away={'can': ['read', 'say'], 'mtimeMs': time.time() * 1000 + clock[0]}, heard=True); spoke(); pg = page(cfg['owner']); home(pg); up = until(pg, lambda: title(pg, WALL) == [SPEC], 9000); was = total(pg)
    talk((FAR, 'they', '/usage', {'kind': 'user', 'command': True}), (FAR, 'they', '这一周还剩六成。', 'host'), (FAR, 'they', LS, 'user'), (FAR, 'they', '底座.dwg', 'host')); spoke(); look(pg); look(pg)
    check('他在那个窗口里打了两条给程序的命令，一条写着记号、一条没写：它问的那一件还在，几处的数不变，不多出一件没答的', up and title(pg, WALL) == [SPEC] and total(pg) == was, [up, title(pg, WALL), was, total(pg)])
    item(pg, WALL).get_by_role('link', name='去回话', exact=True).click(); owed(pg).first.wait_for(); aside(FAR, '归档好了。'); spoke(); look(pg); told = lambda: [' '.join(t.split()) for t in pg.locator('.wm-ss-chat [data-context-source]').all_inner_texts()]; until(pg, lambda: told() != [])
    if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, 'typed-1366.png'))
    typed = told(); left = pg.get_by_test_id('seat-conversation-left').count(); mine = ' '.join(pg.locator('[data-chat-flow-kind=user]').all_inner_texts()); pg.locator('.wm-ss-chat [data-context-source]').last.click(); whole = pg.locator('[data-context-injection-body]').last; whole.wait_for(); said = whole.inner_text()
    fits = pg.locator('.wm-ss-chat [data-context-source]').last.evaluate('(e) => [e.getBoundingClientRect().right <= e.parentElement.getBoundingClientRect().right + 1, e.scrollWidth > e.clientWidth]')
    check('在它的窗口里折成一行，写着打了什么，点开看得到程序答的；不画成他说的话，也不写「这句还没有回答」；它问的那一件还摆在上面', typed[-1:] == ['在窗口里打的 ' + f'/usage、{LS}'[:120]] and '/usage' not in mine and '垫片' in mine and left == 0 and [x in said for x in ('/usage', '这一周还剩六成。', LS, '底座.dwg')] == [True] * 4 and [t.startswith(SPEC) for t in owed(pg).all_inner_texts()] == [True] and not pg.errors, [typed, left, mine[-200:], said, owed(pg).all_inner_texts(), pg.errors])
    check('打的很长：那一行放得下，后面的省掉，不伸出去', fits == [True, True], fits)
    pg.context.close(); ctl(away=None); talk((FAR, 'they', '改。', 'user'), (FAR, 'it', '改好了。'))

    # —— 读得省：别的电脑上的一次一个，读不到的过一分钟再试 ——
    talk((105, 'they', '第七章译到哪了？', 'user'), (105, 'it', '第七章译完了。\n\n图上的英文标注留不留？'), (105, 'they', relay('第八章的原稿到了。'), 'a2a-relay'), (105, 'it', '第八章的原稿存好了。')); ctl(mute=105, away={}, heard=True); pg = page(cfg['owner']); late, go = [], []
    pg.route('**/api/node-sessions/messages?*', lambda r: r.fallback() if go or not ('limit=100' in r.request.url and 'steps=none' in r.request.url and 'claude-code' in r.request.url) else late.append(r))
    far = lambda: sum(len(follows(pg, x)) for x in (':c1', ':c4')); near = lambda: len({r['session'] for r in pg.log if r.get('limit') == '100' and r.get('steps') == 'none' and r['session'].startswith('session-')})
    pg.goto(M + '/'); land(pg); until(pg, lambda: far() == 1 and near() > 8, 9000); pg.clock.fast_forward(2_100); pg.wait_for_timeout(600); one = [far(), near()]; go.append(1); [r.fallback() for r in late]; both = until(pg, lambda: far() == 2, 9000)
    check('别的电脑上的一次只看一个，不占着它的线路；自己这几台上的不用等它', one[0] == 1 and one[1] > 8 and both, [one, far()])
    tries = [len(follows(pg, '105'))]; look(pg); tries.append(len(follows(pg, '105'))); ctl(unmute=105); hidden = title(pg, BOOK); look(pg); found = until(pg, lambda: title(pg, BOOK) == ['图上的英文标注留不留？'])
    check('读不到的不一直催，过一分钟再试；读到了，那一件就摆出来', tries == [1, 1] and hidden == [] and found and len(follows(pg, '105')) == 2, [tries, hidden, len(follows(pg, '105')), title(pg, BOOK)]); pg.context.close(); ctl(away=None)
    talk((105, 'they', '都留着。', 'user'), (105, 'it', '好，都留着。'))

    # —— 两档桌面视口：上面摆着几件，下面又有别的 ——
    MANY = [FILTER, '值班室的旧风扇留不留？', '化验单要不要补一份给质检？', '周六的加班餐还订不订？', '备用电缆放在二层还是三层？']
    TASK = '【当前任务】  \n做成什么样：八台泵的润滑周期排成一张表，每台写明油的牌号、几天一次、谁去加，贴在值班室墙上。  \n做到哪：五台排好，三台缺轴承温度。  \n下一步：温度一到就补这三台，再核一遍。  \n能动什么：能改这张表；停机时间要你点头。\n\n---\n\n'
    PICK = "const a = await tools.ask_user_question({questions: [{id: 'when', header: '停机窗口', question: '三号泵的振动连涨三天，哪个时段停下来检查？', options: [{label: '今晚 20:00（推荐）', description: '维修班在岗，备件已经到现场'}, {label: '明早 6:00', description: '多转一夜，每小时看一次温度'}, {label: '先不停'}]}]});\ninspect(JSON.stringify(a.answers))"
    FITS = """() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), chat = r('.wm-ss-chat'), seat = r('[data-composer-seat]'), pane = r('[data-testid=session-window]'), card = document.querySelector('[data-composer-card]'), send = (card.querySelector('[aria-label*=发送]') ?? card).getBoundingClientRect();   // 没字、又在干活的没有「发出」，看框在不在
        return { talk: Math.round(seat.top - chat.top), strip: Math.round(r('[data-testid=session-todo]').height), send: send.top >= chat.top && send.bottom <= chat.bottom, words: r('[data-testid=session-phrases]').bottom <= pane.bottom + 1, wide: [...document.querySelectorAll('.wm-main, .wm-ss-todo, .wm-ss-scroll')].every((e) => e.scrollWidth <= e.clientWidth) } }"""
    CALM = "() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity)"
    AROUND = ':is([aria-label=会话清单], .wm-ss-head, .wm-ss-todo, .wm-ss-task, [data-composer-seat], .wm-ss-say)'
    def measure(pg):
        """颜色变完了再量。点不点得中，在窗口里只量对话以外的：输入框是叠在对话上面的，滚到正中再量，正好量在它底下（对话里的按钮由 sessions-browser 量）"""
        pg.wait_for_timeout(100); until(pg, lambda: pg.evaluate(CALM)); return pg.evaluate(SMALL, AROUND if pg.get_by_test_id('session-window').count() else '.wm-main'), pale_in_both(pg, '.wm-main')
    fine = lambda f: f['talk'] >= 60 and f['strip'] >= 56 and f['send'] and f['words'] and f['wide']
    talk((41, 'they', '把值班室的事理一遍。', 'user'))
    for q in MANY: talk((41, 'it', f'又理好一样。\n\n{q}')); aside(41, '归档好了。')
    talk((44, 'they', '接着排。', 'user'), (44, 'it', TASK + '五台排好了，三台等温度。\n\n七号泵的油嘴要不要换新的？')); aside(44, TASK + '五台排好了，三台等温度。'); by = answered_for(42, KEYS, '留在值班室')
    for w, h in [(1366, 768), (1093, 614)]:
        ctl(row=['甲', 41, {'status': 'idle'}]); pg = page(cfg['owner'], w, h); pg.goto(M + '/'); land(pg); up = until(pg, lambda: item(pg, NIGHT).count() == 3 and answered(pg).count() == 1, 9000); small, pale = measure(pg)
        edge = pg.evaluate("() => { const m = document.querySelector('.wm-main'), right = (s) => [...document.querySelectorAll(s)].map((e) => Math.round(e.getBoundingClientRect().right)); return [m.scrollWidth - m.clientWidth, new Set([...right('[data-testid=home-todo-item]'), ...right('[data-testid=home-answered-item]')]).size] }")
        check(f'{w}×{h}：一个会话问过五件，全景上摆最近的三件，写明更早还有两件；替他答了的和上面的一样宽；点得中，不横着滚，浅色深色都看得清', up and [t for x in item(pg, NIGHT).all() for t in x.locator('.wm-decision-title').all_inner_texts()] == MANY[:1:-1] and '更早还有 2 件没答，进去看' in item(pg, NIGHT).last.inner_text() and edge == [0, 1] and small == [] and pale == [], [title(pg, NIGHT), edge, small[:6], pale[:6]])
        item(pg, NIGHT).first.get_by_role('link', name='去回话', exact=True).click(); until(pg, lambda: opened(pg, NIGHT) and owed(pg).count() > 2); older = pg.get_by_test_id('session-older'); summary = older.locator('summary').inner_text(); older.locator('summary').click(); seen = [t.split('\n')[0] for t in older.get_by_test_id('session-owed').all_inner_texts()]
        box(pg).fill('\n'.join(f'{i}. 第 {i} 件照旧，拆下来的放在值班室后面的架子上，月底一起清。' for i in range(1, 16))); pg.wait_for_timeout(300); fits, (small, pale) = pg.evaluate(FITS), measure(pg); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.press('Delete')
        check(f'{w}×{h}：窗口最上面自己滚，更早的两件收着、点开就看得到；框里是长草稿时，对话至少还露着三行，「发出」、常用的话都看得见', summary == '更早问过、还没答的 2 件' and len(seen) == 2 and all(any(t.startswith(q) for t in seen) for q in MANY[:2]) and fine(fits) and small == [] and pale == [], [summary, seen, fits, small[:6], pale[:6]])
        talk((41, 'it', '备件和人都对过了，停机的事要你定。', {'calls': [[f'pick-{w}', 'run_code', {'description': '问停机窗口', 'timeoutMs': 600_000, 'code': PICK}]]})); ctl(row=['甲', 41, {'status': 'running'}]); look(pg); shown = until(pg, lambda: pg.get_by_test_id('seat-conversation-choice').count() == 1 and pg.get_by_test_id('session-choice').count() == 1); pg.wait_for_timeout(300); fits, (small, pale) = pg.evaluate(FITS), measure(pg)
        check(f'{w}×{h}：又停下来让他选的，选项照旧摆在输入框上面，对话也还露着三行', shown and fine(fits) and (tall := pg.evaluate("() => Math.round(document.querySelector('[data-testid=seat-conversation-choice]').getBoundingClientRect().height)")) >= 150 and small == [] and pale == [], [shown, fits, tall, small[:6], pale[:6]]); ctl(say=[41, 'back', f'pick-{w}', '[]'], row=['甲', 41, {'status': 'idle'}])
        row(pg, OIL).click(); until(pg, lambda: opened(pg, OIL) and owed(pg).count() == 1); open_it = pg.get_by_test_id('session-task-open'); h < 700 and until(pg, lambda: open_it.count() == 1) and open_it.click(); owed(pg).get_by_test_id('owed-read').click(); box(pg).fill('\n'.join(f'{i}. 第 {i} 台照这个周期排。' for i in range(1, 16))); pg.wait_for_timeout(300); fits, (small, pale) = pg.evaluate(FITS), measure(pg)
        check(f'{w}×{h}：下面还有「当前任务」四行的，也一样', fine(fits) and pg.locator('.wm-ss-task').bounding_box()['height'] >= 56 and small == [] and pale == [], [fits, small[:6], pale[:6]])
        check(f'{w}×{h}：没有脚本错误', not pg.errors, pg.errors); pg.context.close()

    # —— 早先问的、没写期限的，收成一行 ——
    SPARE, ROUTE, POWER, FILES = '备件库存核对 2', '巡检路线更新 2', '能耗日报 2', '工单归档 2'; LACK, DATED = '少的两套轴承要不要补？我建议补。', '新路线要不要加上五号库？最晚周三要定。'   # 旧版节点上的 106 到 109，本来就一天多没动了
    def past(hours, *all): ctl(ahead=clock[0] - hours * 3_600_000); talk(*all); keep()
    past(34, (108, 'they', '日报改版的事说一下。', 'user'), (108, 'it', '新版排好了。\n\n旧版的日报还留不留？')); past(33, (108, 'they', relay('日报的抄送加一个人。'), 'a2a-relay'), (108, 'it', '抄送加好了。')); past(32, (107, 'they', '路线改了吗？', 'user'), (107, 'it', f'改好了一半。\n\n{DATED}')); past(30, (106, 'they', '库存核一遍。', 'user'), (106, 'it', f'库存核完了，别的都对。\n\n{LACK}'))
    ctl(row=['乙', 109, {'waiting': [{'what': '前年的纸质工单要不要清掉？', 'since': time.time() * 1000 + clock[0] - 36 * 3_600_000}]}])
    folded, cards = lambda pg: pg.get_by_test_id('older-open').all_inner_texts(), lambda pg: [[x.locator('.wm-decision-title').inner_text(), *x.locator('.wm-decision-actions .ant-btn').all_inner_texts()] for x in pg.get_by_test_id('home-older-item').all()]
    pg = page(cfg['owner']); home(pg); up = until(pg, lambda: folded(pg) == ['早先没答的 3 件'] and title(pg, ROUTE) == [DATED] and len(set(total(pg))) == 1, 12_000); was = total(pg)
    check('昨天以前问的、没写期限的收成一行：写明几件，不算进要他动手的数；写着最晚哪天的，照旧摆着', up and [item(pg, x).count() for x in (SPARE, POWER, FILES)] == [0, 0, 0] and cards(pg) == [] and '3 件早先没答的' in line(pg), [folded(pg), title(pg, ROUTE), [title(pg, x) for x in (SPARE, POWER, FILES)], cards(pg), was, line(pg)])
    pg.get_by_test_id('older-open').click(); wide = until(pg, lambda: cards(pg) == [[LACK, BEST, '去回话', '不用管了'], ['旧版的日报还留不留？', '去回话', '不用管了'], ['前年的纸质工单要不要清掉？', '去回话', '不用管了']]); listed = cards(pg); small, pale = measure(pg); pg.set_viewport_size({'width': 1093, 'height': 614}); narrow = measure(pg); pg.set_viewport_size({'width': 1366, 'height': 768})
    check('点开才列，新的在前，每一件都能「不用管了」；两档视口都点得中，浅色深色都看得清', wide and small == narrow[0] == [] and pale == narrow[1] == [], [listed, small[:6], pale[:6], narrow[0][:6], narrow[1][:6]])
    n = heard(); pg.get_by_test_id('home-older-item').first.get_by_test_id('todo-reply').click(); pg.clock.fast_forward(5_100); sent = until(pg, lambda: [[h[0], h[2]] for h in since(n)] == [[quoted(LACK, BEST), '106']] and folded(pg) == ['早先没答的 2 件']); pg.wait_for_timeout(700)
    pg.get_by_test_id('home-older-item').first.get_by_test_id('todo-let-go').click(); less = until(pg, lambda: folded(pg) == ['早先没答的 1 件'] and '「旧版的日报还留不留？」不用管了' in toasts(pg)); pg.get_by_test_id('undo-last').click(); more = until(pg, lambda: folded(pg) == ['早先没答的 2 件']); pg.wait_for_timeout(700)
    check('在这里也能答：写明答的是哪一件，发出去就从这一行里走；「不用管了」只收那一件，能撤回；要他动手的数没变', sent and less and more and total(pg) == was, [since(n), folded(pg), less, more, toasts(pg), was, total(pg)])
    pg.get_by_test_id('older-let-go').click(); gone = until(pg, lambda: folded(pg) == [] and '早先没答的 2 件都收起来了' in toasts(pg) and '早先没答的' not in line(pg)); pg.get_by_test_id('undo-last').click(); back = until(pg, lambda: folded(pg) == ['早先没答的 2 件'] and cards(pg) == []); pg.wait_for_timeout(700); pg.get_by_test_id('older-let-go').click(); again = until(pg, lambda: folded(pg) == []); pg.reload(); land(pg); look(pg)
    check('「都不用管了」一下全收起来，点错了能一起要回来；刷新以后不回来，写着期限的那件还在', gone and back and again and folded(pg) == [] and title(pg, ROUTE) == [DATED] and total(pg) == was, [gone, back, again, folded(pg), title(pg, ROUTE), was, total(pg), toasts(pg)])
    pg.goto(M + '/sessions'); until(pg, lambda: ROUTE in waiting(pg)); check('收掉的几件，「会话」页也不再当成在等他', ROUTE in waiting(pg) and not {SPARE, POWER, FILES} & set(waiting(pg)) and not pg.errors, [waiting(pg), pg.errors]); pg.context.close()
    talk((40, 'they', '隔天轮。', 'user'), (40, 'it', '照隔天轮排好了。'), (41, 'they', '都照旧。', 'user'), (41, 'it', '好，都照旧。'), (44, 'they', '换新的。', 'user'), (44, 'it', '换好了。'), (106, 'it', '补上了。'), (107, 'they', '加上五号库。', 'user'), (107, 'it', '加好了。')); ctl(row=['甲', 40, {'waiting': []}]); ctl(row=['甲', 'claude-code:c2', {'waiting': []}])
    pg = page(cfg['owner']); home(pg); only = until(pg, lambda: folded(pg) == ['早先没答的 2 件'] and item(pg, NIGHT).count() == pg.get_by_test_id('home-todo-n').count() == pg.get_by_test_id('nav-pending').count() == 0, 12_000)
    check('只剩早先没答的：不说有要他动手的，左边的数也没有，那一行还在', only and line(pg).startswith('眼下没有要你动手的，另有 2 件早先没答的'), [folded(pg), line(pg), [t.split('\n')[:6] for t in pg.get_by_test_id('home-todo-item').all_inner_texts()]]); pg.context.close()

    # —— 普通员工 ——
    pg = page(cfg['person']); asked = []; pg.on('request', lambda r: '/node-sessions' in r.url and asked.append(r.url)); pg.goto(M + '/'); pg.get_by_test_id('home-summary').wait_for(); pg.clock.fast_forward(31_000); pg.wait_for_timeout(700)
    check('普通员工：一次都不去问，浏览器里也什么都不记', asked == [] and pg.evaluate("localStorage.getItem('wm.asks')") is None and answered(pg).count() == 0, [asked, pg.evaluate("localStorage.getItem('wm.asks')")])
    b.close()
try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nsession-asks-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
