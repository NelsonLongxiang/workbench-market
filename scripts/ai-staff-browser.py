"""驾驶舱「AI 员工」页签的浏览器回归；由 scripts/ai-staff-browser.mjs 起合成实例、建好驾驶舱后调用，参数为配置 JSON 路径（之后可带两张截图的路径）。
团队数据用页面里截下来的合成夹具（名册要节点上报，接口造不出来）。
普通员工：只有「分给你的 AI 员工」一组，卡上写「手上在办 N 件」（不叫「你的」），点一个去事项列表「我的 AI 员工手上的」视角按席位筛；没有分给他的写「还没有分给你的 AI 员工」并链到团队页。
负责人：多一组「我负责的团队：…」，已经分给他的成员不重复；普通员工不去读 /api/teams。两种都有一行「列的是全部，还没按这个驾驶舱筛」。"""
import json, sys
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import sync_playwright
cfg = json.load(open(sys.argv[1])); M = cfg['base']; CID = cfg['cockpit']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def member(seat, name, seat_id='', active=0, online=True, queued=0):
    return {'seat': seat, 'seat_id': seat_id, 'name': name, 'role': 'member', 'online': online, 'router': False, 'assigned_to': None, 'active_items': active, 'queued': queued}
EMP = {'principal': 'person:synthetic-alpha', 'teams': [], 'members': [
    {'host': '0a1b2c3d', 'team': 'zone/canvas/team-a', 'team_name': '合成一组', 'status': 'active', **member('zone/0a1b2c3d', '合成采购员', 's-1', 3, queued=2)},
    {'host': '0a1b2c3d', 'team': 'zone/canvas/team-b', 'team_name': '合成二组', 'status': 'active', **member('zone/0e0e0e0e', '合成跟单员', '', 0, False)},
]}
LEAD_MINE = {'principal': 'person:synthetic-alpha', 'members': EMP['members'][:1], 'teams': [{'host': '0a1b2c3d', 'team': 'zone/canvas/team-a', 'name': '合成一组', 'status': 'active', 'router': None}]}
LEAD_TEAMS = {'can': {}, 'departments': [{'id': 'd-synthetic', 'name': '合成部', 'lead': None, 'teams': [
    {'host': '0a1b2c3d', 'team': 'zone/canvas/team-a', 'name': '合成一组', 'status': 'active', 'leads': [{'principal': 'person:synthetic-alpha', 'display_name': 'Synthetic alpha', 'source': 'explicit'}],
     'members': [member('zone/0a1b2c3d', '合成采购员', 's-1', 3), member('zone/11111111', '合成核价员', 's-2', 1), member('zone/22222222', '合成质检员', 's-3', None, False)]},
]}]}
json_body = lambda b: {'status': 200, 'content_type': 'application/json', 'body': json.dumps(b)}

def open_staff(b, mine, teams, reads):
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['alpha_session'], 'url': M}])
    ctx.route('**/api/teams/mine', lambda r: r.fulfill(**json_body(mine)))
    def all_teams(r):
        reads.append(1)
        r.fulfill(**json_body(teams if teams is not None else {'can': {}, 'departments': []}))
    ctx.route('**/api/teams', all_teams)
    pg = ctx.new_page(); pg.set_default_timeout(10000)
    pg.goto(M + f'/cockpit/{CID}')
    pg.locator('[data-testid=ck-tab-items-staff]').click()
    # 「我的团队」取回来（负责人再取完「全部团队」）以后才一起画出这一栏：栏出来了数据就齐了。
    # 再等两帧——要是画完以后又去读 /api/teams（回归），这时已经截下，「普通员工不去读」以此为准
    pg.wait_for_selector('[data-testid=ck-staff-pane]')
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    return ctx, pg

with sync_playwright() as p:
    b = p.chromium.launch()
    # 普通员工
    reads = []
    ctx, pg = open_staff(b, EMP, None, reads)
    pane = pg.locator('[data-testid=ck-staff-pane]')
    check('栏头下一行写明列的是全部、还没按驾驶舱筛', '列的是全部，还没按这个驾驶舱筛' in pane.inner_text())
    cards = pg.locator('[data-testid=ck-staff-mine] [data-testid=ck-staff]')
    texts = cards.all_inner_texts()
    check(f'普通员工：「分给你的 AI 员工」两张卡（{len(texts)}）', len(texts) == 2 and '合成采购员' in texts[0] and '合成一组' in texts[0], texts)
    check('卡上写「手上在办 N 件」/「手上没有在办的」，不叫「你的」', '手上在办 3 件' in texts[0] and '手上没有在办的' in texts[1] and all('你的' not in t for t in texts), texts)
    check('头像和会话加载状态；排队数与在办数分开', pg.locator('[data-testid=ck-staff-mine] .wm-avatar').first.inner_text().strip() == '合'
          and '会话已在宿主加载' in texts[0] and '会话未在宿主加载' in texts[1] and '排队 2 件' in texts[0], texts)
    check('普通员工没有「我负责的团队」那一组，也不去读 /api/teams', pg.locator('[data-testid=ck-staff-led]').count() == 0 and not reads, reads)
    if len(sys.argv) > 2: pg.screenshot(path=sys.argv[2])
    href = cards.first.locator('a').get_attribute('href')
    check('点一个去事项列表「我的 AI 员工手上的」视角、按席位筛', href == '/work-items?view=seats&seat=s-1', href)
    ctx.close()
    # 没有分给他的
    ctx, pg = open_staff(b, {'principal': 'person:synthetic-alpha', 'members': [], 'teams': []}, None, [])
    none = pg.locator('[data-testid=ck-staff-none]')
    check('没有分给他的：写「还没有分给你的 AI 员工」并链到团队页', none.count() == 1 and '还没有分给你的 AI 员工' in none.inner_text() and none.locator('a').get_attribute('href') == '/team')
    ctx.close()
    # 负责人
    reads = []
    ctx, pg = open_staff(b, LEAD_MINE, LEAD_TEAMS, reads)
    pg.wait_for_selector('[data-testid=ck-staff-led]')
    led = pg.locator('[data-testid=ck-staff-led]')
    lt = led.inner_text()
    check('负责人：多一组「我负责的团队：合成一组」', led.count() == 1 and '我负责的团队：合成一组' in lt, lt)
    check('旧节点没报在办数时显示未上报', '在办数未上报' in led.locator('[data-testid=ck-staff]', has_text='合成质检员').inner_text())
    check('已经分给他的成员不在那一组里重复；另外两个成员在', '合成核价员' in lt and '合成质检员' in lt and '合成采购员' not in lt, lt)
    check('负责人才读 /api/teams', len(reads) >= 1)
    if len(sys.argv) > 3: pg.screenshot(path=sys.argv[3])
    ctx.close()
    # #1107 ④：本人的助理在「分给你的 AI 员工」里排前面并带「我的助理」徽标；「我负责的团队」绝不显示他人的助理标记
    asst_emp = {'principal': 'person:synthetic-alpha', 'teams': [], 'members': [
        {'host': '0a1b2c3d', 'team': 'zone/canvas/team-a', 'team_name': '合成一组', 'status': 'active', **member('zone/0a1b2c3d', '合成采购员', 's-1', 3, queued=2), 'assistant': False},
        {'host': '0a1b2c3d', 'team': 'zone/canvas/team-b', 'team_name': '合成二组', 'status': 'active', **member('zone/0e0e0e0e', '合成跟单员', 's-4', 0, True), 'assistant': True},
    ]}
    ctx, pg = open_staff(b, asst_emp, None, [])
    mine_cards = pg.locator('[data-testid=ck-staff-mine] [data-testid=ck-staff]')
    mine_texts = mine_cards.all_inner_texts()
    check('#1107 本人助理在「分给你的 AI 员工」排第一位且标「我的助理」，非助理不标',
          len(mine_texts) == 2 and '合成跟单员' in mine_texts[0] and '合成采购员' in mine_texts[1]
          and mine_cards.nth(0).locator('[data-testid=ck-staff-assistant]').inner_text().strip() == '我的助理'
          and mine_cards.nth(1).locator('[data-testid=ck-staff-assistant]').count() == 0, mine_texts)
    # #1107：在驾驶舱里直接和自己的助理对话。只有助理那张卡有按钮，点开读的是它的席位会话
    session_reads = []
    def on_session(r):
        session_reads.append(parse_qs(urlparse(r.request.url).query))
        r.fulfill(**json_body({'ok': True, 'from': 0, 'to': 1, 'total': 1, 'stale': False, 'entries': [{'i': 0, 'role': 'assistant', 'text': '合成助理回话'}]}))
    ctx.route('**/api/teams/seat-session*', on_session)
    check('#1107 「和它对话」只在本人助理那张卡上，没点之前不读会话',
          mine_cards.nth(0).locator('[data-testid=ck-staff-talk]').count() == 1
          and pg.get_by_test_id('ck-staff-talk').count() == 1 and not session_reads, session_reads)
    here = pg.url
    pg.get_by_test_id('ck-staff-talk').click(timeout=3000) if pg.get_by_test_id('ck-staff-talk').count() else None
    try:
        pg.get_by_test_id('seat-session-entry').first.wait_for(timeout=5000)
        shown = pg.get_by_test_id('seat-session-panel').inner_text()
    except Exception as e:
        shown = str(e)[:120]
    want = {'host': ['0a1b2c3d'], 'team': ['zone/canvas/team-b'], 'seat': ['zone/0e0e0e0e'], 'seat_id': ['s-4']}
    check('#1107 点开是这个助理的席位会话（定位四项对得上），人还在驾驶舱',
          '合成助理回话' in shown and len(session_reads) >= 1 and all(session_reads[0].get(k) == v for k, v in want.items()) and pg.url == here,
          (shown, session_reads[:1], pg.url))
    ctx.close()
    # 节点上还没有这个席位的会话：点开写明「暂无会话」，不让人去刷新团队页
    ctx, pg = open_staff(b, asst_emp, None, [])
    ctx.route('**/api/teams/seat-session*', lambda r: r.fulfill(status=404, content_type='application/json', body=json.dumps({'ok': False, 'code': 'seat_session_no_session', 'error': '节点上现在没有这个席位的会话'})))
    pg.get_by_test_id('ck-staff-talk').click()
    try:
        pg.get_by_test_id('seat-session-read-error').wait_for(timeout=5000)
        said = pg.get_by_test_id('seat-session-read-error').inner_text()
    except Exception as e:
        said = str(e)[:120]
    check('#1107 节点上没有会话时写明「暂无会话」', '暂无会话' in said and '团队页' not in said, said)
    ctx.close()
    # 本机开关打开时走 DSH 对话界面
    ctx, pg = open_staff(b, asst_emp, None, [])
    ctx.route('**/api/teams/seat-session*', on_session)
    pg.evaluate("() => localStorage.setItem('wm.conversation.dsh', '1')")
    if pg.get_by_test_id('ck-staff-talk').count(): pg.get_by_test_id('ck-staff-talk').click()
    try:
        pg.get_by_test_id('conversation-host').wait_for(timeout=5000); dsh = True
    except Exception:
        dsh = False
    check('#1107 开了对话界面开关时，从驾驶舱打开的也是那个界面', dsh and pg.get_by_test_id('seat-session-panel').count() == 0)
    ctx.close()
    asst_lead_teams = {'can': {}, 'departments': [{'id': 'd-synthetic', 'name': '合成部', 'lead': None, 'teams': [
        {'host': '0a1b2c3d', 'team': 'zone/canvas/team-a', 'name': '合成一组', 'status': 'active', 'leads': [{'principal': 'person:synthetic-alpha', 'display_name': 'Synthetic alpha', 'source': 'explicit'}],
         'members': [
             {**member('zone/0a1b2c3d', '合成采购员', 's-1', 3), 'assistant': False},
             {**member('zone/11111111', '合成核价员', 's-2', 1), 'assistant': True},
         ]},
    ]}]}
    ctx, pg = open_staff(b, LEAD_MINE, asst_lead_teams, [])
    pg.wait_for_selector('[data-testid=ck-staff-led]')
    led_cards = pg.locator('[data-testid=ck-staff-led] [data-testid=ck-staff]')
    check('#1107 「我负责的团队」里他人的助理席位不显示「我的助理」徽标',
          led_cards.count() == 1 and '合成核价员' in led_cards.first.inner_text()
          and pg.locator('[data-testid=ck-staff-led] [data-testid=ck-staff-assistant]').count() == 0,
          led_cards.all_inner_texts())
    check('#1107 他人的助理、普通成员都没有「和它对话」', pg.get_by_test_id('ck-staff-talk').count() == 0)
    ctx.close(); b.close()
print(f'ai-staff-browser: {ok} passed / {fail} failed'); sys.exit(1 if fail else 0)
