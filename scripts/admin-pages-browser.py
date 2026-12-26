"""管理页（MCP 网关、类型管理、管理工作台、设置）的浏览器回归（属主 2026-12-24 的 OA 规范：只用鼠标走完，打字换成选择，一次只看一块）；
由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。接口的应答是合成的（page.route 截下），核对：
  · MCP 网关：进来先列有效的会话，状态最左；点「没有责任人」「14 天没用」「已吊销」换着看，选的写进地址、刷新还在；吊销了的不给操作；
  · 新建会话：名字替人填好、跳过占用过的，点是什么程序就跟着换；自己登录的记在自己名下，也能选系统会话；令牌只出现一次；重名的不能建；
  · 指定责任人：从名单里点，停用的人不在里面；「看调用」带着会话名去调用记录；
  · 类型管理：标识跟着名称填好；内置的、还有台在用的不给「删除」；
  · 管理工作台：没开定期巡检时写「几天前测过，通不通」，不逐行写「巡检已关」；全部列在 1366 宽里放得下；
  · 设置：一次只看一块，点哪块地址跟着变，刷新还在那一块；巡检的几个数都是点着选，照选的保存；
  · 凭据库不在这个地址上看时：另配了地址的给一个按钮直接过去，没配的说清楚为什么看不到；能看时，密码遮着也复制得成。
数据全是合成的。"""
import json, re, sys
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout
from copy_button import copied_by
cfg = json.load(open(sys.argv[1]))
M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def soft(fn):
    """等条件成立；等不到不在这里抛错，照常往下，由后面的断言报（带着当时的值）"""
    try: fn()
    except PWTimeout: pass
def fake(body, status=200): return lambda r, *_: r.fulfill(status=status, content_type='application/json', body=json.dumps(body))

def sess(i, name, kind='named', who='user:syn-a', used='2099-01-01 00:00:00', revoked=''):
    return {'id': i, 'name': name, 'responsibility_kind': kind, 'responsible_principal': who if kind == 'named' else None, 'created_at': '2026-01-01 08:00:00', 'last_used_at': used, 'revoked_at': revoked,
            'grants': ['workbench_list'], 'grants_view': [{'token': 'workbench_list', 'tool': 'workbench_list', 'wid': None, 'workbench_name': None, 'status': 'ok'}]}
SESSIONS = [sess(1, 'agent-1'), sess(2, 'syn-stock'), sess(3, 'syn-legacy', 'legacy'), sess(4, 'syn-idle', used='2026-01-02 08:00:00'), sess(5, 'syn-system', 'system'), sess(6, 'agent-2', revoked='2026-02-01 08:00:00')]
PEOPLE = [{'id': f'user:syn-{k}', 'kind': 'person', 'display_name': n, 'owner': False, 'status': s} for k, n, s in (('a', '合成属主', 'active'), ('b', '合成同事', 'active'), ('c', '合成停用的', 'disabled'))]
WHO = {'authenticated': True, 'via': 'cookie', 'login': 'syn-a', 'display_name': '合成属主', 'principal': 'user:syn-a', 'roles': [{'id': 'owner', 'name': '属主', 'scope': '*', 'preset': True}]}
def card(i, name, status, checked, kind='web'):
    return {'id': i, 'name': name, 'url': f'http://127.0.0.1:1/{i}', 'type': kind, 'icon': '', 'description': '合成', 'category': '合成分类', 'tags': [], 'enabled': True, 'health_path': '', 'auth': None, 'last_status': status,
            'last_checked_at': checked, 'last_latency_ms': None, 'last_http_code': None, 'last_error': '', 'sort': i, 'created_at': '2026-01-01 08:00:00', 'updated_at': '2026-01-01 08:00:00'}
CARDS = [card(1, '合成台甲', 'up', '2026-01-02 08:00:00'), card(2, '合成台乙', 'down', '2026-01-02 08:00:00'), card(3, '合成台丙', 'unknown', '')]
sent = []

def page(b, w=1366, h=768):
    pg = b.new_page(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai'); pg.set_default_timeout(10000)
    pg.route('**/api/auth/me', fake(WHO)); pg.route('**/api/admin/whoami', fake({'admin': True, 'via': 'grant', 'login': 'user:syn-a'})); pg.route('**/api/principals', fake({'principals': PEOPLE}))
    def sessions(r, *_):
        if r.request.method == 'POST':
            body = json.loads(r.request.post_data); sent.append(('session', body)); return fake({'id': 9, 'name': body['name'], 'token': 'synthetic-once'})(r)
        return fake(SESSIONS)(r)
    pg.route(re.compile(r'/api/mcp/sessions$'), sessions); pg.route('**/api/mcp/tools', fake([])); pg.route('**/api/mcp/upstreams', fake([])); pg.route(re.compile(r'/api/mcp/access-requests'), fake([]))
    pg.route('**/api/mcp/responsibilities/mine', fake({'proposals': []})); pg.route(re.compile(r'/api/mcp/failures'), fake({'hours': 24, 'since': '2026-01-01 08:00:00', 'total': 0, 'groups': []}))
    def propose(r, *_): sent.append(('owner', r.request.url.split('/')[-2], json.loads(r.request.post_data))); fake({'id': 'syn-proposal'})(r)
    pg.route(re.compile(r'/api/mcp/sessions/\d+/responsibility-proposals$'), propose)
    return pg
column = lambda pg, i: [x.strip() for x in pg.locator(f'.ant-table-row td:nth-child({i})').all_inner_texts()]
names = lambda pg: column(pg, 2)

with sync_playwright() as p:
    b = p.chromium.launch()
    print('一、MCP 网关：会话清单')
    pg = page(b); held = []; pg.route(re.compile(r'/api/mcp/sessions$'), lambda r: held.append(r)); pg.goto(M + '/mcp-gateways'); none = pg.get_by_text('还没有会话，点右上角'); none.wait_for(state='attached'); soon = none.is_visible()
    for r in held: fake([])(r)
    soft(none.wait_for); check('还在读的时候不说「还没有会话」，读完真的没有才说', soon is False and none.is_visible(), (soon, none.is_visible())); pg.close()
    pg = page(b); pg.goto(M + '/mcp-gateways'); pg.wait_for_selector('.ant-table-row')
    check('进来先列有效的：吊销了的不在里面；状态在最左，没有责任人的写出来', names(pg) == ['agent-1', 'syn-stock', 'syn-legacy', 'syn-idle', 'syn-system'] and column(pg, 1)[2] == '没有责任人' and column(pg, 1)[0] == '正常', (names(pg), column(pg, 1)))
    pg.get_by_test_id('mcp-session-parts-no-owner').click()
    soft(lambda: pg.wait_for_function("() => document.querySelectorAll('.ant-table-row').length === 1"))
    check('点「没有责任人」：只剩那一个，选的写进地址', names(pg) == ['syn-legacy'] and 's=no-owner' in pg.url, (names(pg), pg.url))
    pg.reload(); pg.wait_for_selector('.ant-table-row')
    check('刷新还是这一块', names(pg) == ['syn-legacy'] and pg.get_by_test_id('mcp-session-parts-no-owner').get_attribute('aria-pressed') == 'true', names(pg))
    pg.get_by_test_id('mcp-session-parts-idle').click(); pg.locator('.ant-table-row', has_text='syn-idle').wait_for()
    check('「14 天没用」：只列很久没用的，刚用过的不算', names(pg) == ['syn-idle'], names(pg))
    pg.get_by_test_id('mcp-session-parts-revoked').click(); pg.locator('.ant-table-row', has_text='agent-2').wait_for()
    check('「已吊销」：列出来只能看，没有改授权、没有更多操作', names(pg) == ['agent-2'] and pg.locator('.ant-table-row [data-testid=mcp-grants-edit]:not([disabled])').count() == 0, pg.locator('.ant-table-row').first.inner_text())

    print('二、新建会话、指定责任人、看调用')
    pg.goto(M + '/mcp-gateways'); pg.wait_for_selector('.ant-table-row'); pg.get_by_test_id('mcp-session-new').click(); box = pg.locator('.ant-modal-content'); box.wait_for()
    name = pg.get_by_test_id('mcp-session-name')
    check('名字已经填好，占用过的跳过（吊销了的也算占用）；不打字就能建', name.input_value() == 'agent-3' and pg.get_by_test_id('mcp-session-create').is_enabled(), name.input_value())
    pg.get_by_test_id('mcp-session-kind-codex').click(); check('点是什么程序，名字跟着换', name.input_value() == 'codex-1', name.input_value())
    name.fill('syn-stock'); check('重名的不能建，写明被占了', pg.get_by_test_id('mcp-session-create').is_disabled() and pg.get_by_test_id('mcp-session-name-hint').inner_text() != '调用记录里就写这个名字，建好以后不能改。', pg.get_by_test_id('mcp-session-name-hint').inner_text())
    pg.get_by_test_id('mcp-session-kind-codex').click(); shown = pg.get_by_test_id('mcp-session-shown'); shown.fill('  ' + '巡' * 30); check('给人看的名字最多 24 个字，可以不写', len(shown.input_value()) == 24, shown.input_value())
    shown.fill(' 巡检助理 '); pg.get_by_test_id('mcp-session-create').click(); once = pg.locator('.ant-modal-confirm'); once.wait_for()
    check('建好：记在自己名下，带上给人看的名字，令牌只在这时给一次，写明下一步点「改授权」', sent == [('session', {'name': 'codex-1', 'display_name': '巡检助理', 'responsible_principal': 'user:syn-a'})] and 'synthetic-once' in once.inner_text() and '改授权' in once.inner_text(), (sent, once.inner_text()[:200]))
    pg.goto(M + '/mcp-gateways'); pg.wait_for_selector('.ant-table-row'); sent.clear(); pg.get_by_test_id('mcp-session-new').click(); box.wait_for()
    pg.get_by_role('radio', name=re.compile('系统会话')).check(); pg.get_by_test_id('mcp-session-create').click(); once.wait_for()
    check('选「系统会话」：不挂在谁名下', sent == [('session', {'name': 'agent-3', 'responsibility': 'system'})], sent)
    pg.goto(M + '/mcp-gateways'); pg.wait_for_selector('.ant-table-row'); sent.clear()
    check('只有没有责任人的那一行给「指定责任人」', pg.get_by_test_id('mcp-owner-open').count() == 1 and pg.get_by_test_id('mcp-owner-open').get_attribute('data-name') == 'syn-legacy')
    pg.get_by_test_id('mcp-owner-open').click(); box.wait_for(); pg.wait_for_timeout(400); box.locator('.ant-select-selector').click(); pg.wait_for_timeout(400)
    offered = [x.strip() for x in pg.locator('.ant-select-dropdown:visible .ant-select-item-option').all_inner_texts()]
    check('从名单里点人，停用的不在里面', offered == ['合成属主', '合成同事'], offered)
    pg.locator('.ant-select-dropdown:visible .ant-select-item-option', has_text='合成同事').click(); box.locator('.ant-btn-primary').click()
    soft(lambda: box.wait_for(state='hidden'))
    check('发出去的是那个人的标识', sent == [('owner', '3', {'principal': 'user:syn-b'})], sent)
    see = pg.locator('[data-testid=mcp-see-calls][data-name=syn-stock]'); check('「看调用」带着会话名去调用记录', 'session=syn-stock' in (see.get_attribute('href') or ''), see.get_attribute('href'))
    SESSIONS[1]['display_name'] = '库存助理'; pg.goto(M + '/mcp-gateways'); pg.wait_for_selector('.ant-table-row')
    check('起过给人看的名字的：先写这个名字，下面一行小字是登记名；没起过的只写登记名', '库存助理\nsyn-stock' in names(pg) and 'agent-1' in names(pg), names(pg)); SESSIONS[1].pop('display_name')
    pg.close()

    print('三、类型管理、管理工作台')
    pg = page(b); pg.route(re.compile(r'/api/workbenches(\?|$)'), fake(CARDS))
    pg.goto(M + '/types'); pg.wait_for_selector('.ant-table-row'); pg.get_by_text('3 个').wait_for()
    rows = {r.locator('.wm-strong').first.inner_text(): r.get_by_role('button', name='删除').count() for r in pg.locator('.ant-table-row').all()}
    check('内置的、还有台在用的不给「删除」，别的给', rows.get('通用 Web 工作台') == 0 and rows.get('Ollama 服务') == 1, rows)
    pg.get_by_role('button', name=re.compile('新增类型')).click(); box = pg.locator('.ant-modal-content'); box.wait_for(); pg.wait_for_timeout(300)
    box.get_by_label('名称').fill('Syn Render 合成'); check('标识跟着名称填好', box.get_by_label('类型标识').input_value() == 'syn-render', box.get_by_label('类型标识').input_value())
    box.get_by_label('类型标识').fill('mine'); box.get_by_label('名称').fill('别的名字 Other'); check('标识自己改过以后，不再跟着名称变', box.get_by_label('类型标识').input_value() == 'mine')
    pg.goto(M + '/market/manage'); pg.wait_for_selector('.ant-table-row')
    said = column(pg, 1); wide = pg.evaluate("() => { const t = document.querySelector('.wm-main .ant-table-content, .wm-main .ant-table-body'); return t.scrollWidth - t.clientWidth }")
    check('没开定期巡检：写上次什么时候测的、通不通，没测过的照实写；不逐行写「巡检已关」', said[0].endswith('测过，通') and said[1].endswith('测过，不通') and said[2] == '没测过' and '巡检已关' not in pg.locator('main').inner_text(), said)
    check('1366 宽放得下全部列，不用左右拖', wide <= 0, wide)
    pg.close()

    print('四、设置')
    pg = page(b); pg.route('**/api/owner/personal-tokens', fake({'personal_tokens': [], 'limits': {'default_expires_in_days': 30, 'min_expires_in_days': 1, 'max_expires_in_days': 90}}))
    saved = []
    def settings(r, *_):
        if r.request.method == 'PUT': saved.append(json.loads(r.request.post_data))
        fake({'health_interval_seconds': '0', 'health_timeout_ms': '5000', 'health_concurrency': '8'})(r)
    pg.route('**/api/settings', settings)
    pg.goto(M + '/settings'); pg.wait_for_selector('[data-testid^=settings-parts-]'); soft(lambda: pg.wait_for_selector('[data-testid=pt-card]'))
    parts = [x.strip() for x in pg.locator('[data-testid^=settings-parts-]').all_inner_texts()]
    check('六块点着换，进来只画第一块', parts == ['个人令牌', '代办委托', '定期巡检', '备份', '管理员口令', '关于'] and pg.locator('.wm-main .ant-card').count() == 1, (parts, pg.locator('.wm-main .ant-card').count()))
    pg.get_by_test_id('settings-parts-patrol').click(); pg.get_by_role('radio', name='不巡检').wait_for()
    check('点「定期巡检」：地址跟着变，现在的值已经选上，几个数都不用打字', 'v=patrol' in pg.url and pg.get_by_role('radio', name='不巡检').is_checked() and pg.locator('.wm-main input:not([type=radio])').count() == 0, pg.url)
    pg.get_by_role('radio', name='每 15 分钟').check(); pg.get_by_role('radio', name='10 秒').check(); pg.get_by_role('button', name=re.compile('保\\s*存')).click(); pg.locator('.ant-message', has_text='已保存').wait_for()
    check('照选的保存', len(saved) == 1 and str(saved[0].get('health_interval_seconds')) == '900' and str(saved[0].get('health_timeout_ms')) == '10000' and str(saved[0].get('health_concurrency')) == '8', saved)
    pg.reload(); pg.get_by_role('radio', name='不巡检').wait_for(); check('刷新还在这一块', pg.get_by_test_id('settings-parts-patrol').get_attribute('aria-pressed') == 'true')
    pg.close()

    print('五、凭据库')
    away = {'upstream': 'dsh-vault', 'control_only': True, 'password_source': 'file'}
    pg = page(b); pg.route('**/api/vault/status', fake({**away, 'host': None})); pg.goto(M + '/vault'); box = pg.get_by_test_id('vault-elsewhere'); box.wait_for()
    check('没有另配地址：说清楚为什么这里看不到、要看得先配什么，不给走不通的按钮', '凭据不在这个网页上看' in box.inner_text() and '单独配一个地址' in box.inner_text() and box.locator('a, button').count() == 0, box.inner_text())
    pg.unroute('**/api/vault/status'); pg.route('**/api/vault/status', fake({**away, 'host': 'vault.synthetic.test'})); pg.reload(); go = pg.get_by_test_id('vault-elsewhere-go'); go.wait_for()
    port = M.rsplit(':', 1)[1]; size = go.bounding_box()
    check('另配了地址：一个按钮直接过去，协议和端口照现在的', go.get_attribute('href') == f'http://vault.synthetic.test:{port}/vault' and size['height'] >= 32 and size['width'] >= 32, (go.get_attribute('href'), size))
    entry = {'id': 'syn-entry', 'title': '合成·登录条目', 'kind': 'login', 'username': 'syn-user', 'passwordHistoryCount': 0}
    pg.unroute('**/api/vault/status'); pg.route('**/api/vault/status', fake({'exists': True, 'unlocked': True, 'path': 'synthetic-vault', 'upstream': 'test'}))
    pg.route(re.compile(r'/api/vault/entries(\?|$)'), fake({'entries': [entry], 'stats': {'total': 1, 'byKind': {'login': 1}, 'byTag': {}, 'withTotp': 0, 'trashCount': 0, 'favoriteCount': 0, 'expired': 0}}))
    pg.route('**/api/vault/entries/syn-entry', fake({**entry, 'password': 'synthetic value 1'})); pg.context.grant_permissions(['clipboard-read'])
    pg.reload(); pg.get_by_text('合成·登录条目', exact=True).click(); secret = pg.locator('.ant-drawer .ant-descriptions-row', has_text='密码').first; secret.wait_for()
    check('按 http 打开，密码不显示出来也复制得成', copied_by(pg, secret.locator('.ant-typography-copy')) == 'synthetic value 1' and 'synthetic value 1' not in pg.locator('body').inner_text(), secret.inner_text())
    pg.close(); b.close()
print(f'\nadmin-pages-browser: {ok} 过 / {fail} 败'); sys.exit(1 if fail else 0)
