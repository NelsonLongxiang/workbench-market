# -*- coding: utf-8 -*-
"""会话里的长话都是全文，不用他点。浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起（假节点照真的规矩，一次最多给一段话的 4000 字）：
     node scripts/sessions-browser.mjs scripts/session-whole-browser.py
  · 五千字带表格的、两万字带表格和代码的、他自己贴的九千字：先看得到开头、写着后面还有多少字，读齐了整条换上，和原文一字不差，表格、代码块是整的；
  · 别的电脑上的窗口（线路慢，头一页每段只要两千字）：每一条都补全，不止最后几条；往前翻出来的、开着的时候新说的，也补；
  · 换上来的时候画面不跳：正往上看的，眼前那一行不动；停在最新一句上的，还在最底下；点开着的不收回去；
  · 真读不到的：写还有多少字没读到，点「再试一次」就接着读；别的话照看，输入框照用；
  · 两档桌面视口：按钮够大、看得清、不横着滚。WHOLE_SHOT_DIR 写了就存图。"""
import json, os, re, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M, SHOTS = cfg['base'], os.environ.get('WHOLE_SHOT_DIR', '')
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

NEAR, FAR, WHERE = 'session-00000000-0000-4000-8000-' + f'{42:012d}', 'claude-code:c4', '合成办公室电脑'
now, iso = lambda: round(time.time() * 1000), lambda ms: time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(ms / 1000))

# —— 合成的长话：每一行都不一样，少一行、接错一处都对不上 ——
def table(name, rows): return f'| 序号 | 位置 | 读数 |\n| --- | --- | --- |\n' + ''.join(f'| {i} | {name}{i}号阀门 | {i * 7919 % 9973} |\n' for i in range(1, rows + 1))
def code(name, lines): return '```python\n' + ''.join(f'check("{name}", {i}, {i * 6007 % 9967})\n' for i in range(1, lines + 1)) + '```\n'
def items(name, n): return ''.join(f'- {name}第{i}条：核对铭牌、润滑和紧固，编号{i * 5003 % 9949}。\n' for i in range(1, n + 1))
FIVE = '## 甲泵的读数\n\n' + table('甲泵', 220) + '\n**结论**：都在限内，下一步换乙泵。\n'
TWENTY = '## 乙泵的读数\n\n' + table('乙泵', 390) + '\n核的脚本：\n\n' + code('乙泵', 200) + '\n还要办的：\n\n' + items('乙泵', 210) + '\n**结论**：第七号要换，其余照旧。\n'
HIS = '照这一份核：\n' + ''.join(f'第{i}处，位置{i * 4993 % 9941}，要求{i * 3001 % 9931}。\n' for i in range(1, 470)) + '有拿不准的先问我。'
# 对字不对记号：表格的竖线、井号、星号这些画出来就没有了
bare = lambda text: re.sub(r'[\s|#`*\-]+', '', re.sub(r'```\w*', '', text))

# 一条回话画出来的字：代码块上的语言和按钮不算
WORDS = """(e) => { const box = e.querySelector('[class*=markdown]')?.cloneNode(true); if (!box) return ''; for (const x of box.querySelectorAll('button, [class*=toolbar], [class*=Toolbar], [class*=banner], [class*=header]')) x.remove(); return box.textContent }"""

def walk(p):
    b = p.chromium.launch(); outside = []; every = []
    def page(w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': cfg['owner'], 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.errors = []; pg.pieces = []; pg.flying = set(); pg.most = [0]; every.append(pg); pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        def asked(r):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(r.url).query)
            if '/api/node-sessions/messages' not in r.url or 'skip' not in q: return
            pg.pieces.append((int(q['before'][0]) - 1, int(q['skip'][0]), q['limit'][0])); pg.flying.add(r); pg.most[0] = max(pg.most[0], len(pg.flying))
        pg.on('request', asked)
        for over in ('requestfinished', 'requestfailed'): pg.on(over, lambda r: pg.flying.discard(r))
        return pg
    T = lambda pg, name: pg.get_by_test_id(name)
    rests = lambda pg: [' '.join(t.split()) for t in T(pg, 'seat-conversation-rest').all_inner_texts()]
    answer = lambda pg, has: pg.locator('[data-chat-flow-kind=assistant-step]').filter(has_text=has).last
    drawn = lambda pg, has: answer(pg, has).evaluate(WORDS)
    his = lambda pg, has: pg.locator('[data-chat-flow-kind=user]').filter(has_text=has).last
    bubble = lambda pg, has: his(pg, has).locator('[data-message-bubble] span').first.evaluate("(e) => { const text = e.cloneNode(true); for (const x of text.querySelectorAll('button')) x.remove(); return text.textContent }")
    at_end = lambda pg: pg.evaluate("() => { const s = document.querySelector('[data-conversation-scroll]'); return s.scrollHeight - s.clientHeight - s.scrollTop < 3 }")
    def shot(pg, name):
        if SHOTS: os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=os.path.join(SHOTS, name + '.png'))
    def opened(pg, id): pg.goto(M + '/sessions?s=' + urllib.parse.quote(id)); pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]').first.wait_for()
    def told(id, *lines):
        for who, text, *more in lines: ctl(say=[id, who, text, *more])
    # 一条回话里有几张表、几个代码块，各几行
    def shape(pg, has): return answer(pg, has).evaluate("(e) => [[...e.querySelectorAll('table')].map((t) => t.querySelectorAll('tbody tr').length), [...e.querySelectorAll('pre')].map((x) => x.textContent.trim().split('\\n').length), e.querySelectorAll('li').length]")

    # —— 一、自己节点上的会话 ——
    told(42, ('they', HIS, 'user'), ('it', FIVE), ('they', '乙泵呢？', 'user'), ('it', TWENTY)); ctl(rest=1500)
    pg = page(); opened(pg, NEAR); until(pg, lambda: len(rests(pg)) == 2)
    first = rests(pg), len(bare(drawn(pg, '甲泵的读数'))), '…' in drawn(pg, '甲泵的读数')[-3:]
    check('先看得到开头，底下写着后面还有多少字、正在读，不用等读完；末尾不写「…」', first[0] == [f'后面还有约 {len(FIVE) - 4000:,} 字，正在读', f'后面还有约 {len(TWENTY) - 4000:,} 字，正在读'] and first[1] > 2000 and not first[2], [first, len(FIVE), len(TWENTY)])
    shot(pg, 'reading'); full = until(pg, lambda: rests(pg) == [] and len(bare(drawn(pg, '乙泵的读数'))) > 10_000, 20_000)
    check('五千字带表格的：读齐了，和原文一字不差，是一张整的表', full and bare(drawn(pg, '甲泵的读数')) == bare(FIVE) and shape(pg, '甲泵的读数') == [[220], [], 0], [rests(pg), len(bare(drawn(pg, '甲泵的读数'))), len(bare(FIVE)), shape(pg, '甲泵的读数')])
    check('两万字的：表格、代码、清单都是整的，和原文一字不差', len(TWENTY) > 19_000 and bare(drawn(pg, '乙泵的读数')) == bare(TWENTY) and shape(pg, '乙泵的读数') == [[390], [200], 210], [len(TWENTY), len(bare(drawn(pg, '乙泵的读数'))), len(bare(TWENTY)), shape(pg, '乙泵的读数')])
    fold = his(pg, '照这一份核'); fold.get_by_test_id('seat-conversation-more').click()
    check('他自己贴的九千字：照旧收成几行，点「展开」是全文，一字不差', bubble(pg, '照这一份核') == HIS and len(HIS) > 9_000, [len(HIS), len(bubble(pg, '照这一份核'))])
    need = lambda *texts: sum(-(-(len(t) - 4000) // 4000) for t in texts)
    check('只读缺着的那几段，每段读一次，同时不超过三段', len(pg.pieces) == len(set(pg.pieces)) == need(HIS, FIVE, TWENTY) and {x[2] for x in pg.pieces} == {'1'} and pg.most[0] <= 3, [pg.pieces, pg.most, need(HIS, FIVE, TWENTY)])

    # —— 二、换上来的时候画面不跳 ——
    more = '## 丙泵的读数\n\n' + table('丙泵', 330) + '\n**结论**：丙泵照旧。\n'
    ctl(rest=0); pg.locator('[data-conversation-scroll]').hover(); pg.mouse.wheel(0, 200_000); bottom = until(pg, lambda: at_end(pg)); told(42, ('it', more)); until(pg, lambda: pg.locator('[data-chat-flow-kind=assistant-step]').filter(has_text='丙泵的读数').count() == 1 and rests(pg) == [], 20_000)
    check('开着的时候新说的长话，也自己读全；他停在最新一句上的，还在最底下', bottom and bare(drawn(pg, '丙泵的读数')) == bare(more) and until(pg, lambda: at_end(pg)), [bottom, len(bare(drawn(pg, '丙泵的读数'))), len(bare(more)), at_end(pg)])
    # 他正看着的那一行（has）放到离顶上 high 高的地方；滚一下滚轮，算他自己在翻
    TOP = "([on, has]) => [...document.querySelectorAll(on)].find((x) => x.innerText.includes(has)).getBoundingClientRect().top - document.querySelector('[data-conversation-scroll]').getBoundingClientRect().top"
    def looking(on, has, high):
        ctl(rest=2000); see = page(); opened(see, NEAR); until(see, lambda: len(rests(see)) >= 3); see.locator('[data-conversation-scroll]').hover()
        see.evaluate("(by) => { document.querySelector('[data-conversation-scroll]').scrollTop += by }", see.evaluate(TOP, [on, has]) - high + 30); see.mouse.wheel(0, -30); see.wait_for_timeout(700)
        was, cut = see.evaluate(TOP, [on, has]), rests(see); done = until(see, lambda: rests(see) == [] and bare(drawn(see, '甲泵的读数')) == bare(FIVE), 30_000); see.wait_for_timeout(600)
        return see, [done, len(cut), was, see.evaluate(TOP, [on, has])]
    for high, where in ((6, '在上面、看不见'), (30, '只剩个尾巴露在顶上')):
        above, moved = looking('[data-chat-flow-kind=user]', '乙泵呢', high); above.close()
        check(f'正往上看的：断掉的那条{where}，补长了好几屏，眼前那一句还在原来的高度', moved[0] and moved[1] >= 2 and abs(moved[2] - high) < 3 and abs(moved[3] - moved[2]) < 3, moved)
    right, moved = looking('tr', '甲泵120号阀门', 100)
    check('正看着断掉的那一条：眼前那一行不动，后面的从断的地方往下长', moved[0] and moved[1] >= 2 and abs(moved[2] - 100) < 3 and abs(moved[3] - moved[2]) < 3, moved); right.close()

    # —— 三、别的电脑上的窗口：头一页每段只要两千字；往前翻出来的也补 ——
    LINES = [f'## 第{n}批\n\n' + table(f'{n}批', 120 + n * 20) + f'\n第{n}批到此为止。\n' for n in range(1, 6)]
    ctl(rest=0, away={'state': 'idle', 'can': ['read', 'files', 'say', 'steer', 'queue', 'stop', 'recall'], 'mtimeMs': now()}, native=True, allow=True, heard=True, live=[FAR, {'state': 'idle'}])
    for n, text in enumerate(LINES, 1): told(FAR, ('they', f'第{n}批核完了吗？', 'user'), ('it', text))
    far = page(); heads = []; far.on('request', lambda r: heads.append(r.url) if '/messages' in r.url and 'skip=' not in r.url and 'chars=2000' in r.url else None)
    opened(far, FAR); whole = until(far, lambda: rests(far) == [] and all(bare(drawn(far, f'第{n}批到此为止')) == bare(text) for n, text in enumerate(LINES, 1) if far.locator('[data-chat-flow-kind=assistant-step]').filter(has_text=f'第{n}批到此为止').count()), 20_000)
    seen = [n for n in range(1, 6) if far.locator('[data-chat-flow-kind=assistant-step]').filter(has_text=f'第{n}批到此为止').count()]
    check('线路慢的那台：头一页每段只要两千字，随后画着的每一条都补全，不止最后三条', whole and len(heads) >= 1 and len(seen) >= 4 and all(bare(drawn(far, f'第{n}批到此为止')) == bare(LINES[n - 1]) for n in seen), [whole, seen, rests(far), far.pieces])
    ctl(work=[42, 60]); told(42, ('it', '这一批核完了。')); back = page(); opened(back, NEAR); older = back.locator('[data-chat-history] button'); until(back, lambda: older.count() == 1)
    for _ in range(4):
        if back.locator('[data-chat-flow-kind=assistant-step]').filter(has_text='乙泵的读数').count(): break
        older.first.click(); back.wait_for_timeout(700)
    back.locator('[data-chat-flow-kind=assistant-step]').filter(has_text='乙泵的读数').wait_for(state='attached')
    check('往前翻出来的长话也是全文', until(back, lambda: rests(back) == [] and bare(drawn(back, '乙泵的读数')) == bare(TWENTY), 20_000), [rests(back), len(bare(drawn(back, '乙泵的读数')))])

    # —— 四、真读不到的 ——
    ctl(rest='down'); last = '## 丁泵的读数\n\n' + table('丁泵', 260) + '\n**结论**：丁泵也照旧。\n'; told(42, ('they', '丁泵呢？', 'user'), ('it', last))
    for w, h in ((1366, 768), (1093, 614)):
        lost = page(w, h); opened(lost, NEAR); again = T(lost, 'seat-conversation-rest').get_by_role('button', name='再试一次')
        quietly = until(lost, lambda: rests(lost)[-1:] == [f'后面还有约 {len(last) - 4000:,} 字，正在读'], 3000); told_him = until(lost, lambda: again.count() > 0, 15_000)
        check(f'{w}×{h}：读不成的先自己再试两回，还不成就写明还有多少字没读到，给「再试一次」；别的话照看，输入框照用', quietly and told_him and rests(lost)[-1] == f'还有约 {len(last) - 4000:,} 字没读到 再试一次' and '丁泵的读数' in drawn(lost, '丁泵的读数') and lost.locator('[data-composer-input]:visible').count() == 1 and lost.locator('[role=alert]:visible').count() == 0, [quietly, told_him, rests(lost), lost.locator('[role=alert]:visible').all_inner_texts()])
        lost.locator('[data-conversation-scroll]').hover(); again.last.scroll_into_view_if_needed(); lost.wait_for_timeout(300); shot(lost, f'missed-{w}')
        small, pale = lost.evaluate(SMALL, '[data-testid=seat-conversation-rest]'), pale_in_both(lost, '[data-testid=seat-conversation-rest]')
        wide = lost.evaluate("() => { const s = document.querySelector('[data-conversation-scroll]'); return s.scrollWidth <= s.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth }")
        check(f'{w}×{h}：按钮不小于 32×32、点得中，浅色深色都看得清，不横着滚', small == [] and pale == [] and wide, [small, pale, wide])
        if w == 1366: lost.close()
    ctl(rest=0); again.last.click()
    check('线路好了，点「再试一次」：马上读齐，那一行收掉，和原文一字不差', until(lost, lambda: bare(drawn(lost, '丁泵的读数')) == bare(last) and not any('没读到' in t for t in rests(lost)[-1:]), 6000), [rests(lost), len(bare(drawn(lost, '丁泵的读数')))])
    check('页面没有报错，没有向站外要东西', not outside and not any(pg.errors for pg in every), [outside, [pg.errors for pg in every]])
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    fail += 1; traceback.print_exc()
print(f'\n{ok} 过，{fail} 败')
sys.exit(1 if fail else 0)
