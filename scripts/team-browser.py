"""「团队」页（规范 14；骨架照原型 3fbfd0b 的 #/team）浏览器回归；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
团队的读接口（GET /api/teams）用合成的应答（经 page.route 截下：名册要节点报上来，实例里造不出）；人用实例真的；部门已清退（属主 2026-12-21），实例里没有部门。
认领、指定负责人两个写请求也截下，核对发了什么。
  · 没登录：说请先登录，不弹口令框；
  · 认领只挂领域（部门随清退不再能选，属主 2026-12-21）：还没有领域时指去「领域」页；有领域时选领域、一并指定负责人；
  · 待认领的团队：只有管理员的视图里有；挂到部门，发对了请求；
  · 关系确认制（#638）：口令管理员（系统管理员，不是管理层）认领只记成提议（202）——页面说「已提出，等〈谁〉确认」、那张卡标「待确认」，
    不进入已认领列表；管理层确认后才显示团队卡片；
  · 认领按钮照 can：系统管理员只能提议，按钮写「提议认领」；选了负责人又只是提议时，提示补一句负责人等认领确认后再指定；
  · 待确认的关系（GET /api/relations/proposals，截下来换成合成的）：等你确认、你提的、别的三组，按钮照 can_approve / can_reject，
    自己提的写「撤回」、不出确认；确认、撤回发对了请求，办完卡片没了，并广播「等你拍板」刷新；
  · 认领之后：按团队展示，团队头卡写状态、负责人、总工、成员数和在办；成员卡写在办几件、分配给谁或团队公用；
  · 成员分配（规范 14 第二节）：团队上 can_assign 为真时（负责人、管理层），团队公用的成员出「分配给…」，已分配的出「改派」「收回」；
    总工没有；选人只从 assignable 里选，改派时不列现在的人；分配、改派（一步：POST /api/teams/reassign，不再先收回）、收回发对了请求，卡片原地更新、不闪骨架；
    被拒时写服务端的说法、卡片不变（改派被拒也不变：不会停在团队公用）；回 202 时照提议说；
    选人和收回的确认在弹窗里，收回照实写后果；办成了是轻提示（antd message），202 是提示色；
    can_assign 不是真（系统管理员、普通员工）：一个按钮都没有；系统管理员的头卡上写一句分配归谁；
    名册停不停推只照服务端的 roster_stale，停了多久照 roster_stale_for_minutes：停推的标「名册过期」（不同时写「正常」），待认领的卡上也写；
    收到时刻再旧、服务端说没停推就标「正常」；
    节点已经不报的团队（停推、不在名册），管理员的卡上有「移除」：先确认，发 POST /api/teams/release，卡片离开；还在报的、普通员工都没有；
    部门清退（属主 2026-12-21）后：老应答就算带着部门负责人待放行（grant=missing、lead_pending_grant）也不显示，负责人只列有效的，领域负责人标出领域；
    看的人由截下的 /api/auth/me 给，左下角不是「未登录」。
    环境变量 TEAM_SHOTS 指一个目录时，存 1440 截图（分配前、选人弹窗、分配后、收回确认、普通员工只读）；
  · 不是管理员的视图（应答里没有待认领这一栏）：没有待认领。"""
import json, os, subprocess, sys, time, urllib.request
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import expect, sync_playwright, TimeoutError as PWTimeout
# 设计令牌的现值（web/src/design-tokens.ts，由 DESIGN.md 生成）：断言按它比，配色调整（如 1.1.0 跟模板）不用回头改测试
import re as _re, json as _json
DESIGN_COLORS = _json.loads(_re.search(r'export const DESIGN_TOKENS = (\{.*\n\}) as const;', open('web/src/design-tokens.ts', encoding='utf-8').read(), _re.S).group(1))['colors']
_rgb = lambda h: 'rgb(%d, %d, %d)' % tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))
cfg = json.load(open(sys.argv[1]))
M, TOK = cfg['base'], cfg['token']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

SETTLED = """(sel) => { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect();
  const host = e.closest('.ant-popover, .ant-dropdown'); if (!host || r.width === 0 || r.height === 0) return false;
  return ![...host.classList].some(c => /-(appear|enter|leave)(-|$)/.test(c)) && !host.classList.contains('ant-popover-hidden') && !host.classList.contains('ant-dropdown-hidden'); }"""
def settled(pg, sel, timeout=10000): pg.wait_for_function(SETTLED, arg=sel, timeout=timeout)
# 研究 10.2 R3（属主 12-20「按你建议」）：设助理、分配、改派、收回收进每行末尾的「更多」；菜单关上就从页面上拿掉（destroyOnHidden）
OPEN_MENU = '.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu'
def more_of(pg, row):
    """打开这一行的「更多」，等菜单停稳，返回菜单。先等上一张菜单收完、从页面上拿掉（点过菜单项后它还在收起的动画里）"""
    pg.wait_for_function("() => !document.querySelector('.ant-dropdown .ant-dropdown-menu')", timeout=5000)
    row.get_by_test_id('team-member-more').click()
    pg.locator(OPEN_MENU).wait_for(); settled(pg, OPEN_MENU)
    return pg.locator(OPEN_MENU)
def close_more(pg, row):
    """关上「更多」：再点一下按钮"""
    row.get_by_test_id('team-member-more').click()
    pg.wait_for_function("() => !document.querySelector('.ant-dropdown .ant-dropdown-menu')", timeout=5000)
MENU_ITEMS = """els => Object.fromEntries(els.map((li) => { const t = li.querySelector('[data-testid]');
  return [t ? t.dataset.testid : '', { text: (t ? t.innerText : '').trim(), disabled: li.classList.contains('ant-dropdown-menu-item-disabled'),
    danger: li.classList.contains('ant-dropdown-menu-item-danger') }]; }))"""
def menu_of(pg, row):
    """这一行「更多」里有哪几项：{testid: {text, disabled, danger}}；这一行没有「更多」就是空的。看完关上"""
    if row.get_by_test_id('team-member-more').count() == 0: return {}
    m = more_of(pg, row)
    items = m.locator('li.ant-dropdown-menu-item').evaluate_all(MENU_ITEMS)
    close_more(pg, row)
    return items
def until_menu(pg, row, testid, want=None, gone=False, timeout=10000):
    """等这一行「更多」里出现这一项（want 是对它的额外要求），或者 gone 时等它不在"""
    end = time.time() + timeout / 1000
    while True:
        it = menu_of(pg, row).get(testid)
        if (it is None) if gone else (it is not None and (want is None or want(it))): return True
        if time.time() > end: return False
        pg.wait_for_timeout(250)
def set_token(pg):
    pg.locator('[data-testid=wm-me]').click()
    pg.locator('[data-testid=wm-me][aria-expanded=true]').wait_for(); settled(pg, '.wm-me-pop')
    pg.locator('.wm-me-pop button', has_text='口令').click()
    pg.locator('.ant-popover input[type=password]').last.wait_for(); settled(pg, '.ant-popover input[type=password]')
    pg.locator('.ant-popover input[type=password]').last.fill(TOK)
    pg.locator('.ant-popover button', has_text='保').last.click()
    pg.wait_for_selector('[data-testid=nav-admin]', timeout=10000)
    pg.keyboard.press('Escape'); pg.mouse.click(800, 64)
    pg.wait_for_function("() => ![...document.querySelectorAll('.ant-popover')].some((e) => !e.classList.contains('ant-popover-hidden') && e.getBoundingClientRect().width > 0)", timeout=10000)  # 等口令那个弹层真收起，不靠固定时长
def pick(pg, testid, text):
    pg.locator(f'[data-testid={testid}]').first.click()
    pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option', has_text=text).first.click()

def seat(seat, name='', role='worker', online=True, active=0, to=None, queued=0):
    return {'seat': seat, 'seat_id': '', 'name': name, 'role': role, 'online': online, 'router': role == 'router', 'assigned_to': to, 'active_items': active, 'queued': queued}
HOST = 'a1b2c3d4'
ROUTER = seat('ops/a1b2c3d4', '合成总工', role='router', active=2)
UNCLAIMED = {'host': HOST, 'team': 'ops/canvas/合成运营', 'name': '合成运营', 'status': 'unclaimed', 'in_roster': True, 'department': None, 'leads': [], 'router': ROUTER,
             'members': [seat('ops/00000001', '小算', active=3), seat('ops/00000002', '小审')]}
# 名册收到的时刻：库里的写法（UTC、不带时区、中间空格）。默认是三分钟前（新的）；过期的另造三小时前的
def sql_time(ago): return (datetime.now(timezone.utc) - ago).strftime('%Y-%m-%d %H:%M:%S')
def claimed(dept_name):
    return {**UNCLAIMED, 'status': 'active', 'node_name': '合成节点', 'roster_received_at': sql_time(timedelta(minutes=3)), 'department': {'id': 'synthetic-ops', 'name': dept_name},
            'leads': [{'principal': 'user:jia', 'display_name': '甲经理', 'source': 'area', 'area': {'id': 'synthetic-ops', 'name': '合成运营部'}}, {'principal': 'user:yi', 'display_name': '乙主管', 'source': 'explicit'}],
            'members': [seat('ops/00000001', '小算', active=3, to={'principal': 'user:bing', 'display_name': '丙'}, queued=2), seat('ops/00000002', '小审', online=False)]}
# 口令管理员是系统管理员、不是管理层：认领、指定负责人只能提议（服务端的 can）
CAN_ADMIN = {'claim': False, 'propose_claim': True, 'release': True, 'add_lead': False, 'propose_lead': True, 'manage_leads': True}
CONFIRM_BY = '管理层或接收领域的负责人'
state = {'teams': {'can': CAN_ADMIN, 'departments': [], 'unclaimed': [UNCLAIMED]}}
posted = []
def fake(route, body, status=200): route.fulfill(status=status, content_type='application/json', body=json.dumps(body))
def on_teams(r): fake(r, state['teams'])
def on_write(r):
    posted.append((r.request.url.split('/api/teams/')[1], json.loads(r.request.post_data or '{}'))); fake(r, {'ok': True, 'changed': True})

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
    pg.goto(M + '/team'); pg.wait_for_selector('.wm-team-intro')
    pg.wait_for_selector('.ant-alert', timeout=10000)
    check('没登录：说请先登录；不弹口令框；没有建部门', pg.locator('.ant-alert', has_text='请先登录').count() == 1 and pg.locator('.ant-modal').count() == 0 and pg.locator('[data-testid=team-newdept-open]').count() == 0)
    check('顶栏标题是导航名「团队」', pg.locator('.wm-top-title').inner_text().strip() == '团队')

    pg.route('**/api/teams', on_teams)
    pg.route('**/api/teams/claim', on_write)
    pg.route('**/api/teams/leads', on_write)
    # 人（只有管理员读得到）：截下来换成一个合成的启用的人，指定负责人时有得选
    pg.route('**/api/principals', lambda r: fake(r, {'principals': [{'id': 'user:yi', 'kind': 'person', 'status': 'active', 'display_name': '乙主管'}]}))
    props = {'list': []}
    pg.route('**/api/relations/proposals', lambda r: fake(r, {'proposals': props['list']}))
    def on_prop(r):
        tail = r.request.url.split('/api/relations/proposals/')[1]
        pid, verb = int(tail.split('/')[0]), tail.split('/')[1]
        posted.append((verb, pid, json.loads(r.request.post_data or '{}')))
        if pid in props.get('resp', {}):  # 这一条照契约（#920）回指定的应答：状态码和应答体
            code, body = props['resp'][pid]
            if code < 300: props['list'] = [p for p in props['list'] if p['id'] != pid]
            return fake(r, {'proposal': {'id': pid, 'status': 'approved'}, **body} if code < 300 else body, code)
        props['list'] = [p for p in props['list'] if p['id'] != pid]
        fake(r, {'proposal': {'id': pid, 'status': 'approved' if verb == 'approve' else 'rejected'}})
    pg.route('**/api/relations/proposals/*/*', on_prop)
    # 领域（合成）：先给空的，验「还没有领域」；后面再给一个在用的领域走认领
    areas_state = {'list': []}
    pg.route('**/api/areas', lambda r: fake(r, {'areas': areas_state['list'], 'can': {'create': False, 'migrate': False, 'assign_lead': False}}))
    pg.goto(M + '/team'); pg.wait_for_selector('.wm-team-intro')
    set_token(pg)
    un = pg.locator('[data-testid=team-unclaimed]')
    un.locator('[data-testid=team-claim-noarea]').wait_for()
    check('管理员：页首可去领域，仍没有建部门入口；有待认领团队时不显示整体空态',
          pg.locator('.wm-team-intro a').get_attribute('href') == '/areas' and pg.locator('[data-testid=team-empty]').count() == 0
          and pg.locator('[data-testid=team-newdept-cta], [data-testid=team-newdept-open], [data-testid=team-newdept]').count() == 0)
    check('待认领的团队：还没有领域时指去「领域」页，没有认领按钮（部门随清退不再能选）', un.count() == 1 and '还没有领域可以认领' in un.inner_text()
          and un.locator('[data-testid=team-claim-noarea] a').get_attribute('href') == '/areas' and pg.locator('[data-testid=team-claim]').count() == 0, un.all_inner_texts())
    check('待认领卡：节点没有名字就不写「来自」这一项，节点标识、团队和席位句柄都不出现', '来自' not in un.inner_text() and not any(x in pg.locator('body').inner_text() for x in [HOST, 'ops/', '/canvas/']), un.inner_text())

    check('待认领卡：名册没停推不写，也没有「移除」（移除了几分钟后又会出现）', un.locator('[data-testid=team-roster-stale]').count() == 0 and pg.locator('[data-testid=team-remove-open]').count() == 0)
    # 待认领的团队也带名册停推（服务端给的）：卡上照写
    state['teams']['unclaimed'] = [{**UNCLAIMED, 'roster_stale': True, 'roster_stale_for_minutes': 3000}]
    pg.reload(); set_token(pg); pg.wait_for_selector('[data-testid=team-unclaimed] [data-testid=team-roster-stale]')  # 口令只在内存里，重载后再输一次
    check('待认领卡：名册停推（服务端说停了 3000 分钟）写「名册已 2 天没更新」', un.locator('[data-testid=team-roster-stale]').inner_text() == '名册已 2 天没更新', un.inner_text())
    # 团队在节点上拆了、节点不再报：管理员能移除。先确认；被拒照实写、卡片不变；办成了卡片离开
    release = {'code': 409, 'body': {'error': 'team_still_reported', 'message': '节点还在报这个团队：先在节点上把它拆掉，再来移除'}}
    released = []
    def on_release(r):
        released.append(json.loads(r.request.post_data or '{}'))
        if release['code'] < 300: state['teams']['unclaimed'] = []
        fake(r, release['body'], release['code'])
    pg.route('**/api/teams/release', on_release)
    un.locator('[data-testid=team-remove-open]').click(); form = pg.locator('[data-testid=team-remove-form]'); form.wait_for()
    modal = pg.locator('.ant-modal', has=form)
    check('移除：先确认，说清什么跟着结束、怎么回来，这时还没发请求', '移除「合成运营」？' in modal.inner_text() and '负责人和成员分配一起结束' in form.inner_text() and '回到待认领' in form.inner_text() and not released, modal.inner_text())
    pg.locator('[data-testid=team-remove-confirm]').click(); pg.locator('[data-testid=team-remove-err]').wait_for()
    check('移除被拒（节点又在报了）：弹窗里写服务端的说法，卡片还在', '节点还在报这个团队' in pg.locator('[data-testid=team-remove-err]').inner_text() and un.count() == 1)
    release.update({'code': 200, 'body': {'ok': True, 'leads_ended': 0, 'assignments_ended': 0}})
    pg.locator('[data-testid=team-remove-confirm]').click(); un.wait_for(state='detached')
    pg.locator('.ant-message', has_text='已移除「合成运营」').wait_for()
    check('移除：发对了请求，卡片离开，弹窗关上，用轻提示说已移除', released == [{'host': HOST, 'team': 'ops/canvas/合成运营', 'remove': True}] * 2 and pg.locator('[data-testid=team-remove-form]').count() == 0, released)
    state['teams']['unclaimed'] = [UNCLAIMED]
    pg.reload(); set_token(pg); un.locator('[data-testid=team-claim-noarea]').wait_for()

    # 有了一个在用的领域：出现认领表单，只有领域可选（没有部门的兼容认领），选领域前不能提交
    areas_state['list'] = [{'id': 'synthetic-ops', 'name': '合成运营部', 'status': 'active'}]
    pg.reload(); set_token(pg); pg.wait_for_selector('[data-testid=team-claim]')
    check('有领域后：出现认领表单，只有领域可选（没有部门的兼容认领），选领域前不能提交',
          pg.locator('[data-testid=team-empty]').count() == 0 and pg.locator('[data-testid=team-claim]').is_disabled()
          and pg.locator('[data-testid=team-claim-areas]').count() == 1 and pg.locator('[data-testid=team-claim-dept]').count() == 0)

    # 认领：挂到领域、一并指定负责人（多选框选完按 Esc 收起下拉，免得盖住后面的控件）
    pick(pg, 'team-claim-areas', '合成运营部'); pg.keyboard.press('Escape')
    check('选了领域才能认领', pg.locator('[data-testid=team-claim]').is_enabled())
    check('系统管理员只能提议：按钮写「提议认领」，不写「认领」', pg.locator('[data-testid=team-claim]').inner_text().replace(' ', '') == '提议认领', pg.locator('[data-testid=team-claim]').inner_text())
    pick(pg, 'team-claim-leads', '乙主管'); pg.keyboard.press('Escape')
    def on_claim(r):
        posted.append(('claim', json.loads(r.request.post_data or '{}')))
        pend = {'id': 1, 'principal': None, 'department': 'synthetic-ops', 'confirm_by_text': CONFIRM_BY}
        state['teams'] = {'can': CAN_ADMIN, 'departments': [], 'unclaimed': [{**UNCLAIMED, 'pending_claim': pend}]}
        fake(r, {'ok': True, 'proposed': True, 'proposal': {'id': 1, 'status': 'pending', 'confirm_by_text': CONFIRM_BY}}, 202)
    pg.unroute('**/api/teams/claim', on_write); pg.route('**/api/teams/claim', on_claim)
    pg.locator('[data-testid=team-claim]').click(); pg.wait_for_selector('[data-testid=team-notice]')
    check('认领发对了请求：团队的节点和名字、领域（只选一个就是主领域）、一并指定的负责人；不再发部门', posted and posted[0] == ('claim', {'host': HOST, 'team': 'ops/canvas/合成运营', 'areas': [{'id': 'synthetic-ops', 'primary': True}], 'leads': ['user:yi']}), posted)
    notice = pg.locator('[data-testid=team-notice]').inner_text()
    nbg = pg.locator('[data-testid=team-notice]').evaluate('e => getComputedStyle(e).backgroundColor')
    check('「已提出，等谁确认」的提示是浅底（和身份服务那条一样轻），带关闭，不是深灰的整条', nbg == _rgb(DESIGN_COLORS['info-bg']) and pg.locator('[data-testid=team-notice] .ant-alert-close-icon').count() == 1, nbg)
    pg.wait_for_selector('[data-testid=team-claim-pending]')
    check('系统管理员认领只是提议：说「已提出，等管理层或接收领域的负责人确认」，不说认领成功', f'已提出，等{CONFIRM_BY}确认' in notice and '成功' not in notice, notice)
    check('提议期间：卡上标「待确认」、写挂到哪个领域等谁确认，没有认领按钮；不进入已认领列表',
          pg.locator('[data-testid=team-claim-state]').inner_text().strip() == '待确认' and '合成运营部' in pg.locator('[data-testid=team-claim-pending]').inner_text()
          and pg.locator('[data-testid=team-claim]').count() == 0 and pg.locator('[data-testid=claimed-teams]').count() == 0, pg.locator('[data-testid=team-unclaimed]').inner_text())
    check('负责人随认领一起提，不另发指定负责人的请求', all(x[0] == 'claim' for x in posted), posted)

    # 管理层确认之后：应答中的团队移到已认领区域
    state['teams'] = {'can': CAN_ADMIN, 'departments': [{'id': 'synthetic-ops', 'name': '合成运营部', 'lead': {'principal': 'user:jia', 'display_name': '甲经理'}, 'teams': [claimed('合成运营部')]}], 'unclaimed': []}
    pg.reload(); pg.wait_for_selector('[data-testid=claimed-teams]')

    # 认领之后的样子
    cards = pg.locator('[data-testid=claimed-teams] [data-testid=team-team]')
    head = cards.locator('.wm-team-head').inner_text()
    # 负责人标签里会带领域名（甲经理是这个领域的负责人），去掉它再看分组标题
    listed = pg.locator('[data-testid=claimed-teams]').inner_text().replace('（领域「合成运营部」的负责人）', '')
    check('已认领列表直接呈现团队，旧部门名不再作为分组标题', cards.count() == 1 and '合成运营' in head and '合成运营部' not in listed, listed[:200])
    check('团队头卡：团队名、状态、负责人（领域负责人标出领域；部门清退后不再有「沿用原部门负责人」）、总工、成员数和在办（含总工）', all(s in head for s in ['合成运营', '正常', '甲经理（领域「合成运营部」的负责人）、乙主管', '总工：合成总工', '2 个成员 · 在办 5 件']) and '沿用原部门负责人' not in head, head)
    mems = pg.locator('[data-testid=team-member]')
    m1, m2 = mems.nth(0).inner_text(), mems.nth(1).inner_text()
    check('成员卡：名字（不带句柄）、在办几件、分配给谁 / 团队公用', mems.count() == 2 and m1.split('\n')[0].strip() == '小算' and '在办 3 件' in m1 and '分配给 丙' in m1 and '团队公用' in m2 and '手上没有在办的' in m2, [m1, m2])
    check('队列与在办分开；状态点说明宿主会话加载', '排队 2 件' in m1
          and mems.nth(0).locator('.wm-team-dot').get_attribute('title') == '会话已在宿主加载'
          and mems.nth(1).locator('.wm-team-dot').get_attribute('title') == '会话未在宿主加载', [m1, m2])
    check('总工单独一张卡，写「只对负责人」', '只对负责人' in pg.locator('[data-testid=team-router]').inner_text())
    check('名册是新的（三分钟前）：标「正常」，不写没更新', pg.locator('[data-testid=team-roster-stale]').count() == 0 and pg.locator('.wm-team-st', has_text='正常').count() == 1)
    check('系统管理员的视图（团队上 can_assign 为假）：头卡上写「成员分配由团队负责人或管理层做」', pg.locator('[data-testid=team-assign-by]').inner_text() == '成员分配由团队负责人或管理层做')
    check('在线、不在线用点区分', mems.nth(0).locator('.wm-team-dot.on').count() == 1 and mems.nth(1).locator('.wm-team-dot.on').count() == 0)
    check('待认领清空了就不显示这一块', pg.locator('.wm-team-unclaimed').count() == 0)
    check('整页不露代号：节点标识、团队和席位句柄都不出现', not any(x in pg.locator('body').inner_text() for x in [HOST, 'ops/', '/canvas/']), pg.locator('body').inner_text()[:300])
    check('系统管理员的视图里团队没给 can_assign（不代办）：没有分配、改派、收回；也没有工作方式、通过率、招 AI 员工', all(pg.locator('body').inner_text().count(s) == 0 for s in ['收回', '改派', '分配给…', '工作方式', '通过率', '招一个']))

    # 不是管理员的视图：应答里没有待认领这一栏
    # 待确认的关系：三组、按钮照服务端的字段；办完卡片没了、广播「等你拍板」刷新
    def P(i, kind, **more):
        base = {'id': i, 'kind': kind, 'status': 'pending', 'department_id': 'synthetic-ops', 'host': HOST, 'team': 'ops/canvas/合成运营', 'principal_id': 'user:yi',
                'proposed_by': 'admin-token', 'proposed_by_principal': None, 'proposed_at': 1_800_000_000_000, 'confirm_by_text': CONFIRM_BY,
                'can_approve': False, 'approve_denied': None, 'approve_denied_text': None, 'can_reject': False}
        base.update(more); return base
    props['list'] = [
        P(11, 'team-claim', can_approve=True, can_reject=True, proposed_by_name='丙'),
        P(12, 'team-lead', mine=True, can_reject=True, confirm_by_text='属主', approve_denied='proposer_cannot_confirm', approve_denied_text='提议的人不能自己确认，要另一位确认'),
        P(13, 'dept-lead', confirm_by_text='属主', approve_denied='owner_required', approve_denied_text='只有属主能放行', can_reject=True),
        # 自己提的、已经失效的（#645 的 outcome）：标「失效」、写原因、没有按钮
        P(14, 'team-claim', status='rejected', outcome='expired', outcome_reason='超过 14 天没人处理', mine=True, decided_by_name='系统', team_name='合成巡检', department_name='合成运营部'),
    ]
    pg.reload(); set_token(pg); pg.wait_for_selector('[data-testid=team-proposals-for-me]')
    pg.evaluate("window.__att = 0; window.addEventListener('wm-attention-changed', () => { window.__att++; })")
    fm, mi, ot = pg.locator('[data-testid=team-proposals-for-me]'), pg.locator('[data-testid=team-proposals-mine]'), pg.locator('[data-testid=team-proposals-others]')
    check('三组：等你确认 1、你提的 2（一条待确认、一条失效）、还在等别人确认 1', fm.locator('[data-testid=team-proposal]').count() == 1 and mi.locator('[data-testid=team-proposal]').count() == 2 and ot.locator('[data-testid=team-proposal]').count() == 1)
    ex = mi.locator('[data-testid=team-proposal]').nth(1)
    check('你提的里失效的那条：标「失效」（不叫驳回）、写原因、不写等谁确认、没有按钮', ex.locator('[data-testid=team-proposal-outcome]').inner_text().strip() == '失效' and '原因：超过 14 天没人处理' in ex.inner_text()
          and '等' not in ex.locator('.wm-team-head-meta').inner_text().replace('等你', '') and ex.locator('button').count() == 0 and '驳回' not in ex.inner_text(), ex.inner_text())
    t_fm = fm.inner_text()
    check('等你确认：写清楚是什么（团队挂到哪个部门）、谁提的、等谁确认；有「确认」「驳回」', '把「合成运营」挂到「合成运营部」' in t_fm and '丙 提的' in t_fm and f'等{CONFIRM_BY}确认' in t_fm
          and fm.locator('[data-testid=team-proposal-approve]').count() == 1 and fm.locator('[data-testid=team-proposal-reject]').inner_text().replace(' ', '') == '驳回', t_fm)
    check('你提的：写「你提的」，按钮是「撤回」，没有「确认」（自己不能确认自己的）', '你提的' in mi.inner_text() and mi.locator('[data-testid=team-proposal-approve]').count() == 0
          and mi.locator('[data-testid=team-proposal-reject]').inner_text().replace(' ', '') == '撤回' and '让 乙主管 做「合成运营」的负责人' in mi.inner_text(), mi.inner_text())
    check('别的：写服务端给的不能确认的说法，没有「确认」；管理员能驳回', '只有属主能放行' in ot.inner_text() and ot.locator('[data-testid=team-proposal-approve]').count() == 0
          and ot.locator('[data-testid=team-proposal-reject]').count() == 1 and '管理员 提的' in ot.inner_text(), ot.inner_text())
    check('两字按钮不自动插空格：「确认」「驳回」「撤回」', fm.locator('[data-testid=team-proposal-approve]').inner_text() == '确认' and fm.locator('[data-testid=team-proposal-reject]').inner_text() == '驳回' and mi.locator('[data-testid=team-proposal-reject]').inner_text() == '撤回',
          [fm.locator('[data-testid=team-proposal-approve]').inner_text(), mi.locator('[data-testid=team-proposal-reject]').inner_text()])
    check('提议卡上不露标识（团队句柄、节点标识、主体标识）', not any(x in pg.locator('.wm-team-props').first.inner_text() for x in [HOST, 'ops/', 'user:', 'admin-token']))
    n0 = len(posted)
    fm.locator('[data-testid=team-proposal-approve]').click(); pg.wait_for_function("document.querySelectorAll('[data-testid=team-proposals-for-me]').length === 0")
    check('团队认领的提议确认后：页面上不另出提示', pg.locator('[data-testid=team-notice]').count() == 0)
    check('确认发对了请求（这一条的 id），办完「等你确认」那一组没了，并广播「等你拍板」刷新', posted[n0][0] == 'approve' and posted[n0][1] == 11 and pg.evaluate('window.__att') >= 1, (posted[n0:], pg.evaluate('window.__att')))
    mi.locator('[data-testid=team-proposal-reject]').first.click()
    pg.locator('[data-testid=team-proposal-reason]').fill('  想错了  ')
    pg.locator('[data-testid=team-proposal-reject-confirm]').click(); pg.wait_for_function("document.querySelectorAll('[data-testid=team-proposals-mine] [data-testid=team-proposal]').length === 1")
    last = posted[-1]
    check('撤回发的是驳回这一条，带着去掉空白的理由；办完待确认的那条没了，失效的那条还在', last[0] == 'reject' and last[1] == 12 and last[2].get('reason') == '想错了' and pg.locator('[data-testid=team-proposals-mine] [data-testid=team-proposal]').count() == 1, last)
    props['list'] = []

    # ---------- 部门负责人的提议（部门清退，属主 2026-12-21）：谁都确认不了，服务端给 can_approve 假；老应答点了确认回 410 ----------
    MSG = '部门已清退，部门负责人提议不再受理：到「领域」页给对应的领域指定负责人'
    props['resp'] = {24: (410, {'error': 'dept_lead_retired', 'message': MSG})}
    props['list'] = [P(21, 'dept-lead', confirm_by_text='不再受理（部门已清退）', approve_denied='dept_lead_retired', approve_denied_text=MSG, can_approve=False, can_reject=True)]
    pg.reload(); set_token(pg); pg.wait_for_selector('[data-testid=team-proposal]')
    card = pg.locator('[data-testid=team-proposal]').first
    check('部门负责人的提议（部门已清退）：卡片上没有「确认」，只能驳回；写清不再受理',
          card.locator('[data-testid=team-proposal-approve]').count() == 0 and card.locator('[data-testid=team-proposal-reject]').count() == 1 and '不再受理' in card.inner_text(), card.inner_text())
    n0 = len(posted)
    props['list'] = [P(24, 'dept-lead', can_approve=True, can_reject=True)]
    pg.reload(); set_token(pg); pg.wait_for_selector('[data-testid=team-proposal-approve]')
    pg.locator('[data-testid=team-proposal-approve]').click(); pg.wait_for_selector('[data-testid=team-proposal-err]')
    err = pg.locator('[data-testid=team-proposal-err]')
    check('老应答还给了「确认」：点了回 410 dept_lead_retired，照服务端的说法提示、给去「领域」页的链接；卡片还在，页面上不另出提示',
          len(posted) > n0 and posted[n0][:2] == ('approve', 24)
          and MSG in err.inner_text() and err.locator('[data-testid=team-proposal-to-areas]').get_attribute('href') == '/areas' and pg.locator('[data-testid=team-proposal]').count() == 1
          and pg.locator('[data-testid=team-notice]').count() == 0, err.inner_text())
    props['list'] = []; props['resp'] = {}

    # ---------- 成员分配：负责人的视图（团队上 can_assign 为真，带 assignable） ----------
    SHOTS = os.environ.get('TEAM_SHOTS')
    def shot(name, settle=0):
        # 截图前等动画走完：只在真要截图时才等（#954 第 3 类），CI 不设 TEAM_SHOTS 就不等
        if SHOTS:
            if settle: pg.wait_for_timeout(settle)
            pg.screenshot(path=os.path.join(SHOTS, name), full_page=False)
    PEOPLE = [{'principal': 'user:bing', 'display_name': '丙'}, {'principal': 'user:ding', 'display_name': '丁'}, {'principal': 'user:wu', 'display_name': '戊'}]
    lead_team = {**claimed('合成运营部'), 'can_assign': True, 'assign_denied_text': None, 'assignable': PEOPLE,
                 'members': [seat('ops/00000001', '小算', active=3, to={'principal': 'user:bing', 'display_name': '丙'}), seat('ops/00000002', '小审', online=False)]}
    state['teams'] = {'departments': [{'id': 'synthetic-ops', 'name': '合成运营部', 'lead': {'principal': 'user:jia', 'display_name': '甲经理'}, 'teams': [lead_team]}]}
    assign = {'next': None}  # 下一次分配要回什么：None 照常 201；或者 (status, body)
    def member_of(seat_):
        return next(m for m in lead_team['members'] if m['seat'] == seat_)
    def on_assign(r):
        b_ = json.loads(r.request.post_data or '{}'); posted.append(('assign', b_))
        if assign['next']: st, body_ = assign['next']; assign['next'] = None; return fake(r, body_, st)
        who = next(x for x in PEOPLE if x['principal'] == b_['principal'])
        member_of(b_['seat'])['assigned_to'] = who; fake(r, {'ok': True, 'id': len(posted)}, 201)
    def on_unassign(r):
        b_ = json.loads(r.request.post_data or '{}'); posted.append(('unassign', b_))
        m_ = member_of(b_['seat']); had = m_['assigned_to'] is not None; m_['assigned_to'] = None
        fake(r, {'ok': True, 'removed': had})
    reassign = {'next': None}  # 下一次改派要回什么：None 照常 200；或者 (status, body)
    def on_reassign(r):
        b_ = json.loads(r.request.post_data or '{}'); posted.append(('reassign', b_))
        if reassign['next']: st, body_ = reassign['next']; reassign['next'] = None; return fake(r, body_, st)
        m_ = member_of(b_['seat']); was = m_['assigned_to']
        m_['assigned_to'] = next(x for x in PEOPLE if x['principal'] == b_['principal'])
        fake(r, {'ok': True, 'changed': True, 'id': len(posted), 'from': was['principal'] if was else None})
    pg.route('**/api/teams/assign', on_assign)
    pg.route('**/api/teams/unassign', on_unassign)
    pg.route('**/api/teams/reassign', on_reassign)
    # 看的人：负责人甲经理（/api/auth/me 截下来，左下角写他，不是「未登录」）
    def me(login, name): return {'gate': 'off', 'authenticated': True, 'via': 'session', 'login': login, 'principal': f'user:{login}', 'display_name': name, 'roles': []}
    who = {'me': me('jia', '甲经理')}
    pg.route('**/api/auth/me', lambda r: fake(r, who['me']))
    pg.reload(); pg.wait_for_selector('[data-testid=team-member]')
    card = lambda name: pg.locator('[data-testid=team-member]', has_text=name)
    modal = lambda: pg.locator('.ant-modal-wrap:not([style*="display: none"]) .ant-modal')
    def toast(text):
        pg.wait_for_function("(t) => [...document.querySelectorAll('.ant-message-notice')].some(e => e.innerText.includes(t))", arg=text)
        return pg.locator('.ant-message-notice', has_text=text).first
    def pick_in_modal(text):
        modal().locator('[data-testid=team-assign-to]').click()
        pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option', has_text=text).first.click()
    def modal_gone(): pg.wait_for_function("document.querySelectorAll('.ant-modal-wrap:not([style*=\"display: none\"]) .ant-modal').length === 0")
    # 用户卡写显示名（#655 起不写登录名）：截下的 /api/auth/me 里登录名 jia、显示名甲经理
    check('左下角是看的人（截下的 /api/auth/me），写显示名「甲经理」，不是「未登录」', pg.get_by_text('未登录', exact=True).count() == 0 and pg.locator('[data-testid=wm-me-name]').inner_text().strip() == '甲经理', pg.locator('[data-testid=wm-me-name]').inner_text())
    shot('team-lead-before-assign-1440.png')
    xs, xc = menu_of(pg, card('小审')), menu_of(pg, card('小算'))
    check('负责人：团队公用的成员「更多」里有「分配给…」，已分配的有「改派」「收回」（收回是危险色）；总工那行没有操作；负责人视图不写「分配由谁做」',
          'team-assign-open' in xs and 'team-reassign-open' not in xs
          and 'team-reassign-open' in xc and xc.get('team-unassign-open', {}).get('danger') is True and 'team-assign-open' not in xc
          and pg.locator('[data-testid=team-router] button').count() == 0 and pg.locator('[data-testid=team-assign-by]').count() == 0, (xs, xc))
    check('菜单里照写「改派」「收回」，不插空格', xc.get('team-reassign-open', {}).get('text') == '改派' and xc.get('team-unassign-open', {}).get('text') == '收回', xc)

    # 分配：弹窗里选人，只从 assignable 里选
    n0 = len(posted)
    more_of(pg, card('小审')).get_by_test_id('team-assign-open').click(); modal().wait_for()
    check('分配：弹窗标题写把谁分给谁；没选人之前不能点', '把「小审」分配给谁' in modal().inner_text() and modal().locator('[data-testid=team-assign-confirm]').is_disabled())
    modal().locator('[data-testid=team-assign-to]').click()
    opts = pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').all_inner_texts()
    check('分配：可选的人就是服务端给的 assignable（只写名字，不露标识）', sorted(opts) == sorted(['丙', '丁', '戊']), opts)
    pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option', has_text='丁').first.click()
    shot('team-lead-assign-modal-1440.png', 400)
    modal().locator('[data-testid=team-assign-confirm]').click(); modal_gone()
    pg.wait_for_function("[...document.querySelectorAll('[data-testid=team-member]')].some(e => e.innerText.includes('小审') && e.innerText.includes('分配给 丁'))")
    check('分配：发的是这个席位、分给丁；办完卡片当场写「分配给 丁」，按钮换成改派、收回', posted[n0:] == [('assign', {'host': HOST, 'team': 'ops/canvas/合成运营', 'seat': 'ops/00000002', 'seat_id': '', 'principal': 'user:ding'})]
          and 'team-reassign-open' in menu_of(pg, card('小审')), posted[n0:])
    t_ok = toast('「小审」已分配给 丁')
    check('分配：成功是轻提示（几秒自动消失的成功消息），不是页面上方的横幅', t_ok.locator('.ant-message-success').count() == 1 and pg.locator('[data-testid=team-notice]').count() == 0)
    check('分配：重读不闪骨架（团队卡片一直在）', pg.locator('.ant-skeleton').count() == 0 and pg.locator('[data-testid=claimed-teams]').count() == 1)

    # 改派：弹窗里写现在归谁，不列现在的人；一步办完（一个请求）
    n0 = len(posted)
    more_of(pg, card('小算')).get_by_test_id('team-reassign-open').click(); modal().wait_for()
    hint = modal().locator('[data-testid=team-reassign-hint]').inner_text()
    check('改派：弹窗写现在分给丙、改派一步办完、分给丙期间接手的事丙照样看得到；不再说先收回', '现在分给 丙' in hint and '一步办完' in hint and '丙 照样看得到' in hint and '先收回' not in modal().inner_text(), modal().inner_text())
    modal().locator('[data-testid=team-assign-to]').click()
    opts = pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').all_inner_texts()
    check('改派：不列现在归的那个人', sorted(opts) == sorted(['丁', '戊']), opts)
    pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option', has_text='戊').first.click()
    modal().locator('[data-testid=team-assign-confirm]').click(); modal_gone()
    pg.wait_for_function("[...document.querySelectorAll('[data-testid=team-member]')].some(e => e.innerText.includes('小算') && e.innerText.includes('分配给 戊'))")
    check('改派：只发一个改派请求（这个席位、分给戊），不发收回、分配；卡片当场写「分配给 戊」', posted[n0:] == [('reassign', {'host': HOST, 'team': 'ops/canvas/合成运营', 'seat': 'ops/00000001', 'seat_id': '', 'principal': 'user:wu'})], posted[n0:])
    toast('「小算」已改派给 戊')
    shot('team-lead-after-assign-1440.png', 300)

    # 在同一文档重读名单，覆盖目标保留和消失两种降权。
    original_teams = state['teams']
    pg.evaluate('window.__unassignDocument = true')
    def refresh_roster(body):
        state['teams'] = body
        with pg.expect_response('**/api/teams'):
            pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")

    for keep_target in (True, False):
        before = len(posted)
        more_of(pg, card('小算')).get_by_test_id('team-unassign-open').click()
        expect(pg.get_by_test_id('team-unassign-form')).to_be_visible()
        read_only = {**lead_team, 'can_assign': False}
        if not keep_target:
            read_only['members'] = [m for m in lead_team['members'] if m['name'] != '小算']
        refresh_roster({'departments': [{**original_teams['departments'][0], 'teams': [read_only]}]})
        expect(pg.get_by_test_id('team-unassign-form')).to_have_count(0)
        expect(card('小算')).to_have_count(1 if keep_target else 0)
        if keep_target: check('同页降权后「更多」里没有「收回」', 'team-unassign-open' not in menu_of(pg, card('小算')))
        check('同页降权关窗，目标保留=' + str(keep_target), len(posted) == before and pg.evaluate('window.__unassignDocument === true'))
        refresh_roster(original_teams)
        check('恢复分配权后「收回」回到「更多」里，目标保留=' + str(keep_target), until_menu(pg, card('小算'), 'team-unassign-open'))

    # 服务端把分配权降为只读（can_assign 为假）而列表仍读得到：关闭已打开的弹窗，撤掉分配、改派、收回入口。
    more_of(pg, card('小审')).locator('[data-testid=team-reassign-open], [data-testid=team-assign-open]').first.click()
    expect(modal()).to_be_visible()
    lead_team['can_assign'] = False
    lead_team['assign_denied_text'] = '只有团队负责人或管理层能分配成员'
    lead_team.pop('assignable', None)
    with pg.expect_response('**/api/teams'):
        pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    expect(pg.get_by_test_id('team-assign-form')).to_have_count(0)
    left = [k for nm in ('小审', '小算') for k in menu_of(pg, card(nm)) if k in ('team-assign-open', 'team-reassign-open', 'team-unassign-open')]
    check('降为只读：两行「更多」里都没有分配、改派、收回', left == [], left)
    expect(card('小审').locator('[data-testid=team-assigned]')).to_be_visible()
    check('同页降为只读后关闭分配弹窗并收回全部分配入口', pg.url == M + '/team')
    lead_team['can_assign'] = True; lead_team['assign_denied_text'] = None; lead_team['assignable'] = PEOPLE
    with pg.expect_response('**/api/teams'):
        pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    check('分配权回来：「收回」回到「更多」里', until_menu(pg, card('小审'), 'team-unassign-open'))

    # 收回：二次确认，照实写后果
    n0 = len(posted)
    more_of(pg, card('小审')).get_by_test_id('team-unassign-open').click(); modal().wait_for()
    body_ = modal().inner_text()
    check('收回：先弹确认，照实写变成团队公用、分给丁期间接手的事丁照样看得到、之后的不算丁的；还没发请求',
          '收回「小审」？' in body_ and '变成团队公用' in body_ and '丁 照样看得到' in body_ and '不再算 丁 的' in body_ and posted[n0:] == [], body_)
    shot('team-lead-unassign-confirm-1440.png', 400)
    modal().locator('button', has_text='算了').click(); modal_gone()
    check('收回：点「算了」什么都不发，归属不变', posted[n0:] == [] and '分配给 丁' in card('小审').inner_text())
    more_of(pg, card('小审')).get_by_test_id('team-unassign-open').click(); modal().wait_for()
    modal().locator('[data-testid=team-unassign-confirm]').click(); modal_gone()
    pg.wait_for_function("[...document.querySelectorAll('[data-testid=team-member]')].some(e => e.innerText.includes('小审') && e.innerText.includes('团队公用'))")
    check('收回：确认之后发的是这个席位；卡片当场写「团队公用」，按钮回到「分配给…」', posted[n0:] == [('unassign', {'host': HOST, 'team': 'ops/canvas/合成运营', 'seat': 'ops/00000002', 'seat_id': ''})]
          and 'team-assign-open' in menu_of(pg, card('小审')), posted[n0:])

    # 被拒：弹窗里写服务端的说法，卡片不变
    assign['next'] = (409, {'error': 'seat_assigned', 'message': '这个成员已经分给 丙，先收回再分'})
    more_of(pg, card('小审')).get_by_test_id('team-assign-open').click(); modal().wait_for(); pick_in_modal('丙')
    modal().locator('[data-testid=team-assign-confirm]').click(); modal().locator('[data-testid=team-assign-err]').wait_for()
    check('分配被拒：弹窗里写服务端的说法，归属不变', '先收回再分' in modal().locator('[data-testid=team-assign-err]').inner_text() and '团队公用' in card('小审').locator('[data-testid=team-assigned]').inner_text())
    modal().locator('button', has_text='算了').click(); modal_gone()

    # 回 202（分配只是提议）：照提议说，不当成已生效
    assign['next'] = (202, {'ok': True, 'proposed': True, 'proposal': {'id': 77, 'status': 'pending', 'confirm_by_text': '管理层'}})
    more_of(pg, card('小审')).get_by_test_id('team-assign-open').click(); modal().wait_for(); pick_in_modal('丙')
    modal().locator('[data-testid=team-assign-confirm]').click(); modal_gone()
    t_info = toast('等管理层确认')
    check('分配回 202：提示「已提出，等管理层确认」（提示色，不是成功），卡片仍是团队公用', '「小审」分配给 丙：已提出，等管理层确认' in t_info.inner_text() and t_info.locator('.ant-message-info').count() == 1 and '团队公用' in card('小审').locator('[data-testid=team-assigned]').inner_text())

    # 改派被拒：弹窗里写服务端的说法；一步办完的接口不会停在团队公用，卡片仍写原来的人
    # 前面收回「小审」的轻提示（「已收回」，3 秒）可能还在：等它消失，下面只数这次操作之后出现的
    pg.wait_for_function("![...document.querySelectorAll('.ant-message-notice')].some(e => e.innerText.includes('已收回'))", timeout=10000)
    n0 = len(posted)
    reassign['next'] = (422, {'error': 'assignee_not_person', 'message': '只分给启用的人，user:ding 不是'})
    more_of(pg, card('小算')).get_by_test_id('team-reassign-open').click(); modal().wait_for(); pick_in_modal('丁')
    modal().locator('[data-testid=team-assign-confirm]').click(); modal().locator('[data-testid=team-assign-err]').wait_for()
    pg.wait_for_timeout(400)  # 若页面误发了提示，给它出现的时间
    rej = {'err': modal().locator('[data-testid=team-assign-err]').inner_text(), 'card': card('小算').locator('[data-testid=team-assigned]').inner_text(),
           'notices': pg.locator('.ant-message-notice').all_inner_texts(), 'posted': posted[n0:]}
    check('改派被拒：弹窗里写服务端的说法；只发了改派、没发收回；归属不变（仍分配给 戊），没有「已收回」的提示',
          '只分给启用的人' in rej['err'] and [x[0] for x in rej['posted']] == ['reassign'] and '分配给 戊' in rej['card']
          and not any('已收回' in t for t in rej['notices']), rej)
    modal().locator('button', has_text='算了').click(); modal_gone()

    # 普通员工（can_assign 不是真）：只读
    who['me'] = me('geng', '庚')
    state['teams'] = {'departments': [{'id': 'synthetic-ops', 'name': '合成运营部', 'lead': {'principal': 'user:jia', 'display_name': '甲经理'},
        'teams': [{**lead_team, 'can_assign': False, 'assign_denied_text': '只有这个团队的负责人或管理层能分配、收回成员', 'assignable': PEOPLE}]}]}
    pg.reload(); pg.wait_for_selector('[data-testid=team-member]')
    check('页面结构里不挂席位句柄（属性里也没有）', 'ops/0000' not in pg.content(), [a for a in pg.content().split('"') if 'ops/0000' in a][:3])
    check('普通员工（can_assign 不是真）：成员卡上一个分配、改派、收回都没有（服务端多给了 assignable 也不出）；不是管理员也不写「分配由谁做」',
          pg.locator('[data-testid=team-member-more]').count() == 0 and pg.locator('[data-testid=team-member] button').count() == 0 and pg.locator('[data-testid=team-assign-by]').count() == 0)
    shot('team-member-readonly-1440.png')

    # 名册停推：只照服务端的 roster_stale；停了多久照 roster_stale_for_minutes（收到时刻故意写成三分钟前，看页面不自己算）
    t0 = state['teams']['departments'][0]['teams'][0]
    t0.update({'roster_received_at': sql_time(timedelta(minutes=3)), 'roster_stale': True, 'roster_stale_for_minutes': 185})
    pg.reload(); pg.wait_for_selector('[data-testid=team-roster-stale]')
    check('名册停推（服务端说停了 185 分钟）：头卡写「名册已 3 小时没更新」，状态标「名册过期」，不写「正常」；普通员工没有「移除」',
          pg.locator('[data-testid=team-roster-stale]').inner_text() == '名册已 3 小时没更新' and pg.locator('.wm-team-st', has_text='名册过期').count() == 1 and pg.locator('.wm-team-st', has_text='正常').count() == 0 and pg.locator('[data-testid=team-remove-open]').count() == 0,
          pg.locator('[data-testid=team-team] .wm-team-head').inner_text())
    # 服务端说没停推：收到时刻再旧（三天前）也标「正常」，页面不按阈值自己算
    t0.update({'roster_received_at': sql_time(timedelta(days=3)), 'roster_stale': False, 'roster_stale_for_minutes': None})
    pg.reload(); pg.wait_for_selector('[data-testid=team-member]')
    check('服务端说没停推：收到时刻三天前也标「正常」、不写没更新', pg.locator('[data-testid=team-roster-stale]').count() == 0 and pg.locator('.wm-team-st', has_text='正常').count() == 1)
    del t0['roster_stale']; del t0['roster_stale_for_minutes']

    # 部门清退（属主 2026-12-21）：老应答就算还带着部门负责人待放行（分组的 lead、团队的 lead_pending_grant），页面也不再显示
    state['teams']['departments'][0]['lead'] = {'principal': 'user:jia', 'display_name': '甲经理', 'grant': 'missing'}
    t0.update({'leads': [{'principal': 'user:yi', 'display_name': '乙主管', 'source': 'explicit'}], 'lead_pending_grant': {'principal': 'user:jia', 'display_name': '甲经理'}})
    pg.reload(); pg.wait_for_selector('[data-testid=team-member]')
    head = pg.locator('[data-testid=team-team] .wm-team-head').inner_text()
    check('部门清退后：老应答带着部门负责人待放行也不显示，团队头只列有效负责人',
          '负责人：乙主管' in head and '待属主放行权限' not in pg.locator('body').inner_text() and pg.locator('[data-testid=team-lead-pending-grant]').count() == 0, head)
    del state['teams']['departments'][0]['lead']
    t0.pop('lead_pending_grant', None); t0.update({'leads': claimed('合成运营部')['leads']})
    pg.reload(); pg.wait_for_selector('[data-testid=team-member]')
    head = pg.locator('[data-testid=team-team] .wm-team-head').inner_text()
    check('团队卡片列出两位有效负责人（领域负责人标出领域）', '甲经理（领域「合成运营部」的负责人）、乙主管' in head, head)
    pg.unroute('**/api/auth/me')

    state['teams'] = {'departments': state['teams']['departments']}
    pg.reload(); pg.wait_for_selector('[data-testid=claimed-teams]')
    check('不是管理员的视图：没有待认领', pg.locator('[data-testid=team-newdept-open]').count() == 0 and pg.locator('.wm-team-unclaimed').count() == 0)
    state['teams'] = {'departments': []}
    pg.reload(); pg.wait_for_selector('[data-testid=team-empty]')
    check('没有可见团队时显示整体空态', pg.locator('[data-testid=team-empty]').inner_text() == '还没有你能看到的团队。')
    # 独立的同源业务会话夹具：沿正常团队页入口点击，核对每一条 API 调用。
    session_team = claimed('合成运营部')
    session_team['members'][0]['seat_id'] = 'synthetic-seat'
    session_key = {k: session_team[k] for k in ('host', 'team')}
    seat_key = dict(session_key, seat='ops/00000001', seat_id='synthetic-seat')
    state['teams'] = {'departments': [{'id': 'synthetic-ops', 'name': '合成运营部', 'teams': [session_team]}]}
    mine = {'principal': 'user:bing', 'teams': [], 'members': [seat_key]}
    requests = []
    session_state = {'mode': 'ready'}
    pg.route('**/api/teams/mine', lambda r: fake(r, mine))

    def on_session(r):
        assert 'x-admin-token' not in r.request.headers and 'authorization' not in r.request.headers
        if r.request.method == 'POST':
            payload = r.request.post_data_json
            requests.append(('write', payload))
            if session_state['mode'] == 'lost':
                return r.abort()
            if session_state['mode'] == 'denied':
                return fake(r, {'ok': False, 'code': 'node_refused', 'error': '节点没有批准本次操作'}, 403)
            if session_state['mode'] == 'unheard' and payload.get('own'):
                return fake(r, {'ok': False, 'code': 'owner_voice_refused', 'error': '合成：这句没有发出去'}, 409)
            action = payload['action']
            return fake(r, {'ok': True, 'stopped': True} if action == 'stop' else {'ok': True, 'delivered': {'steer': 'steered', 'queue': 'queued'}[action]})
        query = parse_qs(urlparse(r.request.url).query)
        requests.append(('read', query))
        if session_state['mode'] == 'hold':
            session_state['held'] = r
            return None
        if session_state['mode'] == 'off':
            return fake(r, {'ok': False, 'code': 'outbound_off', 'error': '对外已断开'}, 503)
        log = [*session_state.get('older', []), ('user', '合成旧消息'), ('assistant', '<b>合成最新消息</b>')] + [('user', t) for t in [session_state.get('echo')] if t]
        # 带 before 给的是这一条之前的全部；不带就给除了最早那一条以外的，写明从哪接着往前翻
        to = int(query['before'][0]) if 'before' in query else len(log)
        start = 0 if 'before' in query else 1
        return fake(r, {'ok': True, **({'next': start} if start else {}), **({'voice': session_state['voice']} if 'voice' in session_state else {}), 'events': [{'type': log[i][0] + '/message', 'seq': i, 'content': [{'type': 'text', 'text': log[i][1]}], **({'from': 'user'} if log[i][0] == 'user' else {})} for i in range(start, to)]})

    pg.route('**/api/teams/seat-session*', on_session)
    pg.reload()
    entrance = pg.get_by_test_id('team-seat-session-open')
    expect(entrance).to_have_count(1)
    check('席位会话入口仅在分配本人那一张卡，未点击不读会话', requests == [] and pg.get_by_test_id('team-member').first.locator('[data-testid=team-seat-session-open]').count() == 1)
    entrance.click()
    panel = pg.get_by_test_id('seat-session-panel')
    latest = panel.get_by_test_id('seat-session-entry')
    expect(latest).to_contain_text('<b>合成最新消息</b>')
    check('会话内容按纯文本呈现，读取原席位键和最新页', latest.locator('b').count() == 0 and requests[-1] == ('read', {**{k: [v] for k, v in seat_key.items()}, 'limit': ['20'], 'chars': ['4000']}))
    panel.get_by_role('button', name='更早').click()
    expect(latest).to_contain_text('合成旧消息')
    check('席位会话往前翻，从服务端给的地方接着读；翻到头了「更早」就按不动', requests[-1][1]['before'] == ['1'] and panel.get_by_test_id('seat-session-range').inner_text() == '更早的 1 句' and panel.get_by_role('button', name='更早').is_disabled())
    panel.get_by_role('button', name='较新一页').click()
    expect(latest).to_contain_text('合成最新消息')
    check('较新一页回到最新，切换时没有写请求', 'before' not in requests[-1][1] and all(k == 'read' for k, _ in requests))

    entry_text = panel.get_by_role('textbox', name='发给席位的内容')
    for label, value, feedback in [('发给当前轮', '合成当前轮输入', '已发给当前轮'), ('加入队列', '合成队列输入', '已加入队列')]:
        entry_text.fill(value)
        panel.get_by_role('button', name=label).click()
        expect(panel.get_by_test_id('seat-session-action-result')).to_contain_text(feedback)
        expect(entry_text).to_have_value('')
    panel.get_by_role('button', name='停止当前轮').click()
    check('停止席位会话需要明确确认', len([1 for k, _ in requests if k == 'write']) == 2)
    pg.get_by_role('button', name='停止', exact=True).click()
    expect(panel.get_by_test_id('seat-session-action-result')).to_contain_text('队列保留')
    writes = [v for k, v in requests if k == 'write']
    check('每次仅发一次写请求，ID 各不相同，停止不附正文', [v['action'] for v in writes] == ['steer', 'queue', 'stop']
          and len({v['request_id'] for v in writes}) == 3 and [v.get('text') for v in writes] == ['合成当前轮输入', '合成队列输入', None]
          and all(all(v[k] == val for k, val in seat_key.items()) for v in writes))

    # 他本人的话：和会话页一处的规矩。看的人不是属主时，服务端不说这台认不认
    proxy, queue, outcome = panel.get_by_test_id('seat-session-proxy'), panel.get_by_role('button', name='加入队列'), panel.get_by_test_id('seat-session-action-result')
    check('看的人不是属主：不标本人，也不提代办', all('own' not in v for v in writes) and proxy.count() == 0)
    session_state.update(voice=True, echo='[来源：属主授权的运维 CLI · WorkBench Market seat sessions · 合成属主 · queue]\n合成代办的话')
    panel.get_by_role('button', name='刷新最新').click(); expect(latest.last).to_contain_text('合成代办的话')
    check('抽屉里每句也写明谁说的，来历那行不混进正文', [t.split('\n') for t in latest.all_inner_texts()] == [['席位', '<b>合成最新消息</b>'], ['合成属主（代办）', '合成代办的话']], str(latest.all_inner_texts()))
    entry_text.fill('合成本人的话'); queue.click(); expect(outcome).to_contain_text('已加入队列'); own = requests[-1][1]
    check('那台认的：他亲手发的标成本人，带着浏览器的时区', own.get('own') is True and own.get('time_zone') == pg.evaluate('Intl.DateTimeFormat().resolvedOptions().timeZone') and proxy.count() == 0, str(own))
    session_state['mode'] = 'unheard'; entry_text.fill('合成第二句'); queue.click(); expect(outcome).to_contain_text('合成：这句没有发出去')
    check('那台不认了：写明这句没发，字还在，会话还看得到，跟着写明这台当代办', entry_text.input_value() == '合成第二句' and latest.count() == 2 and '当成代办' in ''.join(proxy.all_inner_texts()))
    queue.click(); expect(outcome).to_contain_text('已加入队列')
    check('再发一次就按代办发', requests[-1][1]['text'] == '合成第二句' and 'own' not in requests[-1][1], str(requests[-1]))
    session_state.pop('voice'); session_state.pop('echo'); n_writes = len([1 for k, _ in requests if k == 'write'])

    session_state['mode'] = 'denied'
    entry_text.fill('合成被拒内容')
    panel.get_by_role('button', name='加入队列').click()
    expect(panel.get_by_test_id('seat-session-action-result')).to_contain_text('节点没有批准本次操作')
    check('节点拒绝后不重复发送，正文已清出，保留未发送输入', len([1 for k, _ in requests if k == 'write']) == n_writes + 1
          and latest.count() == 0 and entry_text.input_value() == '合成被拒内容' and entry_text.is_disabled())
    pg.keyboard.press('Escape')
    expect(panel).to_have_count(0)
    session_state['mode'] = 'off'
    entrance.click()
    expect(panel.get_by_test_id('seat-session-read-error')).to_contain_text('对外已断开')
    check('预发对外关闭时显示明确原因且不提供可用写操作', panel.get_by_role('button', name='停止当前轮').is_disabled() and entry_text.is_disabled())
    pg.locator('.ant-drawer-close').click()
    expect(panel).to_have_count(0)

    # #1107 D2 第一片：本机开关打开时席位会话走 DSH 装载链。上面整段是开关缺省关时的行为
    session_state['mode'] = 'ready'
    # 前面再垫两问两答：最新一页里就有完整的一轮，打开不用再往前补
    session_state['older'] = [('user', '合成最早一问'), ('assistant', '合成早先一答'), ('user', '合成第二问'), ('assistant', '合成第二答')]
    page_errors = []
    on_page_error = lambda e: page_errors.append(str(e))
    # 「Failed to load resource」是夹具里没拦的接口回 401 的网络日志，和装载无关
    on_console = lambda m: page_errors.append(m.text) if m.type == 'error' and not m.text.startswith('Failed to load resource') else None
    pg.on('pageerror', on_page_error)
    pg.on('console', on_console)
    pg.evaluate("localStorage.setItem('wm.conversation.dsh', '1')")
    pg.reload()
    expect(entrance).to_have_count(1)
    before_requests = len(requests)
    host = pg.get_by_test_id('conversation-host')
    problem = pg.get_by_test_id('conversation-problem')
    messages = host.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]')
    for round_ in ('第一次', '关掉再开'):
        before_requests = len(requests)
        entrance.click()
        expect(messages.or_(problem).first).to_be_visible(timeout=20000)
        check(f'D2 开关打开·{round_}：DSH 对话组件画出席位的最新消息和问它的那句（按纯文本），自研抽屉内容不出现',
              problem.count() == 0 and messages.count() == 3 and '合成旧消息' in messages.nth(1).inner_text() and '<b>合成最新消息</b>' in messages.last.inner_text() and messages.locator('b').count() == 0
              and host.get_by_test_id('conversation-seat').get_attribute('data-seat-id') == 'synthetic-seat' and panel.count() == 0,
              problem.inner_text() if problem.count() else '')
        check(f'D2 开关打开·{round_}：打开只读一次最新页，用的是同一个席位键',
              requests[before_requests:] == [('read', {**{k: [v] for k, v in seat_key.items()}, 'limit': ['100'], 'chars': ['4000']})], str(requests[before_requests:]))
        if round_ == '第一次':
            host.locator('[data-chat-history] button').click()
            expect(messages).to_have_count(6)
            check('D2 读更早：从服务端给的地方接着读，接在前面', requests[-1][1].get('before') == ['1'] and '合成最早一问' in messages.first.inner_text())
            look = host.evaluate("""(h) => {
              const css = (s) => { const e = h.querySelector(s); return e ? getComputedStyle(e) : null; };
              const bg = (s) => css(s)?.backgroundColor;
              return { border: parseFloat(css('[data-composer-card]')?.borderTopWidth || '0'),
                add: css('button[aria-label="添加文件或调用指令"]')?.display ?? 'none', apart: bg('[data-chat-flow-kind=user] [data-message-bubble]') !== bg('[data-chat-flow-kind=assistant-step]'),
                button: parseFloat(css('[data-testid=seat-conversation-refresh]')?.borderTopLeftRadius || '0') };
            }""")
            check('D2 样式：输入框有边框，按钮和市场一个样子', look['border'] >= 1 and look['button'] >= 4, str(look))
            check('D2 样式：自己说的和席位说的分得开', look['apart'], str(look))
            check('D2 样式：用不了的「添加文件」不显示', look['add'] == 'none', str(look))
            size = pg.viewport_size
            pg.set_viewport_size({'width': 375, 'height': 812}); pg.wait_for_timeout(400)
            send = host.get_by_role('button', name='发送消息').bounding_box()
            spill = host.evaluate("(h) => h.scrollWidth - h.clientWidth")
            check('D2 手机宽度：不横向撑开，发送按钮在屏幕里', spill <= 0 and send is not None and send['x'] >= 0 and send['x'] + send['width'] <= 375, str((spill, send)))
            pg.set_viewport_size(size); pg.wait_for_timeout(200)
            composer = host.locator('[contenteditable=true]')
            composer.click()
            writes_before = len([1 for k, _ in requests if k == 'write'])
            pg.keyboard.type('合成对话界面输入')
            with pg.expect_response(lambda r: r.request.method == 'POST' and '/api/teams/seat-session' in r.url):
                pg.keyboard.press('Enter')
            writes = [v for k, v in requests if k == 'write'][writes_before:]
            check('D2 在 DSH 输入框回车：发一次排队请求到现有接口，带本席位的键和正文',
                  len(writes) == 1 and writes[0]['action'] == 'queue' and writes[0]['text'] == '合成对话界面输入'
                  and all(writes[0][k] == v for k, v in seat_key.items()), str(writes))
            waiting = host.locator('[data-queue-dock] li, [data-submission-echo]')
            try:
                expect(waiting).to_have_count(1, timeout=3000)
                listed = waiting.inner_text()
            except AssertionError:
                listed = ''
            check('D2 发完看得见：会话里还没出现时列出来，标着「已加入队列」', '已加入队列' in listed and '合成对话界面输入' in listed, listed)
            session_state['echo'] = '合成代输入标记\n合成对话界面输入'
            pg.get_by_test_id('seat-conversation-refresh').click()
            expect(messages.filter(has_text='合成代输入标记')).to_have_count(1)
            expect(waiting).to_have_count(0)
            check('D2 它在会话里出现以后，从清单里撤掉', waiting.count() == 0)
            session_state.pop('echo')
            stop = pg.get_by_test_id('conversation-stop')
            outcome = pg.get_by_test_id('conversation-action-result')
            check('D2 有「停止当前轮」按钮', stop.count() == 1)
            if stop.count():
                writes_before = len([1 for k, _ in requests if k == 'write'])
                stop.click()
                pg.locator('.ant-modal-confirm').filter(has_text='停止当前轮？').get_by_role('button', name='取消').click()
                pg.wait_for_timeout(300)
                check('D2 停止要先确认，点取消不发请求', len([1 for k, _ in requests if k == 'write']) == writes_before and outcome.count() == 0)
                stop.click()
                pg.get_by_test_id('dsh-conversation-stop-submit').click()
                expect(outcome).to_contain_text('队列保留')
                writes = [v for k, v in requests if k == 'write'][writes_before:]
                check('D2 确认后发一次 stop，带本席位的键，页面说停了、队列保留',
                      len(writes) == 1 and writes[0]['action'] == 'stop' and all(writes[0][k] == v for k, v in seat_key.items()), str(writes))
                session_state['mode'] = 'denied'
                stop.click()
                pg.get_by_test_id('dsh-conversation-stop-submit').click()
                expect(outcome).to_contain_text('节点没有批准本次操作')
                check('D2 节点拒绝停止时照实说，不报成功', '队列保留' not in outcome.inner_text())
                session_state['mode'] = 'ready'
            session_state['mode'] = 'lost'
            pg.wait_for_timeout(300)
            composer.click()
            pg.keyboard.type('合成没有回执的一句')
            pg.keyboard.press('Enter')
            try:
                expect(host).to_contain_text('未收到操作结果，请先刷新会话确认', timeout=5000)
                told = True
            except AssertionError:
                told = False
            check('D2 发出去没收到回执：和原来的抽屉一样，说「请先刷新会话确认」', told, host.inner_text()[:300])
            session_state['mode'] = 'ready'
            pg.get_by_test_id('seat-conversation-refresh').click()
            expect(messages.first).to_be_visible()
            pg.wait_for_timeout(300)
            check('D2 刷新确认过以后，那句提示收掉', '未收到操作结果' not in host.inner_text(), host.inner_text()[:300])
            how = pg.get_by_test_id('conversation-send-mode')
            check('D2 能选回车是排队还是发给当前轮，缺省排队', how.count() == 1 and how.locator('input:checked').get_attribute('value') == 'queue')
            if how.count():
                for label, action, text in (('发给当前轮', 'steer', '合成插话'), ('加入队列', 'queue', '合成再排一条')):
                    how.get_by_text(label, exact=True).click()
                    pg.wait_for_timeout(300)
                    writes_before = len([1 for k, _ in requests if k == 'write'])
                    # 用 fill 整个换掉：上面没发成功的那句还留在输入框里（发送失败不丢字）
                    composer.fill(text)
                    composer.click()
                    with pg.expect_response(lambda r: r.request.method == 'POST' and '/api/teams/seat-session' in r.url):
                        pg.keyboard.press('Enter')
                    writes = [v for k, v in requests if k == 'write'][writes_before:]
                    check(f'D2 选「{label}」后回车发的是 {action}',
                          len(writes) == 1 and writes[0]['action'] == action and writes[0]['text'] == text and all(writes[0][k] == v for k, v in seat_key.items()), str(writes))
                how.get_by_text('发给当前轮', exact=True).click()
            session_state['mode'] = 'off'
            pg.get_by_test_id('seat-conversation-refresh').click()
            expect(host).to_contain_text('对外已断开')
            check('D2 读不到时：清掉已显示的消息并说明原因', messages.count() == 0)
            session_state['mode'] = 'ready'
        if round_ == '关掉再开' and pg.get_by_test_id('conversation-send-mode').count():
            check('D2 上次选的「发给当前轮」不带到下一次打开', pg.get_by_test_id('conversation-send-mode').locator('input:checked').get_attribute('value') == 'queue')
        pg.locator('.ant-drawer-close').click()
        expect(host).to_have_count(0)
    after_close = len(requests)
    pg.wait_for_timeout(500)
    check('D2 关掉后视图不残留，也不再发请求', messages.count() == 0 and len(requests) == after_close)
    # 第一次读还没回来时，抽屉里要有话说，不能一片空白
    session_state['mode'] = 'hold'
    entrance.click()
    loading = pg.get_by_test_id('conversation-loading')
    try:
        expect(loading).to_be_visible(timeout=5000)
        seen = loading.inner_text()
    except AssertionError:
        seen = ''
    check('D2 打开时还没读回来：写着正在加载', '正在加载' in seen, seen)
    for _ in range(100):
        if session_state.get('held'): break
        pg.wait_for_timeout(100)
    session_state['mode'] = 'ready'
    if session_state.get('held'): on_session(session_state.pop('held'))
    expect(messages.first).to_be_visible(timeout=20000)
    check('D2 读回来以后加载提示撤掉', loading.count() == 0)
    pg.locator('.ant-drawer-close').click()
    expect(host).to_have_count(0)
    check('D2 装载和拆除过程页面没有报错', page_errors == [], ' | '.join(page_errors)[:600])
    pg.remove_listener('pageerror', on_page_error)
    pg.remove_listener('console', on_console)
    pg.evaluate("localStorage.removeItem('wm.conversation.dsh')")
    pg.reload()
    entrance.click()
    expect(panel).to_be_visible()
    check('D2 开关拿掉：回到自研抽屉', host.count() == 0)
    pg.locator('.ant-drawer-close').click()
    expect(panel).to_have_count(0)

    mine.update(principal='user:yi', members=[], teams=[session_key])
    pg.reload()
    expect(entrance).to_have_count(3)
    check('有效负责人视图中成员和总工卡均有入口', pg.get_by_test_id('team-router').get_by_test_id('team-seat-session-open').count() == 1)
    mine.update(principal='user:outsider', members=[], teams=[])
    session_team['can_assign'] = True
    before_requests = len(requests)
    with pg.expect_response('**/api/teams/mine'):
        pg.reload()
    expect(pg.get_by_test_id('team-member')).to_have_count(2)
    expect(entrance).to_have_count(0)
    check('没有席位或负责关系的人即使能分配也看不到入口，也没有会话请求', len(requests) == before_requests)

    # #1107 ④：团队页标出「我的助理」与「〈他人〉的助理」、每节点至多一助理置灰、POST /api/teams/assistant 切换及开关关闭降级
    asst_team = claimed('合成助理部')
    asst_team['can_assign'] = True
    asst_team['members'] = [
        {'seat': 'ops/00000001', 'seat_id': 's-a1', 'name': '合成采购席', 'online': True, 'active_items': 1, 'queued': 0,
         'assigned_to': {'principal': 'user:bing', 'display_name': '丙'}, 'assistant': True},
        {'seat': 'ops/00000002', 'seat_id': 's-a2', 'name': '合成核价席', 'online': True, 'active_items': 0, 'queued': 0,
         'assigned_to': {'principal': 'user:bing', 'display_name': '丙'}, 'assistant': False},
        {'seat': 'ops/00000003', 'seat_id': 's-a3', 'name': '合成物流席', 'online': True, 'active_items': 0, 'queued': 0,
         'assigned_to': {'principal': 'user:ding', 'display_name': '丁'}, 'assistant': True},
    ]
    asst_host, asst_tname = asst_team['host'], asst_team['team']
    state['teams'] = {'departments': [{'id': 'synthetic-asst', 'name': '合成助理部', 'teams': [asst_team]}]}
    mine.update(principal='user:bing', teams=[], members=[
        {'host': asst_host, 'team': asst_tname, 'seat': 'ops/00000001', 'seat_id': 's-a1', 'name': '合成采购席', 'assistant': True},
        {'host': asst_host, 'team': asst_tname, 'seat': 'ops/00000002', 'seat_id': 's-a2', 'name': '合成核价席', 'assistant': False},
    ])
    asst_calls = []
    asst_mode = {'disabled': False}

    def on_assistant(r):
        payload = r.request.post_data_json
        asst_calls.append(payload)
        if asst_mode['disabled']:
            return fake(r, {'ok': False, 'error': 'assistant_mark_disabled'}, 404)
        for m in asst_team['members']:
            if m['seat'] == payload['seat'] and m['seat_id'] == payload['seat_id']:
                m['assistant'] = bool(payload['assistant'])
        for m in mine['members']:
            if m['seat'] == payload['seat'] and m['seat_id'] == payload['seat_id']:
                m['assistant'] = bool(payload['assistant'])
        return fake(r, {'ok': True, 'assistant': bool(payload['assistant'])})

    pg.route('**/api/teams/assistant', on_assistant)
    with pg.expect_response('**/api/teams/mine'):
        pg.reload()
    m_cards = pg.get_by_test_id('team-member')
    expect(m_cards).to_have_count(3)
    c0, c1, c2 = m_cards.nth(0), m_cards.nth(1), m_cards.nth(2)
    check('#1107 团队页本人助理卡显示「我的助理」与「取消助理」',
          c0.get_by_test_id('team-assistant-tag').inner_text().strip() == '我的助理'
          and c0.get_by_test_id('team-assistant-other-tag').count() == 0
          and menu_of(pg, c0).get('team-assistant-unmark', {}).get('disabled') is False)
    check('#1107 同节点本人另一席位「设为我的助理」置灰（每人每节点最多一个）',
          c1.get_by_test_id('team-assistant-tag').count() == 0
          and menu_of(pg, c1).get('team-assistant-mark') == {'text': '设为我的助理', 'disabled': True, 'danger': False})
    check('#1107 他人助理卡显示「丁的助理」而非「我的助理」',
          c2.get_by_test_id('team-assistant-other-tag').inner_text().strip() == '丁的助理'
          and c2.get_by_test_id('team-assistant-tag').count() == 0)

    with pg.expect_response('**/api/teams/mine'):
        more_of(pg, c0).get_by_test_id('team-assistant-unmark').click()
    expect(c0.get_by_test_id('team-assistant-tag')).to_have_count(0)
    check('取消之后：另一席位的「设为我的助理」解开', until_menu(pg, c1, 'team-assistant-mark', want=lambda it: it['disabled'] is False))
    check('#1107 取消助理发 POST /api/teams/assistant(false) 后去标签并解开同节点另一席位',
          len(asst_calls) == 1 and asst_calls[-1] == {'host': asst_host, 'team': asst_tname, 'seat': 'ops/00000001', 'seat_id': 's-a1', 'assistant': False})

    with pg.expect_response('**/api/teams/mine'):
        more_of(pg, c1).get_by_test_id('team-assistant-mark').click()
    expect(c1.get_by_test_id('team-assistant-tag')).to_have_text('我的助理')
    check('设好之后：原席位的「设为我的助理」置灰', until_menu(pg, c0, 'team-assistant-mark', want=lambda it: it['disabled'] is True))
    check('#1107 设为我的助理发 POST /api/teams/assistant(true) 后换标并置灰原席位',
          len(asst_calls) == 2 and asst_calls[-1] == {'host': asst_host, 'team': asst_tname, 'seat': 'ops/00000002', 'seat_id': 's-a2', 'assistant': True})

    asst_mode['disabled'] = True
    more_of(pg, c1).get_by_test_id('team-assistant-unmark').click()
    gone = lambda: not any(k.startswith('team-assistant-') for row in (c0, c1, c2) for k in menu_of(pg, row))
    end = time.time() + 10
    while not gone() and time.time() < end: pg.wait_for_timeout(250)
    check('助理标记关掉以后：三行「更多」里都没有助理的操作', gone())
    check('#1107 服务端返回 404 assistant_mark_disabled 时优雅降级并收起全部助理操作按钮',
          len(asst_calls) == 3)
    b.close()

print(f'team-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
