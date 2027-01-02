# -*- coding: utf-8 -*-
"""网页上点开一处，知识树的流水里有一行，浏览器回归（只用鼠标和搜索框，词条全是编的）；合成实例由 scripts/knowledge-tree-front-browser.mjs 起：
     node scripts/knowledge-tree-front-browser.mjs scripts/knowledge-tree-trail-browser.py
  · 点开一根枝、一片叶子各一行，写他的名字；顺着「另见」到别的枝上那一片，只多那一片；
  · 搜：停下来才算一次，只报命中了哪几根枝，打的字一个也不送；没搜到也有一行；结果来得慢，等它来了才报；打了又清掉的不算；
  · 记不上的时候页面照常，不弹提示。"""
import json, os, re, sys, time, traceback, urllib.request
from playwright.sync_api import sync_playwright

cfg = json.load(open(sys.argv[1], encoding='utf-8'))
M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])
def api(path, body=None, method=None):
    req = urllib.request.Request(M + '/api/knowledge-tree' + path, data=None if body is None else json.dumps(body).encode('utf-8'),
                                 headers={'content-type': 'application/json', 'x-admin-token': cfg['adminToken']}, method=method or ('GET' if body is None else 'POST'))
    with urllib.request.urlopen(req, timeout=15) as r: return json.load(r)
def branch(name, items):
    r = api('/branches', {'parent_id': 0, 'name': name, 'meta_domain_id': 'meta-evidence', 'initial_knowledge': [{'term': t, 'definition': d} for t, d in items]})
    return r['domain']['id'], [k['id'] for k in r['knowledge']]
def until(pg, test, ms=6000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())

def walk(p):
    A, (win, bid) = branch('投放方法', [['归因窗口', '点击之后多少天内的转化算在它头上。'], ['出价上限', '一次点击最多肯付多少。']])
    B, (last,) = branch('归因口径', [['末次点击', '转化全部算给最后一次点击，前面点过的都不算。']])
    api(f'/knowledge/{win}', {'version': 1, 'see_also': [last], 'why': '常一起看'}, 'PATCH')
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1366, 'height': 768}, locale='zh-CN', timezone_id='Asia/Shanghai')
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['sessionCookie'], 'url': M}])
    ctx.add_init_script('window.__WM_KT_FORCE_NO_WEBGL__ = true')
    pg = ctx.new_page(); errors, sent, mark = [], [], [api('/trail?limit=1')['seq']]
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('request', lambda r: sent.append(r.post_data) if r.method == 'POST' and r.url.endswith('/api/knowledge-tree/trail') else None)
    def fresh():
        """上次看过以后流水里新添的"""
        r = api(f'/trail?after={mark[0]}'); mark[0] = r['seq']
        return [(l['name'], l['harness'], l['act'], l['leaves'], l['branches'], l['total']) for l in r['lines']]
    def told(n):
        """等到页面报了 n 次，再等一小会儿看有没有多报"""
        until(pg, lambda: len(sent) >= n); pg.wait_for_timeout(300); return len(sent) == n
    drawer = pg.locator('.ant-drawer-content')
    title = lambda: drawer.locator('.ant-drawer-title').inner_text()
    def close(): drawer.locator('.ant-drawer-close').click(); until(pg, lambda: not drawer.is_visible())

    pg.goto(M + '/knowledge-tree'); pg.locator('.ant-segmented-item').filter(has_text='大纲').first.click()
    lines = pg.locator('.wm-kt-outline-wrap'); lines.wait_for(); pg.wait_for_timeout(300)
    check('只是打开这一页、换成大纲看，不算读了哪一处', sent == [] and fresh() == [], sent)
    lines.get_by_text('投放方法', exact=True).click(); drawer.wait_for()
    me = fresh() if told(1) else []
    check('点开一根枝：一行，写着他的名字、是人、看到哪几片', len(me) == 1 and me[0][0] and me[0][1:] == ('person', 'branch', [win, bid], [A], 3), [me, sent])
    close()

    pg.goto(f'{M}/knowledge-tree?entry={win}'); drawer.locator('.wm-kt-linked').wait_for(); two = fresh() if told(2) else []
    check('顺着地址到一片叶子：一行', two == [(me[0][0], 'person', 'look', [win], [A], 1)], [two, sent])
    pg.get_by_test_id(f'kt-see-also-{win}').get_by_role('link').click(); until(pg, lambda: title().startswith('归因口径')); three = fresh() if told(3) else []
    check('从「另见」到别的枝上那一片：只多那一片，不多记原来那根枝', three == [(me[0][0], 'person', 'look', [last], [B], 1)], [three, sent])
    close(); pg.wait_for_timeout(300); check('关上抽屉不算', len(sent) == 3, sent)

    box = pg.get_by_placeholder('搜领域、名词解释、元知识、贡献人'); box.click()
    box.press_sequentially('归因', delay=250); four = fresh() if told(4) else []
    check('搜：停下来才报一次，命中的两根枝都在', four == [(me[0][0], 'person', 'search', [], [A, B], 2)], [four, sent])
    trees = re.compile(r'/api/knowledge-tree/tree\b'); pg.route(trees, lambda r: (time.sleep(1.8), r.continue_()))
    box.fill('没有这样的词'); five = fresh() if told(5) else []; pg.unroute(trees)
    check('没搜到也有一行；结果来得慢，等它来了才报，不拿上一次的顶', five == [(me[0][0], 'person', 'search', [], [], 0)], [five, sent])
    box.fill('没有这样的词 '); pg.wait_for_timeout(1700)
    check('多打一个空格，不算又搜一次', len(sent) == 5, sent)
    box.fill('出价'); pg.wait_for_timeout(500); box.fill(''); pg.wait_for_timeout(1800)
    check('打了又清掉的不算', len(sent) == 5 and fresh() == [], sent)
    box.fill('没有这样的词'); six = fresh() if told(6) else []
    check('清掉以后再搜同一个词，又算一次', six == five, [six, sent])
    box.fill(''); pg.wait_for_timeout(300)
    check('送出去的只有编号，打的字一个也没有', all(re.fullmatch(r'\{"(domain_id|knowledge_id|found)":[\d,\[\]]+\}', s) for s in sent), sent)

    pg.route('**/api/knowledge-tree/trail', lambda r: r.fulfill(status=503, json={'error': 'fixture_down', 'message': '合成故障'}))
    pg.locator('.ant-segmented-item').filter(has_text='大纲').first.click(); lines.get_by_text('归因口径', exact=True).click(); until(pg, lambda: title().startswith('归因口径'))
    pg.wait_for_timeout(500)
    check('记不上的时候照常打开，不弹提示，没有脚本错误', len(sent) == 7 and title().startswith('归因口径') and pg.locator('.ant-message-notice').count() == 0 and errors == [], [sent, errors])
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nknowledge-tree-trail-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
