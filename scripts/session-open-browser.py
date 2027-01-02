# -*- coding: utf-8 -*-
"""「开一个新会话」、把关掉的接着用、批它动手前问的那一步（会话页，只给市场属主）浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-open-browser.py
只用鼠标走完（属主 2026-12-24 的 OA 产品设计规范）：
  · 从会话页到开好、发出第一句，四下；没点以前不去问能开在哪；一台都不能从这里开的，不给按钮；
  · 在哪开、哪个文件夹、动手前问不问，都是点选；第一句话有现成的，不写也能开；开不了的几台写明为什么；
  · 头一次从这个浏览器办：写着短码，他去那台点了「允许」自己接着办，用的还是原来的编号；不等了、没开成的，写明为什么，选的写的都还在，刷新也在；
  · 答复丢了的、开到一半走开又回来的，拿原来的编号再问，不会开出两个；
  · 开好了就到它的窗口，写着在哪个文件夹、动手前问不问；第一句没说成的，字在输入框里，写明为什么；
  · 它在忙时说的一句排着；停下以后写明它还没看、要再说一句，再说了它按先后接着看；
  · 它动手前停下来问：要跑的命令、要改的内容原样摆全，藏着的字看得见；点一下它就往下做；以后都照办的先说清楚管到哪；全景上也看得到；
  · 最近关掉的点一下接上，原来说过的都在；窗口在那台关掉了的，清单上还在，写「没开着」、收在最后一段，不算停了、不算等他；还能接着用的，就地接上；
  · 都要他亲手点：页面里的脚本点的，一样都不办；
  · 两档桌面视口里主按钮不用滚就看得见，点得到的地方不小于 32×32，不横着滚，浅色深色都看得清；普通员工直接打开地址，一次都不去问。"""
import json, re, sys, time, traceback, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M = cfg['base']
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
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
def by_script(pg, what):
    """页面里的脚本点一下，不是人按的。先歇过浏览器认「刚按过」的 5 秒；点完也歇一下：读页面也算「刚按过」"""
    time.sleep(5.5); pg.context.new_cdp_session(pg).send('Runtime.evaluate', {'expression': f'document.querySelector({json.dumps(what)}).click()'}); time.sleep(.5)

MAC, HOME, WHO, HOUR = 'd0d0d0d0d0d0', '/Users/synthetic', 'a1a1a1a1a1a1', 3_600_000
NAMES = ['巡检看板', '备件台账', '排班小工具', '图纸归档', '能耗日报', '供应商名录', '交接班记录', '说明书翻译', '标签打印', '量具校准']
now = lambda: round(time.time() * 1000)
at = lambda n: f'{HOME}/work/{n}'
CLOSED = [{'id': f'claude-code:s{i}', 'name': f'{n}：上次改到一半', 'folder': at(n), 'at': now() - (i + 1) * 5 * HOUR} for i, n in enumerate(NAMES[:9])] + [{'id': 'antigravity:s9', 'name': '查一遍日志', 'folder': HOME, 'at': now() - 60 * HOUR}]
def offer(closed=CLOSED):
    return {'here': {'workspaces': [{'id': 'w1', 'title': '巡检助理', 'path': '/home/dsh/patrol', 'preset': 'p2'}, {'id': 'w2', 'title': '日报', 'path': '/home/dsh/daily'}], 'presets': [{'id': 'p1', 'name': '通用助理'}, {'id': 'p2', 'name': '巡检员'}]},
            'machines': [{'machine': {'id': MAC, 'name': '合成 Mac', 'seenAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}, 'home': WHO, 'opens': ['claude-code', 'antigravity'], 'folders': [HOME, *map(at, NAMES)], 'closed': closed}]}
ME = {'kind': 'owner', 'id': 'user:root-admin', 'name': 'Synthetic root-admin'}
KNOWS = ('request_id', 'browser', 'speaker', 'time_zone')
made = lambda: ctl()['made']                                       # 那台收到的开会话、批一步
asked_for = lambda b: {k: v for k, v in b.items() if k not in KNOWS}
told = lambda: [g for g in ctl()['got'] if g['path'].endswith('/prompt')]   # 那几台收到的话
near = '.1:' + cfg['sites']['甲'].rsplit(':', 1)[1]
flat = lambda loc: [' '.join(t.split()) for t in loc.all_inner_texts()]

def walk(p):
    b = p.chromium.launch(); outside = []
    def page(who, w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.clock.install()
        pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e))); pg.asked = []
        pg.on('request', lambda r: '/api/node-sessions/open' in r.url and pg.asked.append(r.method))
        return pg
    row = lambda pg, name: pg.get_by_test_id('session-row').filter(has=pg.locator('b', has_text=re.compile(f'^{name}$'))).first
    said = lambda pg: pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]')
    says = lambda pg, text: sum(text in t for t in said(pg).all_inner_texts())
    bar = lambda pg: [pg.locator('.wm-ss-head h2').inner_text(), pg.locator('.wm-ss-head .wm-ss-sign').inner_text(), *flat(pg.locator('.wm-ss-head').get_by_test_id('session-n'))]
    about = lambda pg: pg.get_by_test_id('session-state').inner_text()
    pressed = lambda loc: [t for t, on in zip(flat(loc), loc.evaluate_all("(l) => l.map((e) => e.getAttribute('aria-pressed') === 'true')")) if on]
    kept = lambda pg: json.loads(pg.evaluate("localStorage.getItem('wm.open')") or '{}')
    left_in = lambda pg: pg.locator('[data-composer-input]').inner_text().strip()
    small, pale = lambda pg, root: pg.evaluate(SMALL, root), lambda pg, root: pale_in_both(pg, root)[:6]
    across = lambda pg: pg.evaluate("() => [...document.querySelectorAll('.wm-main, .wm-ss-open, .wm-ss-todo, .wm-ss-scroll')].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.className)")

    # —— 从会话页到开好、发出第一句：四下，不碰键盘 ——
    ctl(opening=offer()); pg = page(cfg['owner']); T = pg.get_by_test_id; taps = []
    skip = T('open-session').locator('section[aria-label="它要改文件、跑命令的时候"] input'); tag = T('session-skips')
    def tap(loc, what): taps.append(what); loc.click()
    new, spot, folder, go, words, code, fault = T('session-new'), T('open-spot'), T('open-folder'), T('open-go'), T('open-words'), T('by-hand-confirm'), T('by-hand-fault')
    pg.goto(M + '/sessions'); said(pg).first.wait_for()
    check('会话页顶上有「开一个新会话」；没点以前，一次都不去问能开在哪', new.inner_text() == '开一个新会话' and pg.asked == [], pg.asked)
    tap(new, '开一个新会话'); T('open-session').wait_for()
    check('在哪开：别的电脑上的在前，一家一个，再是各台 DSH；先选好第一处', flat(spot) == ['Claude Code 合成 Mac', 'Antigravity 合成 Mac', 'DSH ' + near] and pressed(spot) == ['Claude Code 合成 Mac'], [flat(spot), pressed(spot)])
    check('文件夹先摆八个，剩几个写着；没选文件夹不能开，写明还差什么；清单照旧在左边', flat(folder) == ['个人目录 ~', *(f'{n} ~/work' for n in NAMES[:7])] and T('open-more-folders').inner_text() == '再看 3 个' and pressed(folder) == [] and go.is_disabled() and T('open-need').inner_text() == '先选一个文件夹' and row(pg, '点检排班').count() == 1, [flat(folder), pressed(folder), T('open-need').all_inner_texts()])
    check('开不了的几台写明为什么，一个缘故一行；能开什么只问了那一台，问了一次', len(T('open-unable').all_inner_texts()) == 1 and re.fullmatch(r'\.1:\d+、\.1:\d+：市场还不能替你在那台上开，要先配对', T('open-unable').inner_text()) is not None and pg.asked == ['GET'], [T('open-unable').all_inner_texts(), pg.asked])
    T('open-more-folders').click(); more = flat(folder); spot.nth(1).click(); quick = skip.is_checked(); spot.nth(0).click()
    check('「跳过权限」先不勾，Antigravity 先勾着（定过的）；写着选择题还是等他答；换一处，摊开的文件夹收回去', len(more) == 11 and quick and not skip.is_checked() and '它问的选择题，还是等你答' in T('open-session').inner_text() and folder.count() == 8, [len(more), quick, skip.is_checked(), folder.count()])
    tap(folder.filter(has_text='巡检看板'), '巡检看板'); tap(T('open-phrase').first, '现成的一句'); FIRST = words.input_value()
    check('现成的一句写进去就能改；按钮跟着写成「开好并发出」', len(FIRST) > 10 and go.inner_text() == '开好并发出' and go.is_enabled() and T('open-need').count() == 0, [FIRST, go.inner_text()])
    tap(go, '开好并发出'); code.wait_for(); shows, first = ' '.join(code.inner_text().split()), made()[-1]
    check('头一次从这个浏览器办：写着短码，请他去那台点「允许」；办的时候选的先不让改，字还在', shows == '第一次从这个浏览器在那台电脑上办事，要你点一下：那边弹出了一个框，短码是 HKMQ 就点「允许」，这里自动接着办 不等了' and words.input_value() == FIRST and words.is_disabled() and go.is_disabled() and folder.first.is_disabled(), [shows, words.input_value()])
    check('那台收到的：哪台电脑、哪个人的目录、哪一家、哪个文件夹、动手前要问；是他本人、从哪个浏览器', asked_for(first) == {'machine': MAC, 'home': WHO, 'harness': 'claude-code', 'folder': at('巡检看板'), 'asks_first': True} and first['speaker'] == ME and re.fullmatch(r'[\w-]{32,64}', first['browser']['id']) is not None and first['browser']['name'].startswith('Chrome · '), first)
    code.get_by_role('button', name='不等了').click(); fault.wait_for()
    check('不等了：写明没有开，选的写的都还在，还能再点', fault.inner_text() == '没有再等，没有开。写的都还在。' and words.input_value() == FIRST and pressed(folder) == ['巡检看板 ~/work'] and go.is_enabled(), [fault.all_inner_texts(), words.input_value(), pressed(folder)])
    pg.reload(); T('open-session').wait_for()
    check('刷新也还在', [words.input_value(), pressed(spot), pressed(folder)] == [FIRST, ['Claude Code 合成 Mac'], ['巡检看板 ~/work']], [words.input_value(), pressed(spot), pressed(folder)])
    n, t = len(made()), len(told()); go.click(); code.wait_for(); ctl(allow=True); pg.clock.fast_forward(3_100); T('session-conversation').wait_for(); tries = made()[n:]
    check('他点了「允许」，这里自己接着办：几次都是同一个编号', len(tries) == 2 and len({x['request_id'] for x in tries}) == 1 and tries[0]['request_id'] != first['request_id'], tries)
    sent = told()[t:]; ID = sent[0]['body']['id'] if sent else ''
    check('接着就把第一句发给它，当他本人说的；只发了一次', [(g['body']['text'], g['body']['speaker'], g['by']) for g in sent] == [(FIRST, ME, 1)] and ID.startswith('claude-code:w'), sent)
    check('到了它的窗口：写着在干活、动手前先问你，名字就是文件夹的不写第二遍；那句话在里面，只有一句，写着是他本人说的', until(pg, lambda: bar(pg)[:2] == ['巡检看板', '在干活']) and about(pg) == '合成 Mac · 动手前先问你' and tag.count() == 0 and 'Claude Code' in pg.locator('.wm-ss-head').inner_text() and until(pg, lambda: says(pg, FIRST) == 1) and until(pg, lambda: ME['name'] + '（本人）' in said(pg).last.inner_text()) and urllib.request.quote(ID, safe='') in pg.url and 'new=' not in pg.url, [bar(pg), about(pg), says(pg, FIRST), pg.url])
    check('从会话页到开好、发出第一句，四下；写过的那份收掉了，选过的地方留着', len(taps) == 4 and kept(pg).get('words') == '' and 'sent' not in kept(pg) and kept(pg)['folder'] == at('巡检看板'), [taps, kept(pg)])
    check('左边的清单上也有它了，在「在干活」里，只有一个', until(pg, lambda: pg.locator('[data-testid=sessions-working] .wm-ss-name b').all_text_contents().count('巡检看板') == 1), pg.locator('[data-testid=sessions-working] .wm-ss-name b').all_text_contents())
    receipt, lined = T('seat-conversation-receipt'), pg.locator('[data-queue-dock] li'); T('session-phrases').get_by_role('button').first.click(); MORE = left_in(pg); pg.locator('[data-composer-card] [aria-label*=发送]:visible').click()
    check('它在忙时再说一句：照那台说的，写明这一轮完了才看到；这句在输入框上面排着', until(pg, lambda: receipt.all_inner_texts() == ['送到了。它在忙，手上这一轮完了就看到。']) and len(MORE) > 3 and [t.split()[0] for t in lined.all_inner_texts()] == [MORE], [receipt.all_inner_texts(), MORE, lined.all_inner_texts()])
    parked = T('seat-conversation-parked'); T('session-stop').click(); pg.wait_for_timeout(300); T('dsh-conversation-stop-submit').click()
    check('停下以后：写明排着的它还没看、要再说一句才接着看，不再写「这一轮完了就看到」；那句还列着，签变成空着', until(pg, lambda: parked.all_inner_texts() == ['停下了。排着的 1 句它还没看，你再说一句，它按先后接着看。'] and receipt.count() == 0 and bar(pg)[1] == '空着' and '排着 1 句' in about(pg)) and [t.split()[0] for t in lined.all_inner_texts()] == [MORE], [parked.all_inner_texts(), receipt.all_inner_texts(), bar(pg), about(pg), lined.all_inner_texts()])
    T('session-phrases').get_by_role('button').nth(1).click(); NEXT = left_in(pg); pg.locator('[data-composer-card] [aria-label*=发送]:visible').click()
    check('再说一句：它先看排着的那句，刚说的排在后面；那一行收起，写着这一轮完了就看到', until(pg, lambda: says(pg, MORE) == 1 and [t.split()[0] for t in lined.all_inner_texts()] == [NEXT] and parked.count() == 0 and receipt.all_inner_texts() == ['送到了。它在忙，手上这一轮完了就看到。'] and bar(pg)[1] == '在干活') and len(NEXT) > 1 and NEXT != MORE, [says(pg, MORE), lined.all_inner_texts(), parked.all_inner_texts(), receipt.all_inner_texts(), bar(pg)])

    # —— 它动手前停下来问 ——
    COMMAND = f'cd {at("巡检看板")} && pnpm install && \\\n  pnpm run build\u202e -- --minify\nrm -rf dist'
    CHANGES = [{'path': at('巡检看板') + '/src/筛选.tsx', 'before': "const kinds = ['日检'];\nexport default kinds;", 'after': "const kinds = ['日检', '周检'];\nexport default kinds;"}, {'path': at('巡检看板') + '/说明.md', 'after': '# 巡检看板\n'}]
    OPTIONS = [{'key': 'b', 'kind': 'allow_always', 'name': 'Yes, and allow similar commands'}, {'key': 'a', 'kind': 'allow_once', 'name': 'Yes'}, {'key': 'c', 'kind': 'reject_once', 'name': 'No'}]
    ctl(say=[ID, 'it', '看完了：筛选现在要打字。我先装依赖、建一遍。'])
    ctl(row=['甲', ID, {'state': 'stopped', 'why': 'dialog', 'mtimeMs': now(), 'asks': [{'key': 'k1', 'at': now(), 'kind': 'execute', 'title': COMMAND.split('\n')[0], 'command': COMMAND, 'options': OPTIONS}, {'key': 'k2', 'at': now() + 5, 'kind': 'edit', 'title': 'Edit 2 files', 'changes': CHANGES, 'cut': True, 'options': OPTIONS}]}])
    pg.goto(M + '/'); item = T('home-todo-item').filter(has_text='等你批'); item.first.wait_for(); lines = flat(item)
    check('全景上写着它要做什么，一步一条，按钮是「去批」', len(lines) == 2 and '停着等你 巡检看板' in lines[0] and f'要跑一条命令，等你批：cd {at("巡检看板")}' in lines[0] and '要改文件，等你批：筛选.tsx、说明.md' in lines[1] and all(x.endswith('去批') for x in lines), lines)
    item.first.get_by_text('去批').click(); card = T('session-permit'); card.first.wait_for()
    check('点过去：签上写停着等你，两步一步一张；清单上也写着', until(pg, lambda: bar(pg) == ['巡检看板', '停着等你', '2 件等你定']) and card.count() == 2 and '要跑一条命令，等你批' in row(pg, '巡检看板').inner_text(), [bar(pg), card.count(), row(pg, '巡检看板').inner_text()])
    text = T('permit-command').evaluate('(e) => e.textContent')
    check('要跑的命令一个字不少：折着的几行都在，会把字倒过来的那个字符写成了编号', text == COMMAND.replace('\u202e', '⟨U+202E⟩') and text.count('\n') == 2, text)
    changed = T('permit-change').evaluate_all('(l) => l.map((e) => [...e.children].map((x) => x.localName + ": " + x.textContent))')
    check('要改的内容改前改后都摆着，新写的只有改后的；太长只给了一部分的写明', changed == [["del: − const kinds = ['日检'];\n− export default kinds;", "ins: + const kinds = ['日检', '周检'];\n+ export default kinds;"], ['ins: + # 巡检看板\n+ ']] and T('permit-cut').count() == 1 and '改 ' + CHANGES[0]['path'] in card.nth(1).inner_text() and '新写 ' + CHANGES[1]['path'] in card.nth(1).inner_text(), [changed, card.nth(1).inner_text()])
    button = lambda i, name: card.nth(i).get_by_role('button', name=name, exact=True)
    check('能点的几样：先是只管这一次的，再是以后都照办的；整块只有一个主按钮；停着也能叫它停下这一轮', [flat(card.nth(i).get_by_test_id('permit-answer')) for i in (0, 1)] == [['这次可以', '不行', '以后都可以']] * 2 and pg.locator('.wm-ss-todo .ant-btn-primary').count() == 1 and until(pg, lambda: T('session-stop').count() == 1), [flat(T('permit-answer')), pg.locator('.wm-ss-todo .ant-btn-primary').count(), T('session-stop').count()])
    n = len(made()); by_script(pg, '[data-testid=permit-answer]'); fault.wait_for()
    check('页面里的脚本点「这次可以」：没有批，写明只认他亲手点', '只认市场属主本人在页面上亲手点' in fault.inner_text() and len(made()) == n and card.count() == 2, [fault.all_inner_texts(), made()[n:]])
    button(0, '这次可以').click(); until(pg, lambda: len(made()) == n + 1); one = made()[-1]; pg.clock.fast_forward(2_100)
    check('他点「这次可以」：那台收到的是这一步、这个回答；这一张收走，另一张还在', asked_for(one) == {'id': ID, 'key': 'k1', 'option': 'a'} and one['speaker'] == ME and 'browser' in one and until(pg, lambda: card.count() == 1) and '要改文件' in card.inner_text() and bar(pg)[1] == '停着等你', [one, card.count(), bar(pg)])
    button(0, '以后都可以').click(); ask = pg.locator('.ant-popconfirm:not(.ant-popover-hidden)'); ask.wait_for(); says_there, quiet = ' '.join(ask.inner_text().split()), len(made()) == n + 1
    ask.get_by_role('button', name='以后都可以').click(); until(pg, lambda: len(made()) == n + 2); two = made()[-1]; pg.clock.fast_forward(2_100)
    check('以后都照办的先问一句，写着那边的原话；点了才答', quiet and says_there.startswith('以后同样的都让它做，不再问你 那边写的是：Yes, and allow similar commands') and asked_for(two) == {'id': ID, 'key': 'k2', 'option': 'b'}, [quiet, says_there, two])
    check('都答完了：它接着做，签跟着变，上面收起', until(pg, lambda: bar(pg) == ['巡检看板', '在干活']) and card.count() == 0 and T('session-todo').count() == 0, [bar(pg), card.count()])

    # —— 答复丢了、说了为什么没开、第一句没说成、走开又回来 ——
    def fill(name, text=''): new.click(); T('open-session').wait_for(); folder.filter(has_text=name).first.click(); words.fill(text)
    fill('备件台账'); n = len(made()); ctl(misses=['lost']); check('不写第一句也能开，按钮写「开新会话」', go.inner_text() == '开新会话' and go.is_enabled(), go.inner_text())
    go.click(); until(pg, lambda: len(made()) == n + 1); pg.wait_for_timeout(300); pg.clock.fast_forward(3_100); T('session-conversation').wait_for(); tries = made()[n:]; pg.clock.fast_forward(31_000)
    check('开成了、答复丢在半路：自己拿同一个编号再问，不会开出两个', len(tries) == 2 and len({x['request_id'] for x in tries}) == 1 and until(pg, lambda: bar(pg)[0] == '备件台账') and row(pg, '备件台账').count() == 1 and pg.locator('.wm-ss-name b', has_text=re.compile('^备件台账$')).count() == 1, [tries, bar(pg), pg.locator('.wm-ss-name b', has_text='备件台账').count()])
    empty = T('seat-conversation-empty')
    first_words = lambda: T('session-phrases').get_by_role('button').all_inner_texts()
    check('还没说过话的，窗口里写一句，输入框等着；下面现成的话是给头一句用的，点一下填好', until(pg, lambda: empty.all_inner_texts() == ['还没说过话。在下面说第一句。']) and left_in(pg) == '' and bar(pg)[1] == '空着' and len(first_words()) == 3 and first_words()[0] == FIRST, [empty.all_inner_texts(), left_in(pg), bar(pg), first_words()])
    fill('排班小工具', '先看看夜班怎么轮的。'); ctl(misses=[[409, 'not-signed-in']]); n = len(made()); go.click(); fault.wait_for(); first_why = fault.inner_text(); gets = pg.asked.count('GET')
    ctl(misses=[[409, 'folder']]); go.click(); until(pg, lambda: fault.all_inner_texts() not in ([], [first_why]))
    check('没开成的照那台说的写清楚；是选的那样没有了的，再问一次能开什么；字都在', first_why == '那台电脑上的 Claude Code 还没登录，先到那边登录。' and fault.inner_text() == '那台现在不让在这个文件夹里开，换一个再点。' and until(pg, lambda: pg.asked.count('GET') == gets + 1) and words.input_value() == '先看看夜班怎么轮的。' and len({x['request_id'] for x in made()[n:]}) == 2, [first_why, fault.all_inner_texts(), pg.asked, made()[n:]])
    ctl(windows=['closed']); go.click(); T('session-conversation').wait_for(); unsent = T('seat-conversation-send-error')
    check('开好了、第一句没说成：到了它的窗口，字在输入框里，写明为什么', until(pg, lambda: left_in(pg) == '先看看夜班怎么轮的。') and until(pg, lambda: unsent.all_inner_texts() == ['那个会话已经不在它的窗口里了，这句没有送过去。']) and kept(pg)['words'] == '', [left_in(pg), unsent.all_inner_texts(), kept(pg)])
    pg.reload(); T('session-conversation').wait_for()
    check('这时候刷新：字还在输入框里，上面照样写着几点、为什么没送到', until(pg, lambda: left_in(pg) == '先看看夜班怎么轮的。' and re.fullmatch(r'上次（\d\d:\d\d）没送到：那个会话已经不在它的窗口里了，这句没有送过去。', ''.join(unsent.all_inner_texts()).strip()) is not None), [left_in(pg), unsent.all_inner_texts()])
    t = len(told()); pg.locator('[data-composer-card] [aria-label*=发送]:visible').click()
    check('再点一次「发出」就送进去了', until(pg, lambda: left_in(pg) == '') and [g['body']['text'] for g in told()[t:]] == ['先看看夜班怎么轮的。'] and unsent.count() == 0, [left_in(pg), told()[t:]])
    n = len(made()); fill('图纸归档', '看一眼目录。'); by_script(pg, '[data-testid=open-go]'); fault.wait_for()
    check('页面里的脚本点「开好并发出」：没有开，写明只认他亲手点', '只认市场属主本人在页面上亲手点' in fault.inner_text() and len(made()) == n, [fault.all_inner_texts(), made()[n:]]); check('页面没有报错', pg.errors == [], pg.errors[:3]); pg.context.close()
    pg = page(cfg['owner']); T = pg.get_by_test_id; new, folder, go, words, code, fault = T('session-new'), T('open-folder'), T('open-go'), T('open-words'), T('by-hand-confirm'), T('by-hand-fault')
    pg.goto(M + '/sessions'); said(pg).first.wait_for(); was = bar(pg)[0]; new.click(); T('open-session').wait_for(); folder.filter(has_text='能耗日报').click(); words.fill('缺哪两天的数？'); n = len(made()); go.click(); code.wait_for(); T('open-back').click(); said(pg).first.wait_for(); here = bar(pg)[0]
    pg.clock.fast_forward(3_100); pg.wait_for_timeout(400); pg.clock.fast_forward(3_100); pg.wait_for_timeout(400); asks = len(made()) - n
    new.click(); T('open-session').wait_for(); still = [words.input_value(), pressed(folder)]; go.click(); until(pg, lambda: len(made()) > n + asks); ctl(allow=True); pg.clock.fast_forward(3_100); T('session-conversation').wait_for()
    ours = next(x['id'] for x in pg.request.get(M + '/api/node-sessions').json()['nodes'] if x['address'].endswith(near)); there = [s['id'] for s in pg.request.get(f'{M}/api/node-sessions?node={ours}').json()['sessions'] if s.get('folder') == at('能耗日报')]
    check('等他点「允许」的时候走开，回到原来看的那个，不再接着问；再回来选的写的都在，点一下接着办，只开出一个', here == was and asks == 1 and still == ['缺哪两天的数？', ['能耗日报 ~/work']] and until(pg, lambda: bar(pg)[0] == '能耗日报') and len(there) == 1, [here, was, asks, still, there, [x['request_id'] for x in made()[n:]], bar(pg)])

    # —— 最近关掉的，接着用 ——
    new.click(); T('open-session').wait_for(); words.fill('这句先放着。'); shut = T('open-shut').locator('li'); jump = T('open-to-shut'); jump.click(); pg.wait_for_timeout(300)
    seen = shut.first.evaluate("(e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight }"); some = shut.count(); T('open-more-shut').click(); names = flat(shut)
    check('最近关掉的也在这一页，写着在哪台、哪一家、哪个文件夹、几时关的；点上面的按钮直接看到', jump.inner_text() == '最近关掉的 10 个' and seen and some == 8 and len(names) == 10 and re.fullmatch(r'巡检看板：上次改到一半 5 小时前 Claude Code 合成 Mac · 巡检看板 跳过权限 接着用', names[0]) is not None and names[-1].startswith('查一遍日志 '), [jump.inner_text(), seen, some, names[:2], names[-1:]])
    n = len(made()); shut.first.get_by_role('button', name='接着用').click(); T('session-conversation').wait_for()
    check('点一下接上：那台收到的是接哪一个，不另选文件夹；到它的窗口，原来说过的都在，能接着说', until(pg, lambda: bar(pg)[0] == '巡检看板：上次改到一半') and until(pg, lambda: says(pg, '说到第三页，剩下两页还没核。') == 1) and asked_for(made()[-1]) == {'machine': MAC, 'home': WHO, 'session': 'claude-code:s0', 'asks_first': True} and T('session-skips').count() == 0 and len(made()) == n + 1 and until(pg, lambda: pg.locator('[data-composer-card] [aria-label*=发送]:visible').count() == 1), [bar(pg), said(pg).all_inner_texts(), made()[n:]])
    new.click(); T('open-session').wait_for()
    check('没说完的第一句不是说给它的，还留着；接上了的不再列', words.input_value() == '这句先放着。' and T('open-to-shut').inner_text() == '最近关掉的 9 个', [words.input_value(), T('open-to-shut').all_inner_texts()])
    jump.click(); one = shut.first; one.get_by_text('跳过权限').click(); picked = [e.is_checked() for e in shut.locator('.wm-open-skip input').all()]; n = len(made()); one.get_by_role('button', name='接着用').click(); T('session-conversation').wait_for(); got = asked_for(made()[-1])
    check('接着用时勾了「跳过权限」：只勾了这一个，那台收到的是不问；窗口标题和清单上都一直写着', picked[0] and not picked[1] and len(made()) == n + 1 and got['asks_first'] is False and until(pg, lambda: pg.locator('.wm-ss-head').get_by_test_id('session-skips').count() == 1 and T('session-skips').count() == 2), [picked, got, T('session-skips').count()])
    AWAY = 'claude-code:c4'; desk = {'id': MAC, 'name': '合成 Mac', 'seenAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
    heads = lambda: [c for c in flat(T('sessions-many').get_by_role('button')) if re.search('等你|停了|断了|没开着', c)]; pg.goto(M + '/sessions'); until(pg, lambda: len(heads()) == 3); was = heads()
    GONE, BACK = {'machine': desk, 'state': 'stopped', 'why': 'exited', 'mute': 'exited', 'can': ['read'], 'waiting': [{'what': '孔距照总图，还是照部件图？', 'since': desk['seenAt']}]}, {'id': AWAY, 'name': '装配图校对', 'folder': at('图纸归档'), 'at': now()}
    ctl(opening=offer([]), away=GONE); mute, up, gone, find = T('session-mute'), T('session-take-up'), T('sessions-closed'), T('sessions-find')
    pg.goto(M + '/'); T('home-talk').first.wait_for(); home = pg.locator('.wm-main').inner_text(); pg.goto(M + '/sessions'); said(pg).first.wait_for(); gone.wait_for()
    folded = [' '.join(gone.inner_text().split()), gone.get_by_test_id('session-row').count()]; last = flat(pg.locator('.wm-ss-part > h2'))[-1]; until(pg, lambda: heads() == was); heading = heads(); find.fill('装配图'); row(pg, '装配图校对').wait_for(); found = flat(pg.locator('.wm-ss-part > h2'))
    card = row(pg, '装配图校对').evaluate("(e) => { const c = e.closest('.wm-state-card'); return [c.dataset.tone, c.querySelector('.wm-ss-sign').textContent, c.querySelectorAll('.wm-ss-ask, [data-testid=session-n]').length] }"); find.fill('')
    check('窗口在那台关掉了的，清单上还在：收在最后一段，按名字找得到；签上写没开着，不上色；它记着等他定的，要等它再打开，首页和「等你」里都不提，页头也不数', folded == ['没开着 1', 0] and last == '没开着 1' and found == ['没开着 1'] and card == ['plain', '没开着', 0] and '装配图校对' not in home and heading == was != [], [folded, last, found, card, '装配图校对' in home, was, heading])
    pg.goto(M + '/sessions?s=' + urllib.request.quote(AWAY)); mute.wait_for(); until(pg, lambda: pg.asked[-1:] == ['GET'] and gone.get_by_test_id('session-row').count() == 1); pg.wait_for_timeout(300); early = [up.count(), mute.inner_text(), bar(pg), gone.get_by_test_id('session-row').count()]
    ctl(opening=offer([BACK])); pg.clock.fast_forward(35_100); up.wait_for()
    check('点开它：写着没开着、到哪台上重新打开；那台过一会儿才列出来的，自己再问一次，给「接着用」，两条路都写着', early == [0, '它没开着。要接着说，到「合成 Mac」上重新打开。', ['装配图校对', '没开着'], 1] and mute.inner_text() == '它没开着。要接着说，点「接着用」，或者到「合成 Mac」上重新打开。' and up.get_by_role('button').all_inner_texts() == ['接着用'] and not up.get_by_role('checkbox').is_checked(), [early, mute.all_inner_texts(), up.all_inner_texts()])
    n = len(made()); ctl(lag=3_000); up.get_by_text('跳过权限').click(); up.get_by_role('button').click(); box = pg.locator('[data-composer-card] [aria-label*=发送]:visible'); until(pg, lambda: len(made()) == n + 1); pg.wait_for_timeout(600)
    late = [up.get_by_role('button').is_enabled(), flat(T('by-hand-doing')), box.count()]
    check('在它自己的窗口里勾了再接，也是不问', made()[-1]['asks_first'] is False, made()[-1])
    check('点一下就地接上：那台晚几秒才报上来，这几秒按钮点不了第二次，写着正在接上；一报上来输入框就回来，不等下一次例行的读', late == [False, ['正在接上…'], 0] and until(pg, lambda: mute.count() == up.count() == 0 and box.count() == 1, 9000) and bar(pg)[0] == '装配图校对' and len(made()) == n + 1, [late, mute.all_inner_texts(), up.count(), box.count(), bar(pg), len(made()) - n]); ctl(lag=0)

    # —— 在那台 DSH 上开 ——
    ctl(opening=offer()); new.click(); T('open-session').wait_for(); words.fill(''); T('open-spot').last.click(); titles = pg.locator('[data-testid=open-session] h3').all_inner_texts(); space = flat(folder); folder.first.click(); role = T('open-role').inner_text().strip(); folder.nth(1).click(); plain = T('open-role').inner_text().strip(); folder.first.click()
    check('DSH 上选工作区和角色：角色先照那个工作区上次用的，没有的写照平常的', titles[:3] == ['在哪开', '在哪个工作区', '用哪个角色'] and space == ['巡检助理 ~/patrol', '日报 ~/daily'] and [role, plain] == ['巡检员', '照那台平常的'], [titles, space, role, plain])
    n = len(made()); go.click(); T('session-conversation').wait_for(); body = made()[-1]
    check('开好了到它的窗口，等他说第一句；那台收到工作区和角色，没有浏览器的事', asked_for(body) == {'harness': 'dsh', 'workspace': 'w1', 'preset': 'p2'} and 'browser' not in body and body['speaker'] == ME and until(pg, lambda: T('seat-conversation-empty').count() == 1) and until(pg, lambda: bar(pg) == ['巡检助理', '空着']) and len(made()) == n + 1, [body, bar(pg), T('seat-conversation-empty').count()])
    ctl(misses=['alone']); new.click(); T('open-session').wait_for(); folder.nth(1).click(); words.fill('发昨天的日报。'); go.click(); alone = T('open-alone'); alone.wait_for(); link = alone.get_by_role('link')
    check('开成了、没接进网络的：照实说，给一个去那台打开它的按钮，字留着', alone.inner_text().startswith('开好了。它没接进网络，在这里说不了话，到那台 DSH 里打开它。第一句话还在上面，可以带过去。') and link.get_attribute('target') == '_blank' and re.fullmatch(re.escape(cfg['sites']['甲']) + r'/#a2a-session=session-[0-9a-f-]{36}', link.get_attribute('href')) is not None and words.input_value() == '发昨天的日报。', [alone.inner_text(), link.get_attribute('href'), words.input_value()])
    ctl(opening=None); pg.reload(); T('open-nowhere').wait_for()
    check('一台都不能开的：照实说，几台各为什么；没有主按钮', T('open-nowhere').inner_text() == '现在没有一台能从这里开。缘故写在下面。' and any(near in t and '那台的 A2A-NET 还没升级，还不能从这里开会话' in t for t in T('open-unable').all_inner_texts()) and go.count() == 0 and T('open-back').count() == 1, [T('open-nowhere').inner_text(), T('open-unable').all_inner_texts()])
    check('页面没有报错', pg.errors == [], pg.errors[:3]); pg.context.close()

    # —— 两档桌面视口 ——
    ctl(opening=offer(), away=False); EDIT = {'key': 'k9', 'at': now(), 'kind': 'edit', 'title': 'Edit 2 files', 'changes': CHANGES, 'options': OPTIONS}
    for w, h in [(1366, 768), (1093, 614)]:
        pg = page(cfg['owner'], w, h); T = pg.get_by_test_id; pg.goto(M + '/sessions'); said(pg).first.wait_for(); T('sessions-many').wait_for()   # 有个停着等他选的先开了，几张小卡等清单摆好才有
        pg.add_style_tag(content='::-webkit-scrollbar { width: 15px; height: 15px }')  # Windows 上滚动条要占地方
        head = pg.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), b = r('[data-testid=session-new]'), t = b.top + b.height / 2, many = r('[data-testid=sessions-many]'); return [b.right <= innerWidth, b.height >= 32, many.right <= b.left ? Math.abs(many.top + many.height / 2 - t) < 12 : many.bottom <= b.top, r('.wm-ss-two').top <= (innerWidth > 1200 ? 72 : 108)] }")
        check(f'{w}×{h}：「开一个新会话」在页头里，不盖住几张小卡；宽的排成一行，窄的至多两行', head == [True] * 4, head)
        T('session-new').click(); T('open-session').wait_for(); T('open-folder').nth(1).click(); T('open-phrase').nth(1).click(); pg.wait_for_timeout(300)
        fits = pg.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), go = r('[data-testid=open-go]'), pane = r('[data-testid=session-window]'); return [go.bottom <= Math.min(innerHeight, pane.bottom), go.top > pane.top, Math.round(r('[data-testid=open-session]').height)] }")
        check(f'{w}×{h}：主按钮不用滚就看得见，选的那几样至少露着一半高；不横着滚，点得中，浅色深色都看得清', fits[:2] == [True, True] and fits[2] >= h * .4 and across(pg) == [] and small(pg, '.wm-main') == [] and pale(pg, '.wm-main') == [], [fits, across(pg), small(pg, '.wm-main')[:6], pale(pg, '.wm-main')])
        T('open-to-shut').click(); pg.wait_for_timeout(300)
        check(f'{w}×{h}：最近关掉的那几张也点得中、看得清', small(pg, '[data-testid=session-window]') == [] and pale(pg, '[data-testid=session-window]') == [], [small(pg, '[data-testid=session-window]')[:6], pale(pg, '[data-testid=session-window]')])
        ctl(opening=offer([BACK]), away=GONE); pg.goto(M + '/sessions?s=' + urllib.request.quote(AWAY)); T('session-take-up').wait_for(); until(pg, lambda: said(pg).count() > 0); pg.wait_for_timeout(300)
        room = pg.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), pane = r('[data-testid=session-window]'), b = r('[data-testid=session-take-up] button'), t = r('[data-testid=session-mute]'); return [b.bottom <= Math.min(innerHeight, pane.bottom), t.bottom <= b.top + 1, Math.round(r('.wm-ss-chat').height)] }")
        check(f'{w}×{h}：没开着的那个：去哪打开、「接着用」都不用滚就看得见，对话没被挤没；点得中，浅色深色都看得清', room[:2] == [True, True] and room[2] >= h * .4 and across(pg) == [] and small(pg, '[data-testid=session-window]') == [] and pale(pg, '[data-testid=session-window]') == [], [room, across(pg), small(pg, '[data-testid=session-window]')[:6], pale(pg, '[data-testid=session-window]')]); ctl(opening=offer(), away=False)
        ctl(row=['甲', ID, {'state': 'stopped', 'why': 'dialog', 'mtimeMs': now(), 'asks': [{'key': 'k8', 'at': EDIT['at'] - 5, 'kind': 'execute', 'title': 'x', 'command': COMMAND + '\n' + '\n'.join(f'echo 第 {i} 步，核一遍再往下' for i in range(30)), 'options': OPTIONS}, EDIT]}]); pg.goto(M + '/sessions?s=' + urllib.request.quote(ID)); T('session-permit').first.wait_for(); until(pg, lambda: said(pg).count() > 0); pg.wait_for_timeout(500)
        size = pg.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), a = r('[data-testid=permit-answer]'), t = r('.wm-ss-todo'), c = r('[data-testid=permit-command]'); return { button: a.top >= t.top && a.bottom <= t.bottom, lines: Math.floor((Math.min(c.bottom, t.bottom) - c.top) / 20), talk: Math.round(r('[data-composer-seat]').top - r('.wm-ss-chat').top), inside: r('[data-composer-card]').bottom <= innerHeight } }")
        check(f'{w}×{h}：命令很长：按钮和头几行一起看得见，剩下的自己滚；对话和输入框没被挤没', size['button'] and size['lines'] >= 3 and size['talk'] >= 40 and size['inside'] and across(pg) == [] and small(pg, '.wm-ss-todo') == [] and pale(pg, '.wm-ss-todo') == [], [size, across(pg), small(pg, '.wm-ss-todo')[:6], pale(pg, '.wm-ss-todo')])
        pg.locator('.wm-ss-todo').evaluate('(e) => { e.scrollTop = 200 }'); pg.wait_for_timeout(200); stuck = pg.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), a = r('[data-testid=permit-answer]'), t = r('.wm-ss-todo'); return a.top >= t.top && a.bottom <= t.bottom }")
        check(f'{w}×{h}：往下看命令，按钮跟着，看完就能点', stuck, stuck); check(f'{w}×{h}：页面没有报错', pg.errors == [], pg.errors[:3]); pg.context.close()

    # —— 没有一台能替他办的；普通员工 ——
    pg = page(cfg['owner']); pg.route(re.compile(r'/api/node-sessions$'), lambda r: (lambda a: r.fulfill(response=a, body=json.dumps({**(d := a.json()), 'nodes': [{**x, 'voice': False} for x in d['nodes']]})))(r.fetch())); pg.goto(M + '/sessions'); said(pg).first.wait_for()
    check('没有一台认他本人的话：不给「开一个新会话」', pg.get_by_test_id('session-new').count() == 0 and pg.get_by_test_id('session-row').count() > 5, pg.get_by_test_id('session-new').count()); pg.context.close()
    pg = page(cfg['person']); pg.goto(M + '/sessions?new=1'); pg.get_by_test_id('sessions-problem').wait_for()
    check('普通员工直接打开地址：只有一句话，一次都不去问能开在哪', '只有市场属主' in pg.get_by_test_id('sessions-problem').inner_text() and pg.get_by_test_id('open-session').count() == pg.get_by_test_id('session-new').count() == 0 and pg.asked == [], pg.asked)
    check('外面的地址一个都没去取', outside == [], outside[:3]); pg.context.close(); b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1200:])
print(f'session-open-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
