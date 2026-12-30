"""经验库（照原型 3fbfd0b 的 #/knowledge）浏览器回归；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
读接口（#717：GET /api/knowledge、/api/knowledge/:key）在页面里用 page.route 截下、换成合成的应答：
  一、有内容：四类筛（地址带 ?k=）、条数、一条一行（类别、标题、状态、谁能看）、点进详情；条目编号只在地址里，不在页面的字上；
  二、来源：还没同步成过——整页说还在准备；最近一轮没同步上——列表照常、轻提示；一条都没有——说四类；某一类空——说这一类还没有；
  三、读不到：403 管理口令说「经验库是业务内容」；503 暂时读不到、带再试一次；
  四、详情：markdown 正文、依据的原文（出处只认 http/https 链接）；404 一律「没有这一条」；503 不当成空；
  七、我的经验（只给市场属主）：在用的、不在用的分两组；每一次出处点得到原来那次选择，那边回得来；删掉以后还停在这一条，能撤回、过后也能放回来。"""
import json, os, re, sys, time
from contextlib import contextmanager
from urllib.parse import parse_qs, urlparse, unquote
from playwright.sync_api import sync_playwright, Error as PWError, TimeoutError as PWTimeout
from theme_look import pale
cfg = json.load(open(sys.argv[1]))
M = cfg['base']
SHOT = os.environ.get('WM_SHOT_KNOWLEDGE')
ok = fail = 0
def soft(fn):
    """等条件成立；等不到不在这里抛错，照常往下，由后面原来的断言报（带着当时的值）"""
    try: fn()
    except PWTimeout: pass
def painted(pg):
    """等页面再画两帧（应答到了以后 React 把它画出来）"""
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
# 只有一个下拉开着、动画走完了（上一个收起来的动画也结束了）
ONE_OPEN = """() => { const open = [...document.querySelectorAll('.ant-select-dropdown')].filter(e => !e.classList.contains('ant-select-dropdown-hidden') && e.getBoundingClientRect().height > 0);
  return open.length === 1 && ![...open[0].classList].some(c => /-(appear|enter|leave)(-|$)/.test(c)); }"""
CALM = "() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity)"
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

KEYS = {'claim': 'k0000000000000000claim1', 'kb': 'k000000000000000000kb01', 'kb2': 'k000000000000000000kb02', 'verify': 'k00000000000000verify01'}
def it(key, kind, title, **more):
    return {'key': key, 'kind': kind, 'title': title, 'summary': more.pop('summary', ''), 'status': more.pop('status', None), 'tags': more.pop('tags', []),
            'created': '2026-11-12 08:00:00', 'updated': '2026-11-13 02:00:00', 'scope_label': more.pop('scope', '全公司'), **more}
# 夹具按身份给（和 #717 的判法一致）：员工只拿得到全公司的和他有部门授予的（采购部）；管理层另外拿得到「只给管理层」的。页面只照应答画，不自己补
MGMT_ONLY = it('k000000000000000000kb02', 'kb', '合成：月底对账只看已到货的', scope='只给管理层')
ITEMS = [
    it(KEYS['claim'], 'claim', '合成：三家报价里最低的一家交期最稳', status='supported', summary='对比了近三个月的到货记录，最低价那家准时率最高。', tags=['采购', '报价'], scope='采购部'),
    it(KEYS['kb'], 'kb', '合成：样品检验不过时先退回供应商，不直接换供应商', summary='第一次不过先退回整改，不直接换供应商。', tags=['检验'], decided_by_name='合成管理层'),
    it(KEYS['verify'], 'verify', '合成：到货数量和订单对得上', status='FAIL', summary='有 2 张单子少了。'),
]
DETAIL = {'item': ITEMS[0], 'body': '## 结论\n\n最低价那家 **准时率最高**。\n\n<script>window.__xss=1</script>\n\n- 近三个月 12 批\n- 11 批准时',
          'evidence': [{'quote': '第三季度到货记录：12 批中 11 批准时。', 'note': '看的是到货单', 'stance': 'supports', 'created': '2026-11-12 08:00:00', 'source': {'title': '合成到货台账', 'url': 'https://records.example/q3'}},
                       {'quote': '有一批晚了两天。', 'note': '', 'stance': 'refutes', 'created': '2026-11-12 08:00:00', 'source': {'title': '合成异常记录', 'url': 'javascript:alert(1)'}}]}
PAGE50 = [it(KEYS['claim'] if n == 0 else 'row%02d' % n, 'kb', '合成：第 %d 条经验，标题写得长一些看看换不换行' % (n + 1), summary='合成摘要：' + '很长的一段说明，' * 12) for n in range(50)]
mode = {'list': 'ok', 'detail': 'ok'}
who = {'role': 'member'}
ME = {'member': {'authenticated': True, 'via': 'cookie', 'login': 'synthetic-alpha', 'display_name': '合成员工甲', 'principal': 'user:synthetic-alpha', 'roles': [{'id': 'member', 'name': '普通员工', 'scope': '*', 'preset': True}]},
      'management': {'authenticated': True, 'via': 'cookie', 'login': 'synthetic-boss', 'display_name': '合成管理层', 'principal': 'user:synthetic-boss', 'roles': [{'id': 'management', 'name': '管理层', 'scope': '*', 'preset': True}]}}
ME['owner'] = {**ME['management'], 'roles': [{'id': 'owner', 'name': '市场属主', 'scope': '*', 'preset': True}]}
asked = []
list_queries = []
def fake(route, body, status=200): route.fulfill(status=status, content_type='application/json', body=json.dumps(body))
# 「项目 → 领域」对照（#729；原来对部门，属主 2026-12-21 清退部门后改选领域）：只给管理层看得到、改得了；员工 403。合成的项目和领域，标识只在下拉的值和请求里
NOW_MS = int(time.time() * 1000)
DEPTS = [{'id': 'dept-syn-buy', 'name': '采购部'}, {'id': 'dept-syn-qc', 'name': '品控部'}]
PD = {'projects': [{'project': 'proj-syn-sample', 'department': {'id': 'dept-syn-buy', 'name': '采购部'}, 'department_missing': False, 'items': 3, 'updated_at': NOW_MS - 3 * 3600_000},
                   {'project': 'proj-syn-gone', 'department': None, 'department_missing': True, 'items': 1, 'updated_at': NOW_MS - 50 * 3600_000},
                   {'project': 'proj-syn-new', 'department': None, 'department_missing': False, 'items': 2, 'updated_at': None}],
      'log': [{'project': 'proj-syn-sample', 'old_department': None, 'old_department_name': None, 'new_department': 'dept-syn-buy', 'new_department_name': '采购部', 'by_name': '合成管理层', 'at': NOW_MS - 3 * 3600_000},
              {'project': 'proj-syn-gone', 'old_department': 'dept-syn-old', 'old_department_name': None, 'new_department': None, 'new_department_name': None, 'by_name': None, 'at': NOW_MS - 50 * 3600_000}],
      'departments': DEPTS}
puts = []
def on_pd(route):
    if who['role'] != 'management': return fake(route, {'error': 'knowledge_project_depts_denied', 'message': 'x'}, 403)
    if route.request.method == 'PUT':
        b = json.loads(route.request.post_data or '{}'); puts.append(b)
        if b.get('department') == 'dept-syn-qc' and mode.get('pd') == '404': return fake(route, {'error': 'department_missing'}, 404)
        for p_ in PD['projects']:
            if p_['project'] == b['project']:
                d = next((x for x in DEPTS if x['id'] == b['department']), None)
                p_['department'] = d; p_['department_missing'] = False; p_['updated_at'] = NOW_MS
        return fake(route, {'changed': True, **PD})
    return fake(route, PD)
# 「我的选择」「我的经验」：只有属主读得到。十二次选择，一页十条；写成经验的头两次在第二页
def picked(n, question, label, **more):
    return {'id': 'ch_%024x' % n, 'source': 'session-question', 'category': 'session-question', 'category_label': '会话选择题', 'asker': '', 'session': 'session-%d' % n, 'session_name': '合成：备件盘点', 'harness': 'dsh', 'harness_label': 'DSH',
            'question': question, 'detail': '', 'options': [{'label': label}, {'label': '先停下，等我看过'}], 'recommended': None, 'advice': '', 'selected': [label], 'custom': '', 'action': 'pick', 'action_label': '选了一项',
            'followed_recommended': None, 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(NOW_MS / 1000 - (13 - n) * 7200)), 'created_at_ms': NOW_MS - (13 - n) * 7200_000, **more}
CHOICES = [picked(12, '样品又没过，这回怎么办？', '直接换一家'), picked(11, '巡检记录又核完一组，往下吗？', '接着核'), picked(10, '台账补完了，后面还有两组，做吗？', '一起做完再说'), picked(9, '点检表理好了，停在这里吗？', '不停，接着理'),
           *[picked(n, '合成的第 %d 道题' % n, '甲') for n in range(8, 2, -1)], picked(2, '润滑表排完一组，先停下还是往下排？', '往下排，做完一起说'), picked(1, '点检做完一轮，没有新发现，接着做下一组吗？', '接着做，不用等我')]
def lesson(n, stage, applies, advice, touches, tradeoff, links, **more):
    how = {'formal': '照做，写系统、外发、花钱、删除、授权除外。', 'trial': '当参考。', 'away': '当参考。', 'stopped': ''}[stage]
    return {'id': 'ls_%024x' % n, 'stage': stage, 'applies': applies, 'advice': advice, 'action': '推进', 'touches': touches, 'tradeoff': tradeoff, 'use': 'do', 'how': how and how + '他当下说的话优先于这条。', 'author': '合成助理', 'agreed': 0, 'needed': 2,
            'created_at': CHOICES[2]['created_at'], 'formal_at': None, 'stopped_at': None, 'removed_at': None, 'narrower_of': None, **more,
            'links': [{'choice': 'ch_%024x' % c, 'role': r, 'matter': m, 'quote': next(x for x in CHOICES if x['id'].endswith('%024x' % c))['selected'][0], 'at': CHOICES[0]['created_at'], **({'counted': cnt} if r == 'same' else {}),
                       'question': next(x for x in CHOICES if x['id'].endswith('%024x' % c))['question'], 'picked': [], 'wrote': '', 'session_name': '合成：备件盘点', 'chosen_at': next(x for x in CHOICES if x['id'].endswith('%024x' % c))['created_at']} for c, r, m, cnt in links]}
TWO = [(1, 'source', '车间点检', None), (2, 'source', '润滑周期表', None)]
LESSONS = [
    lesson(1, 'stopped', '样品检验没过一次', '先退回去整改，不换', '同事之间的配合', '退回去改还是换一家', [(3, 'source', '合成件甲', None), (4, 'source', '合成件乙', None), (5, 'same', '合成件丙', True), (12, 'different', '合成件丁', None)], stopped_at=CHOICES[0]['created_at'], agreed=1),
    lesson(2, 'trial', '样品检验没过一次，而且手上没有别家能供', '先退回去整改', '同事之间的配合', '退回去改还是换一家', [(3, 'source', '合成件甲', None), (4, 'source', '合成件乙', None)], narrower_of='ls_%024x' % 1),
    lesson(3, 'trial', '两种做法结果一样、只差快慢', '用先能用上的那一种', '自己的系统', '先能用还是做得全', [(5, 'source', '看板取数', None), (6, 'source', '清单导出', None), (7, 'same', '页面缓存', True)], agreed=1),
    lesson(4, 'away', '同一张表有两个来源', '照最近更新的那一份', '只看不改', '照新的还是照全的', [(6, 'source', '备件目录', None), (8, 'source', '轴承清单', None)]),
    lesson(5, 'formal', '备件单子核对完了，要往业务系统里写', '先把核对结果摆出来，写不写等他点', '写业务系统', '先写再说还是先给他看', [(7, 'source', '备件入库', None), (8, 'source', '备件调拨', None), (9, 'same', '备件报废', True), (10, 'same', '备件盘点', True)],
           use='rank', how='只把推荐排到前面，仍由他本人点。他当下说的话优先于这条。', formal_at=CHOICES[0]['created_at'], agreed=2),
    lesson(6, 'formal', '定时的活做完一轮，没有新发现', '接着做下一组，全做完一起说', '内部草稿和表', '停下来等他还是接着做', [*TWO, (9, 'same', '点检表整理', True), (10, 'same', '台账补录', True), (11, 'same', '台账补录', False)], formal_at=CHOICES[0]['created_at'], agreed=2),
]
taken = []
def on_own(route, path):
    q = parse_qs(urlparse(route.request.url).query)
    if path == '/api/knowledge/choices':
        at, n = int(q.get('cursor', ['0'])[0]), int(q['limit'][0])
        return fake(route, {'items': CHOICES[at:at + n], 'total': 141, 'all_count': 141, 'sessions': [], 'next_cursor': str(at + n) if at + n < len(CHOICES) else None})
    if path.startswith('/api/knowledge/choices/'):
        one = next((c for c in CHOICES if c['id'] == path.split('/')[-1]), None)
        return fake(route, {'choice': one}) if one else fake(route, {'error': 'owner_choice_not_found'}, 404)
    if mode.get('lessons') == '500': return fake(route, {'error': 'x'}, 500)
    if route.request.method == 'POST':
        body = json.loads(route.request.post_data or '{}'); one = next(x for x in LESSONS if x['id'] == path.split('/')[-1])
        taken.append((one['id'], body)); one['removed_at'] = CHOICES[0]['created_at'] if body['removed'] else None
        return fake(route, {'removed': body['removed'], 'lesson': one})
    many = [{**LESSONS[2], 'id': 'ls_%024x' % (100 + n), 'applies': '合成的第 %d 种情况' % n} for n in range(10)]
    return fake(route, {'lessons': {'none': [], 'many': many}.get(mode.get('lessons'), LESSONS)})
def on_kn(route):
    u = urlparse(route.request.url); asked.append(u.path)
    if who['role'] == 'owner' and u.path.startswith(('/api/knowledge/choices', '/api/knowledge/lessons')): return on_own(route, u.path)
    if u.path == '/api/knowledge': list_queries.append(parse_qs(u.query))
    if u.path == '/api/knowledge/project-depts': return on_pd(route)
    if u.path == '/api/knowledge':
        m = mode['list']
        if m == 'ok': return fake(route, {'items': ITEMS + ([MGMT_ONLY] if who['role'] == 'management' else []), 'source': 'ok'})
        if m == 'large':
            q = parse_qs(u.query)
            counts = {'all': 665, 'claim': 396, 'kb': 206, 'skill': 0, 'verify': 63}
            if q.get('cursor') == ['vanished']:
                return fake(route, {'error': 'cursor_expired'}, 409)
            if q.get('kind') == ['claim']:
                return fake(route, {'items': [ITEMS[0]], 'source': 'ok', 'counts': counts, 'offset': 0})
            end = q.get('cursor') == ['public-page-anchor']
            return fake(route, {'items': [it('page2' if end else 'page1', 'kb', '后一页的记录' if end else '首页的记录')],
                                'source': 'ok', 'counts': counts, 'offset': 500 if end else 0,
                                'next_cursor': None if end else 'public-page-anchor', 'previous_cursor': None})
        if m == 'page50':
            return fake(route, {'items': PAGE50, 'source': 'ok', 'counts': {'all': 665, 'claim': 396, 'kb': 206, 'skill': 0, 'verify': 63},
                                'offset': 0, 'next_cursor': 'public-page-anchor', 'previous_cursor': None})
        if m == 'degraded': return fake(route, {'items': ITEMS[:2], 'source': 'degraded'})
        if m == 'not_ready': return fake(route, {'items': [], 'source': 'not_ready'})
        if m == 'not_connected': return fake(route, {'items': [], 'source': 'not_connected'})
        if m == 'empty': return fake(route, {'items': [], 'source': 'ok'})
        if m == '403': return fake(route, {'error': 'admin_token_not_business'}, 403)
        if m == '503': return fake(route, {'error': 'knowledge_unavailable'}, 503)
    key = unquote(u.path.split('/api/knowledge/')[-1])
    m = mode['detail']
    if m == '503': return fake(route, {'error': 'knowledge_unavailable'}, 503)
    if key == KEYS['claim'] and m == 'ok': return fake(route, DETAIL)
    return fake(route, {'error': 'not_found'}, 404)

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
    pg.route(re.compile(r'/api/knowledge(/[^?]*)?(\?.*)?$'), on_kn)
    # 登录着的合成员工（左下角写名字；经验库是业务内容，真实环境里要登录）
    pg.route(re.compile(r'/api/auth/me$'), lambda r: fake(r, ME[who['role']]))

    MOUSE = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()  # 量鼠标真点得中的范围，返回小于 32 见方的
    print('一、有内容')
    pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-list]')
    check('顶栏标题是导航名「经验库」；顶上那一句照原型', pg.locator('.wm-top-title').inner_text().strip() == '经验库' and pg.locator('[data-testid=kn-intro]').inner_text().startswith('公司越用越聪明'))
    tabs = pg.locator('[data-testid=kn-tabs] .wm-tile').evaluate_all('els => els.map((e) => e.dataset.tile)')
    check('普通员工：筛的一排照应答数——全部 3、依据 1、经验 1、方法 0、检查 1，先后照原型', tabs == ['全部 3', '依据 1', '经验 1', '方法 0', '检查 1'], tabs)
    check('普通员工：页面只照应答画，没有「只给管理层」的条目，也不自己补', '只给管理层' not in pg.locator('main').inner_text() and '月底对账' not in pg.locator('main').inner_text())
    rows = pg.locator('[data-testid=kn-item]')
    first = rows.nth(0).inner_text()
    check('一条一行：类别、标题、状态、谁能看（原样）', rows.count() == 3 and '依据' in first and '三家报价' in first and '有依据支持' in first and '采购部' in first, first)
    check('检查的结论「没通过」；经验没有状态就不写', '没通过' in rows.nth(2).inner_text() and rows.nth(1).locator('[data-testid=kn-item-status]').count() == 0)
    check('经验条目有拍板人时写「拍板：名字」；没有的（依据、检查）不写', '拍板：合成管理层' in rows.nth(1).inner_text() and rows.nth(1).locator('[data-testid=kn-item-decider]').count() == 1 and rows.nth(0).locator('[data-testid=kn-item-decider]').count() == 0 and rows.nth(2).locator('[data-testid=kn-item-decider]').count() == 0)
    check('条目的摘要照服务端原样写，不加「你拍过板」这类针对看的人的说法（顶上那一句是原型的介绍，不算）', '你拍过板' not in pg.locator('[data-testid=kn-list]').inner_text())
    text = pg.locator('main').inner_text()
    check('条目编号不写在页面的字上（只在地址里）', not any(k in text for k in KEYS.values()))
    if SHOT: pg.wait_for_timeout(500); pg.screenshot(path=SHOT.replace('.png', '-列表.png'))
    pg.locator('[data-testid=kn-tabs] .wm-tile[data-tile="经验 1"]').click()
    pg.wait_for_function("() => new URLSearchParams(location.search).get('k') === 'kb'")
    pg.wait_for_selector('[data-testid=kn-list]')
    check('点「经验」：地址带 ?k=kb，只剩那一条经验；都是经验了，行里不再标类别', rows.count() == 1 and rows.nth(0).get_attribute('data-key') == KEYS['kb'] and rows.nth(0).locator('[data-testid=kn-item-kind]').count() == 0)
    # 换成管理层：应答里多了「只给管理层」的那条，页面照着多画一条
    who['role'] = 'management'; pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-list]')
    pg.wait_for_function("() => document.querySelector('[data-testid=wm-me-name]')?.textContent.trim() === '合成管理层'")
    tabs = pg.locator('[data-testid=kn-tabs] .wm-tile').evaluate_all('els => els.map((e) => e.dataset.tile)')
    check('管理层：应答里多了「只给管理层」的那条——全部 4、经验 2，谁能看写「只给管理层」', tabs[:3] == ['全部 4', '依据 1', '经验 2'] and '只给管理层' in pg.locator('main').inner_text(), tabs)
    if SHOT: pg.wait_for_timeout(400); pg.screenshot(path=SHOT.replace('.png', '-管理层.png'))
    who['role'] = 'member'
    pg.locator('[data-testid=kn-tabs] .wm-tile[data-tile="方法 0"]').click(); pg.wait_for_selector('[data-testid=kn-kind-empty]')
    check('某一类空着：说「「方法」这一类还没有内容。」', '「方法」这一类还没有内容' in pg.locator('[data-testid=kn-kind-empty]').inner_text())
    pg.goto(M + '/knowledge?k=claim'); pg.wait_for_selector('[data-testid=kn-list]')
    check('拿带 ?k=claim 的地址重开：停在「依据」', rows.count() == 1 and pg.locator('[data-testid=kn-tabs] .wm-tile[aria-pressed=true]').get_attribute('data-tile') == '依据 1')
    # 宽屏两栏（研究 10.2 R4）：没选时右栏默认是第一条；点标题只选中、不跳走，地址带 ?item=<编号>
    pg.wait_for_selector('[data-testid=kn-panel] [data-testid=kn-detail]')
    check('宽屏：左边清单、右边默认是第一条的全文', pg.locator('[data-testid=kn-workspace]').count() == 1
          and pg.locator('[data-testid=kn-item][aria-current=true]').get_attribute('data-key') == KEYS['claim'])
    pg.locator('[data-testid=kn-item-title]').first.click(); pg.wait_for_selector('[data-testid=kn-detail]')
    check('点标题：右栏打开这一条，不跳走，地址带 ?item=<编号>', urlparse(pg.url).path == '/knowledge' and parse_qs(urlparse(pg.url).query).get('item') == [KEYS['claim']], pg.url)
    check('右栏的「打开整页」链到 /knowledge/<编号>；面板里不出「回经验库」', pg.locator('[data-testid=kn-panel-open]').get_attribute('href') == '/knowledge/' + KEYS['claim']
          and pg.locator('[data-testid=kn-panel] [data-testid=kn-back]').count() == 0)
    small = pg.evaluate(MOUSE, 'body'); check('清单和右栏：标题、「打开整页」、出处链接都点得到（不小于 32 见方）', small == [], small)

    print('四、详情')
    d = pg.locator('[data-testid=kn-detail]')
    check('标题、类别、状态、谁能看', pg.locator('[data-testid=kn-detail-title]').inner_text().startswith('合成：三家报价') and '依据' in d.inner_text() and '有依据支持' in d.inner_text() and '谁能看：采购部' in d.inner_text())
    body = pg.locator('[data-testid=kn-detail-body]')
    check('正文按 markdown 画：小标题、加粗、列表', body.locator('h2').inner_text() == '结论' and body.locator('strong').inner_text() == '准时率最高' and body.locator('li').count() == 2)
    check('正文里的原始 HTML 整段丢掉：不执行、不插进页面、也不当成字显示出来', pg.evaluate('window.__xss') is None and body.locator('script').count() == 0 and 'script' not in body.inner_text())
    ev = pg.locator('[data-testid=kn-evidence-row]')
    check('依据的原文两条：支持、反驳各标出来', ev.count() == 2 and '支持' in ev.nth(0).inner_text() and '反驳' in ev.nth(1).inner_text())
    check('出处只认 http/https：第一条是新标签页打开的链接，第二条（javascript:）不是链接', ev.nth(0).locator('a').get_attribute('href') == 'https://records.example/q3' and ev.nth(0).locator('a').get_attribute('target') == '_blank' and 'noopener' in ev.nth(0).locator('a').get_attribute('rel') and ev.nth(1).locator('a').count() == 0)
    check('详情页的字上也不露编号', KEYS['claim'] not in pg.locator('main').inner_text())
    if SHOT: pg.wait_for_timeout(400); pg.screenshot(path=SHOT.replace('.png', '-详情.png'))
    pg.goto(M + '/knowledge/k0000000000000000nope01'); pg.wait_for_selector('[data-testid=kn-detail-problem]')
    check('看不到或不存在（404）：一律写「没有这一条」，给回经验库的按钮', '没有这一条' in pg.locator('[data-testid=kn-detail-problem]').inner_text() and pg.get_by_role('button', name='回经验库').count() == 1)
    mode['detail'] = '503'; pg.goto(M + '/knowledge/' + KEYS['claim']); pg.wait_for_selector('[data-testid=kn-detail-problem]')
    check('详情暂时读不到（503）：说暂时读不到、带再试一次，不当成空', '暂时读不到' in pg.locator('[data-testid=kn-detail-problem]').inner_text() and pg.get_by_role('button', name='再试一次').count() == 1 and '没有这一条' not in pg.locator('main').inner_text())
    mode['detail'] = 'ok'; pg.get_by_role('button', name='再试一次').click(); pg.wait_for_selector('[data-testid=kn-detail]')
    check('「再试一次」之后画出来了', True)

    print('五之二、窄屏')
    pg.set_viewport_size({'width': 900, 'height': 900})
    pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-list]')
    check('窄屏（< 992）：没有右栏，清单照旧在阅读宽度里', pg.locator('[data-testid=kn-workspace]').count() == 0 and pg.locator('[data-testid=kn-panel]').count() == 0)
    pg.locator('[data-testid=kn-item-title]').first.click(); pg.wait_for_selector('[data-testid=kn-detail]')
    small = pg.evaluate(MOUSE, 'body'); check('整页：「回经验库」也点得到', small == [], small)
    check('窄屏点标题：照旧进整页 /knowledge/<编号>，整页底下有「回经验库」', urlparse(pg.url).path == '/knowledge/' + KEYS['claim'] and pg.locator('[data-testid=kn-back]').count() == 1, pg.url)
    pg.set_viewport_size({'width': 1440, 'height': 900})
    print('六、超过一页')
    mode['list'] = 'large'
    pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-pagination]')
    labels = pg.locator('[data-testid=kn-tabs] .wm-tile').evaluate_all('els => els.map((e) => e.dataset.tile)')
    check('页签用服务端全量可见计数，分页提示显示总数', labels == ['全部 665', '依据 396', '经验 206', '方法 0', '检查 63'] and '共 665 条' in pg.locator('[data-testid=kn-pagination]').inner_text(), labels)
    pg.get_by_role('button', name='下一页').click(); pg.locator('[data-testid=kn-list]').get_by_text('后一页的记录').wait_for()
    check('下一页走接口游标，新记录和范围提示正确', parse_qs(urlparse(pg.url).query).get('cursor') == ['public-page-anchor'] and '第 501' in pg.locator('[data-testid=kn-pagination]').inner_text() and pg.get_by_role('button', name='下一页').is_disabled(), pg.url)
    pg.get_by_role('button', name='上一页').click(); pg.locator('[data-testid=kn-list]').get_by_text('首页的记录').wait_for()
    check('上一页返回首页且清掉游标', 'cursor' not in parse_qs(urlparse(pg.url).query))
    pg.get_by_role('button', name='下一页').click(); pg.locator('[data-testid=kn-list]').get_by_text('后一页的记录').wait_for()
    pg.locator('[data-testid=kn-tabs] .wm-tile[data-tile="依据 396"]').click(); pg.locator('[data-testid=kn-list]').get_by_text(ITEMS[0]['title']).wait_for()
    check('换类别重置游标，仍显示所有类别总数', parse_qs(urlparse(pg.url).query) == {'k': ['claim']} and pg.locator('[data-testid=kn-tabs] .wm-tile[data-tile="经验 206"]').count() == 1)
    pg.goto(M + '/knowledge?cursor=vanished'); pg.get_by_role('button', name='回到第一页').click(); pg.locator('[data-testid=kn-list]').get_by_text('首页的记录').wait_for()
    check('失效游标提示能够回到第一页', 'cursor=' not in pg.url)

    check('清单每次都按一页 10 条要（limit=10）', len(list_queries) > 0 and all(q.get('limit') == ['10'] for q in list_queries), list_queries[-3:])

    print('六之二、一次来 50 行也不逐行量')
    mode['list'] = 'page50'
    perf = pg.context.new_cdp_session(pg); perf.send('Performance.enable')
    layouts = lambda: int({m['name']: m['value'] for m in perf.send('Performance.getMetrics')['metrics']}.get('LayoutCount', 0))
    before = layouts()
    pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-panel] [data-testid=kn-detail]'); pg.wait_for_timeout(800)
    after = layouts(); spent = after - before if after >= before else after
    tall = pg.locator('[data-testid=kn-item]').evaluate_all("els => Math.max(...els.map((e) => e.getBoundingClientRect().height))")
    check('宽屏：右边就是全文，左边不再放摘要，一条不过 100 高；清单里没有 antd 的逐行截断', pg.locator('[data-testid=kn-item]').count() == 50 and pg.locator('[data-testid=kn-item-summary]').count() == 0 and tall <= 100 and pg.locator('[data-testid=kn-list] .ant-typography-ellipsis').count() == 0, tall)
    check('画 50 行不逐行重排（整页重排次数 < 40）', spent < 40, spent)
    perf.detach()
    mode['list'] = 'ok'

    print('二、来源')
    mode['list'] = 'degraded'; pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-list]')
    check('最近一轮没同步上：列表照常，上面轻提示可能不是最新的', pg.locator('[data-testid=kn-degraded]').count() == 1 and '可能不是最新的' in pg.locator('[data-testid=kn-degraded]').inner_text() and pg.locator('[data-testid=kn-item]').count() == 2)
    mode['list'] = 'not_ready'; pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-not-ready]')
    check('还没同步成过：整页说「经验库还在准备」，下面说清四类；不是「没有内容」', '还在准备' in pg.locator('[data-testid=kn-not-ready]').inner_text() and pg.locator('[data-testid=kn-kind]').count() == 4 and '还没有内容' not in pg.locator('main').inner_text())
    mode['list'] = 'not_connected'; pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-not-connected]')
    nc = pg.locator('[data-testid=kn-not-connected]').inner_text()
    check('没接上经验库：中性地说「经验库未接入」，下面说清四类；不是出错、不给再试、不说还在准备', '经验库未接入' in nc and pg.locator('[data-testid=kn-kind]').count() == 4 and pg.locator('.ant-alert').count() == 0 and pg.get_by_role('button', name='再试一次').count() == 0 and '还在准备' not in pg.locator('main').inner_text())
    mode['list'] = 'empty'; pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-empty]')
    kinds = [pg.locator('[data-testid=kn-kind]').nth(i).locator('.ant-list-item-meta-title').inner_text().strip() for i in range(pg.locator('[data-testid=kn-kind]').count())]
    check('一条都没有：说还没有内容、以后从事项里来，下面四类照原型：依据、经验、方法、检查', '还没有内容' in pg.locator('[data-testid=kn-empty]').inner_text() and kinds == ['依据', '经验', '方法', '检查'], kinds)

    print('三、读不到')
    mode['list'] = '403'; pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-problem]')
    check('403（管理口令、跨站）：说「经验库是业务内容，请用自己的账号登录」，不给再试', '经验库是业务内容' in pg.locator('[data-testid=kn-problem]').inner_text() and pg.get_by_role('button', name='再试一次').count() == 0)
    mode['list'] = '503'; pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-problem]')
    check('503：说暂时读不到，带再试一次；不当成空', '暂时读不到' in pg.locator('[data-testid=kn-problem]').inner_text() and pg.get_by_role('button', name='再试一次').count() == 1 and pg.locator('[data-testid=kn-empty]').count() == 0)
    mode['list'] = 'ok'; pg.get_by_role('button', name='再试一次').click(); pg.wait_for_selector('[data-testid=kn-list]')
    check('「再试一次」之后列出来了', pg.locator('[data-testid=kn-item]').count() == 3)
    check('页面只问了经验库的接口', all(a == '/api/knowledge' or a.startswith('/api/knowledge/') for a in asked) and '/api/knowledge' in asked, sorted(set(asked))[:5])

    print('五、项目对应的领域（只给管理层、属主；原来对部门，属主 2026-12-21 清退部门后改选领域）')
    who['role'] = 'member'
    # 证明「没有」：入口照项目部门表那次 GET 的结果画（403 就不画）。先等这次应答回来、页面画完，再看入口没有
    def open_kn():
        with pg.expect_response(lambda r: r.request.method == 'GET' and r.url.split('?')[0].endswith('/api/knowledge/project-depts'), timeout=10000): pg.goto(M + '/knowledge')
    soft(open_kn); pg.wait_for_selector('[data-testid=kn-list]'); painted(pg)
    check('普通员工：经验库页上没有「项目对应的领域」的入口（那张表回 403）', pg.locator('[data-testid=kn-projects-link]').count() == 0)
    pg.goto(M + '/knowledge/projects'); pg.wait_for_selector('[data-testid=kp-problem]')
    check('普通员工直接打开 /knowledge/projects：说只有管理层和属主能看，不出表', '只有管理层和属主' in pg.locator('[data-testid=kp-problem]').inner_text() and pg.locator('[data-testid=kp-table]').count() == 0)
    who['role'] = 'management'; pg.goto(M + '/knowledge'); pg.wait_for_selector('[data-testid=kn-projects-link]')
    pg.locator('[data-testid=kn-projects-link]').click(); pg.wait_for_selector('[data-testid=kp-table]')
    check('管理层：经验库页上有入口，点进 /knowledge/projects', urlparse(pg.url).path == '/knowledge/projects')
    rows = pg.locator('[data-testid=kp-table] tbody tr')
    projs = pg.locator('[data-testid=kp-project]').all_inner_texts()
    check('一行一个项目，项目名原样；条目数照应答', projs == ['proj-syn-sample', 'proj-syn-gone', 'proj-syn-new'] and rows.nth(0).inner_text().count('3') >= 1, projs)
    check('对到的领域在下拉里写名字；没对写「不对应领域（只给管理层看）」；领域撤了或不在的那行提示请重设；入口和页头叫「项目对应的领域」',
          '采购部' in rows.nth(0).locator('[data-testid=kp-select]').inner_text() and '不对应领域' in rows.nth(2).locator('[data-testid=kp-select]').inner_text() and '领域已撤或不在，请重设' in rows.nth(1).inner_text()
          and '项目对应的部门' not in pg.locator('body').inner_text())
    full = pg.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), b = r('.wm-page-body'), t = r('[data-testid=kp-table]'); return [Math.round(t.left - b.left), Math.round(b.right - t.right)]; }")
    check('项目表铺满这一页', full == [0, 0], full)
    logs = pg.locator('[data-testid=kp-log-row]').all_inner_texts()
    check('改动记录写名字：「合成管理层把…改成「采购部」」；人查不到写「一位同事」、领域不在了写「一个已不在的领域」', any('合成管理层把「proj-syn-sample」从不对应领域改成「采购部」' in x for x in logs) and any('一位同事把「proj-syn-gone」从一个已不在的领域改成不对应领域' in x for x in logs), logs)
    text = pg.locator('main').inner_text()
    check('页面的字上没有领域标识（dept-…）', 'dept-' not in text)
    if SHOT: pg.wait_for_timeout(400); pg.screenshot(path=SHOT.replace('.png', '-项目部门.png'))
    pg.set_viewport_size({'width': 390, 'height': 844}); pg.wait_for_timeout(300)
    slim = pg.evaluate("() => { const m = document.querySelector('.wm-main') || document.body, e = document.querySelector('[data-testid=kp-table] .ant-table-content'); return [Math.max(document.documentElement.scrollWidth - innerWidth, m.scrollWidth - m.clientWidth), e.getBoundingClientRect().right <= innerWidth, e.scrollWidth > e.clientWidth, Math.round(document.querySelector('[data-testid=kp-project]').closest('td').getBoundingClientRect().width)]; }")
    check('390 宽：表自己左右滚，整页不横着滚，项目那一列不被挤窄', slim[0] <= 0 and slim[1] and slim[2] and slim[3] >= 100, slim)
    pg.set_viewport_size({'width': 1440, 'height': 900}); pg.wait_for_timeout(300)
    def pick(label):
        # 上一个下拉收起来有动画：等到只剩这一个开着、动画走完，只在开着的那个下拉里点
        soft(lambda: pg.wait_for_function(ONE_OPEN, timeout=10000))
        pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden):visible .ant-select-item-option', has_text=label).last.click()
    rows.nth(2).locator('[data-testid=kp-select]').click()
    pick('品控部')
    pg.wait_for_function("() => document.querySelectorAll('[data-testid=kp-table] tbody tr')[2]?.textContent.includes('品控部')")
    check('改一行：发 PUT { project, department: 领域标识（字段名沿用） }，表照应答更新', puts[-1:] == [{'project': 'proj-syn-new', 'department': 'dept-syn-qc'}], puts)
    rows.nth(0).locator('[data-testid=kp-select]').click()
    pick('不对应领域')
    pg.wait_for_function("() => document.querySelectorAll('[data-testid=kp-table] tbody tr')[0]?.textContent.includes('不对应领域')")
    check('清掉：发 department: null，提示这个项目的经验只给管理层看', puts[-1] == {'project': 'proj-syn-sample', 'department': None} and pg.locator('.ant-message', has_text='只给管理层看').count() >= 1, puts[-1:])
    mode['pd'] = '404'
    rows.nth(1).locator('[data-testid=kp-select]').click()
    pick('品控部')
    pg.locator('.ant-message-notice', has_text='领域撤了或不在了').first.wait_for()
    check('选的领域撤了或不在了（404）：说刷新再选，不露代号', pg.locator('.ant-message', has_text='department_missing').count() == 0)

    print('七、我的经验（只给市场属主）')
    @contextmanager
    def part(name):
        """一段。走不下去记一条红，接着走下一段：每一段自己把假数据和地址摆好，前一段停在哪儿都不碍它"""
        try: yield
        except PWError as e: check(name + '：走不到底', False, str(e).splitlines()[:4])
    def fresh(at='?k=lessons', **now):
        mode.update({'lessons': 'ok', **now}); taken.clear()
        for x in LESSONS: x['removed_at'] = None
        pg.goto(M + '/knowledge' + at); pg.wait_for_selector(', '.join('[data-testid=kn-%s]' % x for x in ('lesson-detail', 'lessons-empty', 'lessons-problem', 'choice-detail', 'choice-missing')))
    cards, detail, remove = (pg.locator('[data-testid=kn-lesson-%s]' % x) for x in ('item', 'detail', 'remove'))
    def card(text): return pg.locator('[data-testid=kn-lesson-item]', has_text=text)
    def says(): return pg.locator('[data-testid=kn-lesson-says]').inner_text()
    def stages(): return cards.evaluate_all('els => els.map((e) => e.dataset.stage)')
    def groups(): return pg.locator('[data-testid=kn-lessons-group]').inner_text().split()
    def turn(name): pg.locator('[data-testid=kn-lessons-group] .ant-segmented-item', has_text=re.compile('^' + name)).click()
    def until(part_, text):
        """右边的这一处写着 text 为止"""
        pg.wait_for_function("([p, t]) => document.querySelector('[data-testid=kn-lesson-' + p + ']')?.textContent.startsWith(t)", arg=[part_, text])
    def shoot(name):
        if SHOT: pg.wait_for_timeout(500); pg.screenshot(path=SHOT.replace('.png', '-%s.png' % name))
    LAST = 'ls_%024x' % 5  # 「往业务系统里写」那一条

    with part('不是属主的人'):
        check('不是属主的人：上面打开过这么多次，一次也没去问「我的经验」', not any(a.startswith('/api/knowledge/lessons') for a in asked), sorted(set(asked)))
        who['role'] = 'member'; pg.goto(M + '/knowledge?k=lessons'); pg.wait_for_selector('[data-testid=kn-lessons-problem]')
        check('不是属主的人拿地址直接打开：说只给市场属主本人看，还是没去问', '只给市场属主本人看' in pg.locator('[data-testid=kn-lessons-problem]').inner_text() and pg.get_by_role('button', name='再试一次').count() == 0 and not any(a.startswith('/api/knowledge/lessons') for a in asked))
    who['role'] = 'owner'; pg.set_viewport_size({'width': 1366, 'height': 768})
    with part('格子'):
        pg.goto(M + '/knowledge'); pg.locator('[data-testid=kn-tabs-lessons]').wait_for()
        check('属主：多出「我的选择 141」「我的经验 4」两格，后一格只数在用的', pg.locator('[data-testid=kn-tabs] .wm-tile').evaluate_all('els => els.map((e) => e.dataset.tile)')[-2:] == ['我的选择 141', '我的经验 4'])
        for size in ({'width': 1093, 'height': 614}, {'width': 1366, 'height': 768}):
            pg.set_viewport_size(size); painted(pg)
            tiles = pg.locator('[data-testid=kn-tabs] .wm-tile').evaluate_all("els => [new Set(els.map((e) => e.offsetTop)).size, els.flatMap((e) => [...e.querySelectorAll('.wm-tile-metric, small')]).filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent)]")
            check('%d 宽：七格占两行，每一格的名字和提示都写得下' % size['width'], tiles == [2, []], tiles)
    with part('清单和右边'):
        pg.locator('[data-testid=kn-tabs-lessons]').click(); detail.wait_for()
        check('清单先摆正式的，再摆试用的；不在用的收在另一组，写着几条', stages() == ['formal', 'formal', 'trial', 'trial'] and groups() == ['在用的', '4', '不在用的', '2'], cards.all_inner_texts())
        check('没点过时右边是头一条；碰到要他点的，正式了也写明仍由他点', '往业务系统里写' in detail.inner_text() and '仍由你点' in says() and '仍由你点' in card('往业务系统里写').inner_text(), says())
        card('定时的活').click(); until('applies', '定时的活')
        rows = pg.locator('[data-testid=kn-lesson-from]').evaluate_all("els => els.map((e) => e.dataset.role + '|' + e.innerText.replace(/\\n/g, ' '))")
        check('右边：智能体照着做；出自两次选择，后来两件一致、一次是同一件事不另算；每一次写着凭哪一句', '照着做' in says() and [r.split('|')[0] for r in rows] == ['source', 'source', 'same', 'same', 'same'] and '接着做，不用等我' in rows[0] and '同一件事不另算' in rows[4] and '不另算' not in rows[2] + rows[3], rows)
        how = pg.locator('[data-testid=kn-lesson-how]').inner_text()
        check('那句例外、「他当下说的话优先」都看得到', '写系统、外发、花钱、删除、授权除外' in how and '他当下说的话优先于这条' in how, how)
        shoot('我的经验')
    with part('点出处过去、再回来'):
        fresh('?k=lessons&lesson=ls_%024x' % 6); pg.locator('[data-testid=kn-lesson-from]').first.click(); pg.wait_for_selector('[data-testid=kn-choice-detail]')
        check('点一次出处：到「我的选择」，右边正是那一次；它在第二页，也不拿头一条顶替', '没有新发现' in pg.locator('[data-testid=kn-choice-detail-question]').inner_text() and pg.locator('[data-testid=kn-choice-item][aria-current=true]').count() == 0, pg.url)
        shoot('那一次选择')
        pg.locator('[data-testid=kn-choice-back]').click(); detail.wait_for()
        check('「回到那条经验」：还是刚才那一条', pg.locator('[data-testid=kn-lesson-applies]').inner_text().startswith('定时的活'))
    with part('过去以后翻页'):
        fresh('?k=choices&choice=ch_%024x&lesson=ls_%024x' % (1, 6)); pg.wait_for_selector('[data-testid=kn-choice-back]')
        pg.locator('[data-testid=kn-choices-next]').click(); pg.wait_for_function("() => document.querySelectorAll('[data-testid=kn-choice-item]').length === 2")
        check('在那边翻了页：右边换成那一页的头一条，回去的口子也收起', '润滑表' in pg.locator('[data-testid=kn-choice-detail-question]').inner_text() and pg.locator('[data-testid=kn-choice-back]').count() == 0 and parse_qs(urlparse(pg.url).query) == {'k': ['choices']}, pg.url)
    with part('那一次查不到'):
        fresh('?k=choices&choice=ch_%024x&lesson=ls_%024x' % (99, 6))
        check('地址指着的那一次查不到：说没有这一次，不拿别的顶替，还回得去', pg.locator('[data-testid=kn-choice-missing]').all_inner_texts() == ['没有这一次选择。'] and pg.locator('[data-testid=kn-choice-detail]').count() == 0 and pg.locator('[data-testid=kn-choice-back]').count() == 1)

    def after(fn, want):
        """点了以后，等发出去的那一下有了答复、右边那块牌子换过来"""
        with pg.expect_response(lambda r: r.request.method == 'POST' and '/api/knowledge/lessons/' in r.url): fn()
        until('stage', want)
    with part('删掉'):
        fresh(); after(remove.click, '你删掉的')
        check('删掉：发出去的只有 removed；右边还是这一条，写着同一类的也不许再写，按钮变成「放回来」；左边还是在用的那一组，少一条', taken == [(LAST, {'removed': True})] and '往业务系统里写' in detail.inner_text() and '同一类的也不许再写' in says() and remove.inner_text().replace(' ', '') == '放回来'
              and stages() == ['formal', 'trial', 'trial'] and groups() == ['在用的', '3', '不在用的', '3'] and pg.locator('[data-testid=kn-tabs-lessons-n]').inner_text() == '3', [taken, stages()])
        shoot('删掉以后')
        after(pg.locator('[data-testid=undo-last]').click, '正式')
        check('点错了：提示后面的「撤回」当场放回来，还是正式', taken[-1] == (LAST, {'removed': False}) and stages() == ['formal', 'formal', 'trial', 'trial'], [taken, stages()])
    with part('过后放回来'):
        fresh(); after(remove.click, '你删掉的'); pg.reload(); detail.wait_for()
        check('过后再来：地址停在这一条，它在「不在用的」里，还能放回来', '往业务系统里写' in detail.inner_text() and stages() == ['away', 'stopped', 'removed'], pg.url)
        after(remove.click, '正式')
        check('放回来：还是正式', taken[-1] == (LAST, {'removed': False}))
    with part('重读和删掉撞上'):
        fresh(); held = []
        def late(route):
            if route.request.method == 'GET' and not held: held.append((route, json.dumps({'lessons': LESSONS})))
            else: route.fallback()
        pg.route('**/api/knowledge/lessons', late)
        pg.locator('[data-testid=kn-tabs-choices]').click(); pg.wait_for_selector('[data-testid=kn-choice-detail]')
        pg.locator('[data-testid=kn-tabs-lessons]').click(); detail.wait_for(); after(remove.click, '你删掉的')
        check('切到这一页：先摆着原来的，悄悄重读一遍', len(held) == 1)
        for route, was in held:
            with pg.expect_response(lambda r: r.request.method == 'GET' and r.url.endswith('/api/knowledge/lessons')): route.fulfill(status=200, content_type='application/json', body=was)
        pg.wait_for_timeout(300)
        check('重读的还没回来就删掉一条；随后到的是删之前的清单，不拿它盖回去', pg.locator('[data-testid=kn-lesson-stage]').inner_text() == '你删掉的' and stages() == ['formal', 'trial', 'trial'], stages())
    pg.unroute('**/api/knowledge/lessons')
    with part('没删成'):
        fresh(); mode['lessons'] = '500'
        with pg.expect_response(lambda r: r.request.method == 'POST'): remove.click()
        soft(lambda: pg.locator('.ant-message-notice', has_text='没删成').first.wait_for(timeout=5000))
        check('没删成：照实说，这一条原样在', pg.locator('.ant-message-notice', has_text='没删成').count() == 1 and pg.locator('[data-testid=kn-lesson-stage]').inner_text() == '正式')
        pg.reload(); pg.wait_for_selector('[data-testid=kn-lessons-problem]')
        check('读不到：说暂时读不到，带再试一次；不当成一条都没有', '暂时读不到' in pg.locator('[data-testid=kn-lessons-problem]').inner_text() and pg.locator('[data-testid=kn-lessons-empty]').count() == 0)
        mode['lessons'] = 'ok'; pg.get_by_role('button', name='再试一次').click(); detail.wait_for()

    with part('换到「不在用的」'):
        fresh(); turn('不在用的'); until('stage', '收起来了')
        check('换到「不在用的」：右边跟着换成那一组的头一条，写着为什么先不给智能体看', '两周没再碰上' in says(), says())
    with part('停用的'):
        fresh(); turn('不在用的'); card('样品检验没过一次').click(); until('stage', '停用')
        first = pg.locator('[data-testid=kn-lesson-from]').first
        check('停用的：头一样就是推翻它的那一次，写着他那回选了什么；没有交给智能体的话', first.get_attribute('data-role') == 'different' and '不一样' in first.inner_text() and '直接换一家' in first.inner_text() and pg.locator('[data-testid=kn-lesson-how]').count() == 0, first.inner_text())
        shoot('停用的')
        kin, here = pg.locator('[data-testid=kn-lesson-kin]'), pg.locator('[data-testid=kn-lesson-item][aria-current=true] b')
        kin.click(); until('applies', '样品检验没过一次，而且'); there = [stages(), here.all_inner_texts()]
        kin.click(); until('stage', '停用')
        check('后来改窄成了哪一条，点得过去，那边也点得回来；左边跟着换到那一条所在的组，指着它', there == [['formal', 'formal', 'trial', 'trial'], ['样品检验没过一次，而且手上没有别家能供']] and [stages(), here.all_inner_texts()] == [['away', 'stopped'], ['样品检验没过一次']], [there, stages(), here.all_inner_texts()])
        text = pg.locator('main').inner_text(); check('页面的字上没有编号', 'ls_' not in text and 'ch_' not in text)
    with part('两种宽度'):
        for size in ({'width': 1366, 'height': 768}, {'width': 1093, 'height': 614}):
            pg.set_viewport_size(size)
            for at in ('?k=lessons', '?k=choices&choice=ch_%024x&lesson=ls_%024x' % (1, 6)):
                fresh(at); painted(pg)
                small, wide = pg.evaluate(MOUSE, 'main'), pg.evaluate("() => { const m = document.querySelector('.wm-main') || document.body; return Math.max(document.documentElement.scrollWidth - innerWidth, m.scrollWidth - m.clientWidth); }")
                check('%d 宽 %s：每一处都点得中（不小于 32 见方），整页不横着滚' % (size['width'], at.split('&')[0]), small == [] and wide <= 0, [small, wide])
                if size['width'] == 1093: shoot('窄-' + at.split('&')[0][3:])
    with part('深色'):
        for group in ('在用的', '不在用的'):
            fresh(); turn(group); card('样品检验没过一次').click(); pg.wait_for_function(CALM)
            dim = pale(pg, 'main', SHOT and SHOT.replace('.png', '-深色-%s.png' % group))
            check('%s那一组：浅色、深色下每个字都看得清' % group, dim == [], dim)
    pg.set_viewport_size({'width': 1366, 'height': 768})
    with part('一页摆不下'):
        fresh(lessons='many'); pg.locator('[data-testid=kn-lessons-next]').click(); pg.wait_for_function("() => document.querySelectorAll('[data-testid=kn-lesson-item]').length === 2")
        check('一页八条，翻到第二页右边跟着换；都在用的时候不摆分组', '第 8 种' in detail.inner_text() and '第 2 页 · 共 10 条' in pg.locator('[data-testid=kn-lessons-pagination]').inner_text() and pg.locator('[data-testid=kn-lessons-group]').count() == 0)
        pg.reload(); detail.wait_for()
        check('拿这个地址重开，还在这一页', cards.count() == 2 and '第 8 种' in detail.inner_text())
    with part('一条都没有'):
        fresh(lessons='none')
        check('一条都没有：说清什么时候才会有', '同类的事要选过两次才写得出一条' in pg.locator('[data-testid=kn-lessons-empty]').inner_text() and pg.locator('[data-testid=kn-lessons-group]').count() == 0)
    b.close()

print(f'knowledge-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
