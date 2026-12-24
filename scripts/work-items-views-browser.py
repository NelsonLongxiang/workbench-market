"""事项列表的视角切换（规范 14 第九节、#626 的 views）浏览器回归；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
列表接口用合成的应答（page.route 截下 GET /api/work-items，按 ?view= 回不同的视角），核对：
  · 只出接口说能用的视角，带件数，先后是我安排的 / 我的 AI 员工手上的 / 我的团队的 / 全部；不能用的不出；
  · 不带 view 时选中的是接口回的那个视角；点别的视角改地址里的 ?view=、请求带着它；刷新、新开同一链接回到同一视角；
  · 每个视角的空态各说各的；按某个 AI 员工筛着时说这个员工手上，点同一个视角去掉筛选；
  · 「等你拍板」只放轮到你的（和侧栏角标同一份「关注」、同一个判法），别人的另成「等别人处理」写清等谁。
数据全是合成的。"""
import json, re, sys
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright
cfg = json.load(open(sys.argv[1]))
M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

LIST = re.compile(r'/api/work-items(\?|$)')
STATES = ['draft', 'held', 'delivered', 'accepted', 'progress', 'waiting', 'ready', 'blocked', 'done', 'failed', 'dropped', 'cancelled']
def item(i, state='progress'):
    return {'id': f'wi-syn-{i}', 'title': f'合成事项 {i}', 'state': state, 'object': None, 'phase': None, 'seat': None, 'last_progress': None, 'updated_at': f'2026-11-12T0{i % 10}:00:00Z'}
def page(view, views, items):
    counts = {s: 0 for s in STATES}
    for x in items: counts[x['state']] += 1
    return {'view': view, 'views': views, 'items': items, 'counts': counts, 'total': len(items), 'next_cursor': None}

def V(**kw):
    return {k: ({'available': True, 'count': kw[k]} if k in kw else {'available': False, 'count': 0}) for k in ['mine', 'seats', 'team', 'all']}

def serve(views, data, default):
    """data：视角 → 这个视角的事项；seat 筛选时回空。记下每次请求带的 view / seat"""
    seen = []
    def handler(route):
        q = parse_qs(urlparse(route.request.url).query)
        view = q.get('view', [None])[0]; seat = q.get('seat', [None])[0]
        seen.append((view, seat))
        if view and not views[view]['available']:
            return route.fulfill(status=403, content_type='application/json', body=json.dumps({'error': 'work_items_view_unavailable', 'views': views}))
        v = view or default
        rows = [] if seat else data.get(v, [])
        route.fulfill(status=200, content_type='application/json', body=json.dumps(page(v, views, rows)))
    return handler, seen

def tabs(pg):
    pg.wait_for_selector('[data-testid=work-items-views] [role=tab]')
    out = []
    for t in pg.locator('[data-testid=work-items-views] [role=tab]').all():
        out.append((t.get_attribute('data-testid').removeprefix('work-items-view-'), ''.join(t.inner_text().split()), t.get_attribute('aria-selected') == 'true'))
    return out
def selected(pg):
    return [k for k, _, on in tabs(pg) if on]
def wait_view(pg, key):
    pg.wait_for_selector(f'[data-testid=work-items-view-{key}][aria-selected=true]')
    pg.wait_for_load_state('networkidle')

with sync_playwright() as p:
    b = p.chromium.launch()

    # 团队负责人那样的人：我安排的 0 件、我的团队的 3 件；AI 员工、全部不能用
    views = V(mine=0, team=3)
    handler, seen = serve(views, {'mine': [], 'team': [item(1), item(2, 'done'), item(3, 'blocked')]}, 'team')
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page(); pg.set_default_timeout(10000)
    pg.route(LIST, handler)
    pg.goto(M + '/work-items'); wait_view(pg, 'team')
    t = tabs(pg)
    check('只出能用的两个视角，带件数，先后照规范（我安排的在前）', [(k, txt) for k, txt, _ in t] == [('mine', '我安排的0'), ('team', '我的团队的3')], t)
    check('不带 view：选中的是接口回的那个视角（我的团队的），三件都列出来', selected(pg) == ['team'] and pg.locator('[data-testid=work-item-row]').count() == 3, (selected(pg), pg.locator('[data-testid=work-item-row]').count()))
    check('视角一排是页签：role=tablist / tab，选中的有 aria-selected', pg.locator('[data-testid=work-items-views][role=tablist]').count() == 1)
    pg.locator('[data-testid=work-items-view-mine]').click(); wait_view(pg, 'mine')
    q = parse_qs(urlparse(pg.url).query)
    check('点「我安排的」：地址改成 ?view=mine，请求带着 view=mine', q.get('view') == ['mine'] and seen[-1] == ('mine', None), (pg.url, seen[-1:]))
    empty = pg.locator('[data-testid=work-items-empty]').inner_text().strip() if pg.locator('[data-testid=work-items-empty]').count() else ''
    check('我安排的一件都没有：空态说「你还没有安排过事项」', empty == '你还没有安排过事项', empty)
    pg.reload(); wait_view(pg, 'mine')
    check('刷新之后还在「我安排的」', selected(pg) == ['mine'] and seen[-1] == ('mine', None), (selected(pg), seen[-1:]))
    pg2 = ctx.new_page(); pg2.route(LIST, handler)
    pg2.goto(M + '/work-items?view=team'); wait_view(pg2, 'team')
    check('分享的链接（?view=team）打开就是「我的团队的」', selected(pg2) == ['team'] and pg2.locator('[data-testid=work-item-row]').count() == 3, selected(pg2))
    pg2.close()
    # 地址里要的视角不能用（?view=all）：退回能看的、说一声，不报错
    pg.goto(M + '/work-items?view=all'); pg.wait_for_selector('[data-testid=work-items-url-filter-note]')
    check('地址里要的视角不能用：说一声、退回能看的视角，不报错', pg.locator('.ant-alert-error').count() == 0 and selected(pg) == ['team'], (selected(pg), pg.locator('[data-testid=work-items-url-filter-note]').inner_text()))
    ctx.close()

    # 四个视角都能用（管理层那样的人）：四个都出、先后对；团队、AI 员工两个空态各说各的
    views = V(mine=1, seats=0, team=0, all=4)
    handler, seen = serve(views, {'mine': [item(1)], 'seats': [], 'team': [], 'all': [item(1), item(2), item(3), item(4)]}, 'mine')
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page(); pg.set_default_timeout(10000)
    pg.route(LIST, handler)
    pg.goto(M + '/work-items'); wait_view(pg, 'mine')
    check('四个都能用：四个页签，先后是我安排的 / 我的 AI 员工手上的 / 我的团队的 / 全部，件数照接口', [txt for _, txt, _ in tabs(pg)] == ['我安排的1', '我的AI员工手上的0', '我的团队的0', '全部4'], tabs(pg))
    texts = {}
    for k in ['seats', 'team']:
        pg.locator(f'[data-testid=work-items-view-{k}]').click(); wait_view(pg, k)
        texts[k] = pg.locator('[data-testid=work-items-empty]').inner_text().strip()
    check('空态各说各的：AI 员工手上、团队', texts == {'seats': '你的 AI 员工手上现在没有事项', 'team': '你的团队现在没有事项'}, texts)
    pg.locator('[data-testid=work-items-view-all]').click(); wait_view(pg, 'all')
    check('切到「全部」：四件', pg.locator('[data-testid=work-item-row]').count() == 4)
    # 驾驶舱「AI 员工」点卡过来的 ?view=seats&seat=…：说这个员工手上；点同一个视角去掉筛选
    pg.goto(M + '/work-items?view=seats&seat=s-synthetic'); wait_view(pg, 'seats')
    check('按某个 AI 员工筛着：空态说这个员工手上，上面写着只看这个员工', pg.locator('[data-testid=work-items-empty]').inner_text().strip() == '这个 AI 员工手上现在没有事项' and pg.locator('[data-testid=work-items-url-filter]').count() == 1)
    with pg.expect_request(lambda r: LIST.search(r.url) is not None and 'seat=' not in r.url):
        pg.locator('[data-testid=work-items-view-seats]').click()
    wait_view(pg, 'seats')
    check('点同一个视角：去掉席位筛选，地址只剩 ?view=seats', parse_qs(urlparse(pg.url).query) == {'view': ['seats']} and seen[-1] == ('seats', None), (pg.url, seen[-1:]))
    ctx.close()

    # 团队负责人在「我的团队的」：三件等验收里只有 1 件是他自己建的、一件等放行（他不是管理员）。
    # 「关注」（和侧栏角标同一份）截下：只有他建的那件 mine 为真
    views = V(mine=1, team=5)
    views['mine']['decide'] = 1; views['team']['decide'] = 1  # #712：服务端按视角给的「等你拍板」件数（他自己建的那 1 件，两个视角里都有）
    team_rows = [item(1, 'ready'), item(2, 'ready'), item(3, 'ready'), item(4, 'held'), item(5, 'progress')]
    handler, seen = serve(views, {'mine': [item(1, 'ready')], 'team': team_rows}, 'team')
    def acc(i, mine):
        return {'source': 'work-items', 'source_id': f'wi-syn-{i}', 'category': 'accept', 'title': f'合成事项 {i}', 'waiting_for': '', 'since': '2026-11-12T00:00:00Z',
                'answers': ['verify', 'return'] if mine else [], 'object': '', 'phase': '', 'link': f'/work-items/wi-syn-{i}', 'mine': mine,
                'creator': {'principal': 'user:syn-c', 'display_name': '合成建立人'}}
    ATT = {'items': [acc(1, True), acc(2, False), acc(3, False)], 'counts': {'total': 3, 'by_category': {'ask': 0, 'review': 0, 'accept': 3, 'glance': 0, 'grant': 0}}, 'sources': {}}
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page(); pg.set_default_timeout(10000)
    pg.route(LIST, handler)
    pg.route(re.compile(r'/api/attention$'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(ATT)))
    pg.goto(M + '/work-items?view=team'); wait_view(pg, 'team'); pg.wait_for_selector('[data-testid=work-items-group-others]')
    decide = pg.locator('[data-testid=work-items-group-decide]')
    head = ''.join(decide.locator('.ant-card-head-title').inner_text().split())
    check('负责人在团队视角：建立人不是他的「等验收」不计入红色数——「等你拍板」只有他自己建的 1 件，红色角标写 1', head == '等你拍板1' and decide.locator('.ant-badge').count() == 1 and decide.locator('[data-testid=work-item-row]').count() == 1, head)
    nav = pg.locator('[data-testid=nav-pending]')
    check('和侧栏角标同一个数（同一份「关注」、同一个判法）', nav.count() == 1 and nav.inner_text().strip() == '1', nav.all_inner_texts())
    red = {k: pg.locator(f'[data-testid=work-items-view-decide-{k}]') for k in ('mine', 'team')}
    check('页签上的红数照服务端的 views.<视角>.decide：「我安排的」1、「我的团队的」1；读法是「1 件等你拍板」', all(red[k].count() == 1 and red[k].inner_text().strip() == '1' for k in red) and red['team'].get_attribute('aria-label') == '1 件等你拍板', {k: red[k].all_inner_texts() for k in red})
    others = pg.locator('[data-testid=work-items-group-others]')
    ohead = ''.join(others.locator('.ant-card-head-title').inner_text().split())
    tags = [t.strip() for t in others.locator('[data-testid=work-item-turn]').all_inner_texts()]
    check('别人的另成「等别人处理」，中性色、不标红，每行写清等谁（不露标识）', ohead == '等别人处理3' and others.locator('.ant-badge').count() == 0 and tags == ['等 合成建立人 验收', '等 合成建立人 验收', '等放行'] and '管理员' not in ''.join(tags), (ohead, tags))
    # 汇总格（产品形态研究 S3）：「等你拍板」的数字和红色角标、侧栏角标同一个；别人的另一格，中性色；点一格只看那一类，再点一下回到都看
    def tn(k):
        x = pg.locator(f'[data-testid=work-items-tiles-{k}-n]')
        return x.inner_text().strip() if x.count() else None
    tone = lambda k: pg.locator(f'[data-testid=work-items-tiles-{k}] .wm-tile-sym').get_attribute('data-tone') or ''
    got = (tn('decide'), tn('others'), tn('doing'), tn('closed'), tn('draft'))
    check('汇总格：等你拍板 1（和红色角标、侧栏角标同数，提醒色）、等别人处理 3（中性色）、在办 1；一件都没有的已结束、未派发不出格',
          got == ('1', '3', '1', None, None) and tone('decide') == 'warning' and tone('others') == 'neutral', (got, tone('decide'), tone('others')))
    pg.locator('[data-testid=work-items-tiles-others]').click()
    pg.wait_for_function("() => !document.querySelector('[data-testid=work-items-group-decide]')")
    check('点「等别人处理」：这一格选中，下面只剩这一组', pg.locator('[data-testid=work-items-tiles-others]').get_attribute('aria-pressed') == 'true'
          and pg.locator('[data-testid=work-items-group-others]').count() == 1 and pg.locator('[data-testid=work-items-group-decide]').count() == 0
          and pg.locator('[data-testid=work-items-group-doing]').count() == 0)
    pg.locator('[data-testid=work-items-tiles-others]').click()
    pg.wait_for_selector('[data-testid=work-items-group-decide]')
    # 件数角标照模板：浅底加同色字（warning-bg、warning-text），不是 antd 的红色实心
    tok = json.loads(re.search(r'export const DESIGN_TOKENS = (\{.*\n\}) as const;', open('web/src/design-tokens.ts').read(), re.S).group(1))['colors']
    rgb = lambda h: 'rgb(%d, %d, %d)' % tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))
    badge = pg.locator('[data-testid=work-items-group-decide] .ant-badge-count').first.evaluate('e => { const c = getComputedStyle(e); return [c.color, c.backgroundColor]; }')
    check('「等你拍板」的件数角标：字是 warning-text、底是 warning-bg', badge == [rgb(tok['warning-text']), rgb(tok['warning-bg'])], (badge, tok['warning-text'], tok['warning-bg']))
    check('再点一下：回到都看', pg.locator('[data-testid=work-items-tiles-others]').get_attribute('aria-pressed') == 'false'
          and pg.locator('[data-testid=work-items-group-doing]').count() == 1 and pg.locator('[data-testid=work-items-group-others]').count() == 1)
    # 选中的那一格没了（别处办完、等别人处理降到 0）：当没选，下面照常列全部，不留一片空
    pg.locator('[data-testid=work-items-tiles-others]').click()
    pg.wait_for_function("() => !document.querySelector('[data-testid=work-items-group-decide]')")
    saved = list(ATT['items'])
    ATT['items'] = [acc(1, True), acc(2, True), acc(3, True), dict(acc(4, True), category='glance', answers=['release'], answer_via={'method': 'POST', 'path': '/api/work-items/wi-syn-4/release', 'answers': {'release': {'body': {}}}})]
    pg.wait_for_timeout(2100)  # 「关注」有 2 秒的共用缓存（api.ts 的 SHARED_TTL），过了再发事件才会重读
    pg.evaluate("() => window.dispatchEvent(new Event('wm-attention-changed'))")
    pg.wait_for_function("() => !document.querySelector('[data-testid=work-items-tiles-others]') && !!document.querySelector('[data-testid=work-items-group-decide]')")
    check('选中的「等别人处理」降到 0、格子不出了：回到都看，四件都在「等你拍板」，在办那组也在',
          pg.locator('[data-testid=work-items-group-decide] [data-testid=work-item-row]').count() == 4 and pg.locator('[data-testid=work-items-group-doing]').count() == 1
          and pg.locator('[data-testid=work-items-tiles] [aria-pressed=true]').count() == 0)
    ATT['items'] = saved
    pg.wait_for_timeout(2100)
    pg.evaluate("() => window.dispatchEvent(new Event('wm-attention-changed'))")
    pg.wait_for_selector('[data-testid=work-items-tiles-others]')
    check('那一格回来了也不自动选回去：没有哪一格是选中的，几组都在',
          pg.locator('[data-testid=work-items-tiles] [aria-pressed=true]').count() == 0 and pg.locator('[data-testid=work-items-group-decide]').count() == 1
          and pg.locator('[data-testid=work-items-group-others]').count() == 1 and pg.locator('[data-testid=work-items-group-doing]').count() == 1)
    pg.locator('[data-testid=work-items-view-mine]').click(); wait_view(pg, 'mine')
    # 角标数字刚从别的数变过来时 antd 有滚动动画，读到的会是一串数字：等它停在一个数上再读
    try: pg.wait_for_function("() => (document.querySelector('[data-testid=work-items-group-decide] .ant-card-head-title')?.innerText || '').replace(/\\s/g, '') === '等你拍板1'", timeout=5000)
    except Exception: pass  # 等不到就让下面的 check 报出读到的实际值
    head = ''.join(pg.locator('[data-testid=work-items-group-decide] .ant-card-head-title').inner_text().split())
    check('「我安排的」视角：建立人自己的验收照旧轮到他、计入红色数；没有「等别人处理」', head == '等你拍板1' and pg.locator('[data-testid=work-items-group-others]').count() == 0, head)
    # #631（放行归负责人）进了之后：负责人能放行的「等放行」，「关注」里带 mine 和 answer_via（直接调放行入口）。
    # 同一个判法下它就轮到他：进「等你拍板」并计红，和侧栏角标同一个数
    ATT['items'].append({'source': 'work-items', 'source_id': 'wi-syn-4', 'category': 'glance', 'title': '合成事项 4', 'waiting_for': '', 'since': '2026-11-12T00:00:00Z',
        'answers': ['release'], 'object': '', 'phase': '', 'link': '/work-items/wi-syn-4', 'mine': True, 'creator': {'principal': 'user:syn-c', 'display_name': '合成建立人'},
        'answer_via': {'method': 'POST', 'path': '/api/work-items/wi-syn-4/release', 'answers': {'release': {'body': {}}}}})
    pg.goto(M + '/work-items?view=team'); wait_view(pg, 'team'); pg.wait_for_selector('[data-testid=work-items-group-others]')
    decide = pg.locator('[data-testid=work-items-group-decide]')
    head = ''.join(decide.locator('.ant-card-head-title').inner_text().split())
    ohead = ''.join(pg.locator('[data-testid=work-items-group-others] .ant-card-head-title').inner_text().split())
    nav = pg.locator('[data-testid=nav-pending]')
    check('负责人能放行的「等放行」（夹具：mine + answer_via 放行）：进「等你拍板」计红，等别人处理少一件，侧栏角标同一个数', head == '等你拍板2' and decide.locator('[data-testid=work-item-row]').count() == 2 and ohead == '等别人处理2' and nav.count() == 1 and nav.inner_text().strip() == '2', (head, ohead, nav.all_inner_texts()))
    ctx.close()

    # 统筹在试联上看到的：负责人默认停在「我安排的」（那里 0 件等他），3 件在「我的团队的」里——页签上的红数指出在哪个视角。
    # 夹具照真实的样子给全：登录着的合成负责人（/api/auth/me），「关注」里正好是这 3 件轮到他、能当场办的验收（和 decide 同一个判法）
    views = V(mine=2, team=30)
    views['mine']['decide'] = 0; views['team']['decide'] = 3
    handler, seen = serve(views, {'mine': [item(1, 'progress'), item(2, 'progress')], 'team': team_rows}, 'mine')
    ME = {'authenticated': True, 'via': 'cookie', 'login': 'synthetic-lead', 'display_name': '合成负责人', 'principal': 'user:synthetic-lead', 'roles': []}
    LEAD_ATT = {'items': [acc(i, True) for i in (1, 2, 3)], 'counts': {'total': 3, 'by_category': {'ask': 0, 'review': 0, 'accept': 3, 'glance': 0, 'grant': 0}, 'stuck_count': 0}, 'sources': {}}
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page(); pg.set_default_timeout(10000)
    pg.route(LIST, handler)
    pg.route(re.compile(r'/api/attention$'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(LEAD_ATT)))
    pg.route(re.compile(r'/api/auth/me$'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(ME)))
    pg.goto(M + '/work-items'); wait_view(pg, 'mine')
    pg.wait_for_function("() => document.querySelector('[data-testid=wm-me-name]')?.textContent.trim().length > 0")
    pg.wait_for_selector('[data-testid=nav-pending]')
    import os
    if os.environ.get('WM_SHOT_VIEWS'): pg.wait_for_timeout(500); pg.screenshot(path=os.environ['WM_SHOT_VIEWS'])  # 本机看样子用，CI 不设
    check('默认停在「我安排的」：这个页签没有红数（0 件不出）；「我的团队的」页签上红数 3，指出等他的在哪', pg.locator('[data-testid=work-items-view-decide-mine]').count() == 0 and pg.locator('[data-testid=work-items-view-decide-team]').inner_text().strip() == '3')
    reds = [int(x) for x in pg.locator('[data-testid^=work-items-view-decide-]').all_inner_texts()]
    nav = pg.locator('[data-testid=nav-pending]').inner_text().strip()
    check('同一个计数：侧栏角标 3，等于各视角红数里的那 3 件（这里只有一个视角有，去重后就是它）；左下角是登录着的人', nav == '3' and max(reds) == 3 and pg.locator('[data-testid=wm-me-name]').inner_text().strip() == '合成负责人', (nav, reds))
    ctx.close()

    # 每行的期限（#733 列表行带 due / overdue）：不限期的不显示；快到了、过期了用现有的提醒色（warning / error），没结束的才提醒
    import datetime
    d = lambda n: (datetime.date.today() + datetime.timedelta(days=n)).isoformat()
    due_rows = [dict(item(1), title='合成：过期的', due=d(-2), overdue=True), dict(item(2), title='合成：后天到期', due=d(2), overdue=False),
                dict(item(3), title='合成：还早', due=d(30), overdue=False), dict(item(4), title='合成：不限期', due=None, overdue=False),
                dict(item(5, 'done'), title='合成：做完了的', due=d(-5), overdue=False), dict(item(6), title='合成：今天到期', due=d(0), overdue=False),
                item(7)]  # 旧服务端：没有 due 这个键
    handler, seen = serve(V(mine=7), {'mine': due_rows}, 'mine')
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page(); pg.set_default_timeout(10000)
    pg.route(LIST, handler)
    pg.goto(M + '/work-items'); wait_view(pg, 'mine'); pg.wait_for_selector('[data-testid=work-item-row-due]')
    def due_of(title):
        row = pg.locator('[data-testid=work-item-row]', has_text=title).first
        t = row.locator('[data-testid=work-item-row-due]')
        return (t.inner_text().strip(), t.get_attribute('data-tone'), t.get_attribute('class') or '') if t.count() else None
    od, soon, far, none, done, today, old = (due_of(t) for t in ('合成：过期的', '合成：后天到期', '合成：还早', '合成：不限期', '合成：做完了的', '合成：今天到期', '合成事项 7'))
    check('过期的：写日期和「已过期 2 天」，用 error 提醒色', od and od[0] == f'{d(-2)} · 已过期 2 天' and od[1] == 'error' and 'ant-tag-error' in od[2], od)
    check('快到了（还剩 2 天）、今天到期：用 warning 提醒色', soon and soon[0] == f'{d(2)} · 还剩 2 天' and soon[1] == 'warning' and 'ant-tag-warning' in soon[2] and today and today[0] == f'{d(0)} · 今天到期' and today[1] == 'warning', (soon, today))
    check('还早（还剩 30 天）：写还剩几天，不上提醒色', far and far[0] == f'{d(30)} · 还剩 30 天' and far[1] == '' and 'ant-tag-error' not in far[2] and 'ant-tag-warning' not in far[2], far)
    check('不限期的、旧服务端没给期限的：不显示期限', none is None and old is None, (none, old))
    check('已经结束的：只写期限日期，不提醒过期', done and done[0] == f'期限 {d(-5)}' and done[1] == '', done)
    # 提醒色对齐设计稿（DESIGN.md 的 tag-warning / tag-danger：*-bg 打底、*-text 写字），不是 antd 默认的 #faad14 那一套
    tok = json.loads(re.search(r'export const DESIGN_TOKENS = (\{.*\n\}) as const;', open('web/src/design-tokens.ts').read(), re.S).group(1))['colors']
    rgb = lambda h: 'rgb(%d, %d, %d)' % tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))
    def look(title):
        return pg.locator('[data-testid=work-item-row]', has_text=title).first.locator('[data-testid=work-item-row-due]').evaluate('e => { const c = getComputedStyle(e); return [c.color, c.backgroundColor]; }')
    check('快到期的黄标签：字是 warning-text、底是 warning-bg（设计稿的值，不是 antd 默认黄）', look('合成：后天到期') == [rgb(tok['warning-text']), rgb(tok['warning-bg'])], (look('合成：后天到期'), tok['warning-text'], tok['warning-bg']))
    check('过期的红标签：字是 danger-text、底是 danger-bg', look('合成：过期的') == [rgb(tok['danger-text']), rgb(tok['danger-bg'])], look('合成：过期的'))
    if os.environ.get('WM_SHOT_DUE'): pg.wait_for_timeout(300); pg.screenshot(path=os.environ['WM_SHOT_DUE'])  # 本机看样子用，CI 不设
    ctx.close()

    # 测试与演示（产品形态研究 S3）：默认藏起，开关和市场一样（「显示测试与演示」）；藏了几件写在旁边，汇总格的数也扣掉；
    # 轮到你拍板的测试件不藏（侧栏角标、全景都数它，三处同数）
    test_rows = [dict(item(1), title='合成：派工通路测试', state='done'), dict(item(2), title='合成：核对月末快照'),
                 dict(item(3), title='【演示】合成看板', state='failed'), dict(item(4), title='合成：等我验收的通路测试', state='ready')]
    only_test = [dict(item(5), title='派工通路测试', state='done')]
    handler, seen = serve(V(mine=4, team=1), {'mine': test_rows, 'team': only_test}, 'mine')
    ATT_T = {'items': [acc(4, True)], 'counts': {'total': 1, 'by_category': {'ask': 0, 'review': 0, 'accept': 1, 'glance': 0, 'grant': 0}}, 'sources': {}}
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page(); pg.set_default_timeout(10000)
    pg.route(LIST, handler)
    pg.route(re.compile(r'/api/attention$'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(ATT_T)))
    pg.goto(M + '/work-items'); wait_view(pg, 'mine')
    pg.wait_for_function("() => (document.querySelector('[data-testid=work-items-tiles-decide-n]')?.textContent || '').trim() === '1'")
    def titles():
        return [t for t in pg.locator('[data-testid=work-item-row] .ant-list-item-meta-title').all_inner_texts()]
    toggle = pg.locator('input[data-testid=work-items-test-toggle], [data-testid=work-items-test-toggle] input')  # antd 把 testid 放在 input 上
    hid = pg.locator('[data-testid=work-items-test-hidden]')
    got = (tn('decide'), tn('doing'), tn('closed'))
    check('默认藏起测试与演示：开关没勾，旁边写「已藏 2 件」，列表里只剩正事和轮到你验收的那件',
          not toggle.is_checked() and hid.count() == 1 and hid.inner_text().strip() == '已藏 2 件'
          and sorted(titles()) == sorted(['合成：核对月末快照', '合成：等我验收的通路测试']), (toggle.is_checked(), hid.all_inner_texts(), titles()))
    check('汇总格扣掉藏起的：等你拍板 1（轮到你的测试件照数）、在办 1；已结束的两件都藏着，不出格', got == ('1', '1', None), got)
    nav = pg.locator('[data-testid=nav-pending]')
    check('侧栏角标同一个数：1', nav.count() == 1 and nav.inner_text().strip() == '1', nav.all_inner_texts())
    toggle.check()
    pg.wait_for_function("() => document.querySelectorAll('[data-testid=work-item-row]').length === 4")
    check('勾上「显示测试与演示」：四件都出来，「已藏」那句没了，已结束 2', len(titles()) == 4 and hid.count() == 0 and tn('closed') == '2', (titles(), hid.all_inner_texts(), tn('closed')))
    toggle.uncheck()
    pg.locator('[data-testid=work-items-view-team]').click(); wait_view(pg, 'team')
    only = pg.locator('[data-testid=work-items-only-test]')
    pg.wait_for_selector('[data-testid=work-items-only-test]')
    go = pg.locator('[data-testid=work-items-only-test-go]')
    check('整个视角只有测试件：说清「只有测试与演示（1 件）」，不出汇总格和重复的开关；主按钮去件数最多的那个视角，另给一个显示的入口',
          '只有测试与演示（1 件）' in only.inner_text() and pg.locator('[data-testid=work-items-tiles]').count() == 0 and pg.locator('[data-testid=work-item-row]').count() == 0
          and toggle.count() == 0 and go.inner_text().strip() == '看「我安排的」（4 件）' and pg.locator('[data-testid=work-items-only-test] .ant-btn-primary').count() == 1, (only.inner_text(), toggle.count()))
    go.click(); wait_view(pg, 'mine')
    check('点那个按钮：到「我安排的」，正事都在', len(titles()) == 2 and only.count() == 0 and 'view=mine' in pg.url, (titles(), pg.url))
    pg.locator('[data-testid=work-items-view-team]').click(); wait_view(pg, 'team'); pg.wait_for_selector('[data-testid=work-items-only-test]')
    pg.locator('[data-testid=work-items-only-test-show]').click()
    pg.wait_for_selector('[data-testid=work-item-row]')
    check('点「显示测试与演示」：那一件出来，开关勾上', pg.locator('[data-testid=work-item-row]').count() == 1 and toggle.is_checked() and only.count() == 0)
    ctx.close()

    # 空的分组不各占一块，合成最上面一句；点着的那一格办空了（格子没了），回到都看，不留一片空
    calm = {'items': [], 'counts': {'total': 0, 'by_category': {}}, 'sources': {}}
    box = {'mine': [item(1), item(2, 'done')], 'team': [item(3, 'done')]}
    handler, seen = serve(V(mine=2, team=1), box, 'mine')
    ctx = b.new_context(viewport={'width': 1366, 'height': 768}); pg = ctx.new_page(); pg.set_default_timeout(10000)
    pg.route(LIST, handler)
    pg.route(re.compile(r'/api/attention$'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(calm)))
    GROUPS = "() => [...document.querySelectorAll('[data-testid^=work-items-group-]')].map(e => e.dataset.testid.slice('work-items-group-'.length)).join()"
    pg.goto(M + '/work-items'); wait_view(pg, 'mine'); pg.wait_for_selector('[data-testid=work-items-quiet]')
    said = pg.locator('[data-testid=work-items-quiet]').inner_text().strip()
    check('没有等你拍板的：上面一句说完，下面只出有内容的两组，没有写着「没有」的空卡片', said == '没有等你拍板的。' and pg.evaluate(GROUPS) == 'doing,closed' and pg.locator('[data-testid=work-items-tiles-decide]').count() == 0, (said, pg.evaluate(GROUPS)))
    pg.locator('[data-testid=work-items-tiles-doing]').click(); pg.wait_for_function("() => !document.querySelector('[data-testid=work-items-group-closed]')")
    box['mine'] = [item(1, 'done'), item(2, 'done')]
    pg.get_by_role('button', name=re.compile(r'刷\s*新')).first.click()
    pg.wait_for_function("() => document.querySelectorAll('[data-testid=work-items-group-closed] [data-testid=work-item-row]').length === 2")
    check('点着「在办」、刷新以后一件都不在办了：回到都看，那两件在「已结束」里；只剩一类时不摆统计格', pg.evaluate(GROUPS) == 'closed' and pg.locator('[data-testid=work-items-tiles]').count() == 0
          and pg.locator('[data-testid=work-items-quiet]').inner_text().strip() == '没有等你拍板的，也没有在办的。', (pg.evaluate(GROUPS), pg.locator('[data-testid=work-items-quiet]').all_inner_texts()))
    ctx.close()

    # 两栏（产品形态研究 S3 第二片）：宽屏左边清单、右边面板。点一行在右边看这一件，地址带 ?item=，刷新还在；
    # 标题仍是链接（按住 Ctrl、⌘ 新开一页照样能用）；「打开整页」进整页；关上回到提示；不自动选第一件；
    # 打开就把未读的席位消息标成看过，清单那一行的未读跟着清掉；在面板里办了一件，清单跟着重拉；窄屏照旧点进整页
    def detail(i, state='progress', unread=0, **extra):
        base = {'id': f'wi-syn-{i}', 'title': f'合成事项 {i}', 'state': state, 'created_by': 'user:syn-a', 'creator_principal': 'user:syn-a', 'created_at': '2026-11-10 08:00:00', 'updated_at': '2026-11-12 08:00:00',
                'source_kind': 'arrange', 'source_ref': '', 'target_team': '', 'seat': '', 'eval': '', 'eval_reason': '', 'progress_summary': '', 'receipt_outcome': '', 'object': '', 'phase': '', 'open_asks': '', 'outputs': '', 'evidence': ''}
        d = {'item': base, 'log': [], 'messages': [], 'unread': unread, 'progress': None, 'can': {'release': False, 'answer': False, 'verify': False, 'due': False}, 'turn': {'release': False, 'answer': False, 'verify': False}}
        d.update(extra); return d
    DET = {'1': dict(detail(1), priority='P1', can={'release': False, 'answer': False, 'verify': False, 'due': False, 'priority': True}), '2': detail(2, unread=2), '3': detail(3, 'done')}
    pane_rows = [item(1), dict(item(2), unread=2), item(3, 'done')]
    handler, seen = serve(V(mine=3), {'mine': pane_rows}, 'mine')
    marks, prios = [], []
    DET_RE = re.compile(r'/api/work-items/wi-syn-(\d+)$')
    def on_detail(r):
        d = DET.get(DET_RE.search(r.request.url).group(1))
        return r.fulfill(status=200 if d else 404, content_type='application/json', body=json.dumps(d or {'error': 'not_found'}))
    def on_read(r):
        marks.append(r.request.url); DET['2'] = dict(DET['2'], unread=0)
        r.fulfill(status=200, content_type='application/json', body=json.dumps({'marked': 2}))
    def on_prio(r):
        prios.append(json.loads(r.request.post_data or '{}'))
        r.fulfill(status=200, content_type='application/json', body=json.dumps({'item_id': 'wi-syn-1', 'priority': prios[-1].get('priority'), 'from': 'P1', 'changed': True, 'as': 'creator'}))
    def routes(pg):
        pg.route(LIST, handler)
        pg.route(DET_RE, on_detail)
        pg.route(re.compile(r'/api/work-items/wi-syn-\d+/verify$'), lambda r: r.fulfill(status=404, content_type='application/json', body='{}'))
        pg.route(re.compile(r'/api/work-items/wi-syn-\d+/messages/read$'), on_read)
        pg.route(re.compile(r'/api/work-items/wi-syn-\d+/priority$'), on_prio)
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page(); pg.set_default_timeout(10000)
    routes(pg)
    pg.goto(M + '/work-items'); wait_view(pg, 'mine'); pg.wait_for_selector('[data-testid=work-items-workspace]')
    row = lambda i: pg.locator(f'[data-testid=work-item-row][data-id=wi-syn-{i}]')
    check('宽屏：左边清单、右边面板；不自动选第一件，右边说怎么用', pg.locator('[data-testid=work-item-panel-empty]').count() == 1
          and pg.locator('[data-testid=work-item-row][aria-current=true]').count() == 0 and 'item=' not in pg.url)
    check('标题仍是链接，地址是这一件的整页（新开一页照样能用）', row(2).locator('a').first.get_attribute('href') == '/work-items/wi-syn-2')
    check('第 2 件有 2 条未读', row(2).locator('[data-testid=work-item-unread]').count() == 1)
    row(2).locator('a').first.click()
    pg.wait_for_selector('[data-testid=work-item-panel-title]')
    pg.wait_for_function("() => document.querySelector('[data-testid=work-item-panel-title]')?.textContent?.trim() === '合成事项 2'")
    check('直接点标题：只选中、不跳走；地址带 ?item=wi-syn-2，这一行浅绿底、标成当前',
          urlparse(pg.url).path == '/work-items' and parse_qs(urlparse(pg.url).query).get('item') == ['wi-syn-2']
          and row(2).get_attribute('aria-current') == 'true' and 'on' in (row(2).get_attribute('class') or '').split(), (pg.url, row(2).get_attribute('class')))
    check('右边是整份详情（和整页同一份内容），一栏排', pg.locator('[data-testid=work-item-panel] [data-testid=work-item-main]').count() == 1
          and pg.locator('[data-testid=work-item-panel] [data-testid=work-item-side]').count() == 1)
    pg.wait_for_function("() => !document.querySelector('[data-testid=work-item-row][data-id=wi-syn-2] [data-testid=work-item-unread]')")
    check('打开就标成看过：发了一次标已读，清单那一行的未读跟着清掉', len(marks) == 1 and row(2).locator('[data-testid=work-item-unread]').count() == 0, marks)
    pg.reload(); wait_view(pg, 'mine')
    pg.wait_for_function("() => document.querySelector('[data-testid=work-item-panel-title]')?.textContent?.trim() === '合成事项 2'")
    check('刷新之后还是这一件', row(2).get_attribute('aria-current') == 'true')
    n = len(seen)
    row(1).click()
    pg.wait_for_function("() => document.querySelector('[data-testid=work-item-panel-title]')?.textContent?.trim() === '合成事项 1'")
    check('点整行也能选；换一件不重拉清单', parse_qs(urlparse(pg.url).query).get('item') == ['wi-syn-1'] and row(1).get_attribute('aria-current') == 'true' and row(2).get_attribute('aria-current') is None and len(seen) == n, (len(seen), n))
    pg.locator('[data-testid=work-item-panel] [data-testid=work-item-priority-edit]').click(); pg.wait_for_selector('[data-testid=work-item-priority-editor]')
    pg.locator('[data-testid=work-item-priority-pick] label', has_text='P3').click()
    pg.locator('[data-testid=work-item-priority-save]').click()
    for _ in range(50):  # 等改的请求发出、清单重拉（最多 5 秒）
        if len(prios) and len(seen) > n: break
        pg.wait_for_timeout(100)
    check('在面板里改了优先级：发了改的请求，清单跟着重拉一次', prios == [{'priority': 'P3'}] and len(seen) > n, (prios, len(seen), n))
    open_link = pg.locator('[data-testid=work-item-panel-open]')
    check('「打开整页」链到这一件的整页', open_link.get_attribute('href') == '/work-items/wi-syn-1')
    pg.locator('[data-testid=work-item-panel-close]').click()
    pg.wait_for_selector('[data-testid=work-item-panel-empty]')
    check('关上：地址去掉 ?item=，右边回到提示，没有选中的行', 'item=' not in pg.url and pg.locator('[data-testid=work-item-row][aria-current=true]').count() == 0)
    open_row = row(3)
    open_row.click(); pg.wait_for_selector('[data-testid=work-item-panel-open]')
    pg.locator('[data-testid=work-item-panel-open]').click()
    pg.wait_for_url(re.compile(r'/work-items/wi-syn-3$'))
    check('点「打开整页」：进这一件的整页', urlparse(pg.url).path == '/work-items/wi-syn-3')
    ctx.close()
    ctx = b.new_context(viewport={'width': 900, 'height': 900}); pg = ctx.new_page(); pg.set_default_timeout(10000)
    routes(pg)
    pg.goto(M + '/work-items?item=wi-syn-1'); wait_view(pg, 'mine')
    check('窄屏（< 992）：没有右栏，地址里的 ?item= 不起作用', pg.locator('[data-testid=work-items-workspace]').count() == 0 and pg.locator('[data-testid=work-item-panel]').count() == 0)
    pg.locator('[data-testid=work-item-row][data-id=wi-syn-1] a').first.click()
    pg.wait_for_url(re.compile(r'/work-items/wi-syn-1$'))
    check('窄屏点标题：照旧进整页', urlparse(pg.url).path == '/work-items/wi-syn-1')
    ctx.close()
    b.close()

print(f'work-items-views-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
