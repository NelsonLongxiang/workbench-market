"""#1108 片 D 截图零差异门的浏览器一侧：由 scripts/screenshot-gate-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
口径和 #1199 的 route-baseline-browser.py 一致：管理员口令在每个文档加载前写进 sessionStorage，浏览器时钟钉在 2026-11-30 10:00（上海），zh-CN，
只放行本实例的请求，等转圈和骨架屏退掉再截。另外固定：简体浅色主题、减少动效、设备像素比 1、关动画、藏光标、等字体就绪。
每页每个视口一张整页截图，图名用 config 里给的（shell 页 <页>@<视口>.png，其余 <页>@<布局>@<视口>.png）。遮罩只认配置里逐条写明原因的那几条。没画完的页点名并退出码 1：不裁决不确定的画面。"""
import json, os, re, sys
from playwright.sync_api import sync_playwright

cfg = json.load(open(sys.argv[1]))
BASE, CARD, OUT = cfg['base'], cfg['card'], cfg['out']
APP, APP_CARD = cfg.get('app', ''), cfg.get('app_card', '')
def fill(url):  # 地址占位：{card} 合成卡片、{app} 合成自产台 slug、{app_card} 那张台的卡片（见 scripts/lib/screenshot-gate.mjs 的 PAGES）
    return url.replace('{app_card}', APP_CARD).replace('{app}', APP).replace('{card}', CARD).replace('{cockpit}', cfg['cockpit']).replace('{bench}', cfg['bench'])
SETTLED = os.environ.get('SHOT_GATE_SETTLED_JS') or "() => !document.querySelector('.ant-spin-spinning, .ant-skeleton-active, [data-testid=use-entry-loading]')"
SETTLE_MS = int(os.environ.get('SHOT_GATE_SETTLE_MS') or '10000')
os.makedirs(OUT, exist_ok=True)

def only_self(route):
    if route.request.url.startswith(BASE + '/') or route.request.url == BASE: return route.continue_()
    return route.abort()

MCP_PROPOSAL = BASE + '/api/mcp/sessions/81/responsibility-proposals'


def mcp_responsibility_fixture(pg):
    posts = []
    sessions = [{'id': 81, 'name': '旧会话', 'grants': [], 'revoked_at': None,
                 'last_used_at': None, 'created_at': '2026-11-29T12:00:00Z',
                 'responsibility_kind': 'legacy', 'responsible_principal': None}]
    def respond(body):
        return lambda route: route.fulfill(json=body)

    for endpoint, body in {
        'sessions': sessions, 'tools': [], 'upstreams': [], 'calls?limit=100': [],
        'access-requests?status=pending': [], 'responsibilities/mine': {'proposals': []},
    }.items():
        pg.route(BASE + '/api/mcp/' + endpoint, respond(body))

    def submit(route):
        posts.append(route.request.post_data_json)
        route.fulfill(status=201, json={'id': 17})

    pg.route(MCP_PROPOSAL, submit)
    return posts


def check_mcp_responsibility(pg, selector, posts, viewport):
    field = pg.get_by_label('站内个人主体')
    title = pg.locator(selector)
    trigger = pg.get_by_role('button', name='提议归属', exact=True)
    ok = pg.locator('.ant-modal:visible').get_by_role('button', name=re.compile(r'^确\s*定$'))
    field.fill('user:discarded-fixture')

    # 遮罩下走用户卡的真实口令清除入口，保持路由与页面实例。
    pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    pg.locator('.wm-me-pop button').filter(has_text='口令已设').evaluate('(button) => button.click()', timeout=4000)
    token_input = pg.get_by_placeholder('ADMIN_TOKEN（仅本页；刷新或在本标签页跳出后需重输）')
    token_input.evaluate("""(input) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }""")
    pg.locator('.ant-popover').filter(has=token_input).locator('button').filter(has_text=re.compile(r'^保\s*存$')).evaluate('(button) => button.click()', timeout=4000)
    title.wait_for(state='hidden')
    assert trigger.is_disabled() and posts == [] and pg.url == BASE + '/mcp-gateways', '撤权应关窗、禁用入口并丢弃草稿'

    if pg.get_by_test_id('wm-me').get_attribute('aria-expanded') == 'true':
        pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    pg.get_by_placeholder('管理员口令（有管理员授予的站内账号登录后免输）').fill(cfg['admin_token'])
    pg.get_by_role('button', name=re.compile(r'^载\s*入$')).click()
    trigger.click()
    title.wait_for(state='visible')
    assert field.input_value() == '' and ok.is_disabled(), '恢复后重开应是空白表单'
    field.fill('  user:proposed-fixture  ')
    with pg.expect_response(lambda response: response.url == MCP_PROPOSAL) as submitted:
        ok.click()
    assert submitted.value.status == 201 and posts == [{'principal': 'user:proposed-fixture'}], '应只向合成旧会话提交一次当前值'
    title.wait_for(state='hidden')
    print(f'  ✓ mcp-responsibility@{viewport} 同页撤权关窗、恢复后重开、单次提交')


unsettled, errors_seen, index = [], [], []
with sync_playwright() as p:
    # 渲染噪声开关：圆角抗锯齿、字体亚像素定位、LCD 文字、GPU 光栅化在两次运行之间会差几个像素。两边（基线与候选）用同一组开关，所以不影响「有没有变」的判断。
    b = p.chromium.launch(args=['--disable-gpu', '--disable-lcd-text', '--font-render-hinting=none', '--disable-font-subpixel-positioning', '--disable-skia-runtime-opts', '--force-color-profile=srgb', '--disable-partial-raster', '--disable-threaded-animation', '--run-all-compositor-stages-before-draw'])
    def new_ctx(vp, admin):
        c = b.new_context(viewport={'width': vp['width'], 'height': vp['height']}, device_scale_factor=1, locale='zh-CN', timezone_id='Asia/Shanghai',
                          color_scheme='light', reduced_motion='reduce')
        c.clock.set_fixed_time('2026-11-30T10:00:00+08:00')
        if admin: c.add_init_script('try { sessionStorage.setItem("wm-admin-token", %s) } catch (e) {}' % json.dumps(cfg['admin_token']))
        c.route('**/*', only_self)
        return c
    for vp in cfg['viewports']:
        # admin: false 的页另开一个不带管理口令的上下文：本标签页存着口令时 GoFrame 不内嵌（#292 M4），带口令截到的是「暂不内嵌」提示
        with_admin, no_admin = new_ctx(vp, True), new_ctx(vp, False)
        for page in cfg['pages']:
            ctx = no_admin if page.get('admin') is False else with_admin
            if page.get('person'):  # 业务会话：视图台入口按业务身份判权（见 scripts/lib/screenshot-gate.mjs 的 PAGES）
                ck_name, ck_value = cfg['person_cookie'].split('=', 1)
                ctx.add_cookies([{'name': ck_name, 'value': ck_value, 'url': BASE}])
            pg = ctx.new_page()
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            is_mcp_responsibility = page['id'] == 'mcp-responsibility'
            posts = mcp_responsibility_fixture(pg) if is_mcp_responsibility else []
            if page.get('mcp_decision_fixture'):
                # Stable read-only fixture shared by the baseline and candidate captures.
                pg.route(BASE + '/api/bench-views/' + cfg['bench'] + '/mcp-grants', lambda route: route.fulfill(json={
                    'bench': {'slug': cfg['bench'], 'title': '合成·截图台'},
                    'can': {'decide': True}, 'grants': [], 'log': [],
                    'requests': [{'id': 1, 'session': '截图会话', 'status': 'pending',
                                  'tools': [{'name': 'dataset_list', 'category': 'read'}],
                                  'reason': '合成申请', 'created_at': 1796004000000}],
                }))
            if page['id'] == 'team-seat-unassign':
                team = {'host': 'ab12cd34', 'team': 'ops/canvas/fixture', 'name': '合成团队',
                        'status': 'active', 'can_assign': True, 'in_roster': True,
                        'department': {'id': 'fixture', 'name': '合成部门'}, 'leads': [],
                        'members': [{'seat': 'ops/00000002', 'seat_id': 'seat-worker', 'name': '小算',
                                     'role': 'worker', 'online': True, 'router': False, 'active_items': 0, 'queued': 0,
                                     'assigned_to': {'principal': 'user:fixture', 'display_name': '合成同事'}}]}
                pg.route(BASE + '/api/teams', lambda route: route.fulfill(json={
                    'departments': [{'id': 'fixture', 'name': '合成部门', 'teams': [team]}]}))
            pg.goto(BASE + fill(page['url']), wait_until='load')
            pg.wait_for_timeout(500)
            try: pg.wait_for_function(SETTLED, timeout=SETTLE_MS)
            except Exception:
                unsettled.append('%s@%s' % (page['id'], vp['id']))
                print('  ! 没画完（%d 毫秒内转圈或骨架屏未退）：%s@%s' % (SETTLE_MS, page['id'], vp['id']))
            if page.get('pre_click'):
                pg.locator(page['pre_click']).click()
            if page.get('click'):  # 对话框这类「点了才出现」的画面：截前点一下，等它画完（弹窗有展开动画）
                pg.locator(page['click']).first.click()
                pg.wait_for_timeout(900)
            if page.get('expect'):  # 等一会儿再数（台页的脚本在 load 之后才写标记）；等不到不在这里报，下一行照数
                try: pg.locator(page['expect']).first.wait_for(timeout=3000)
                except Exception: pass
            if page.get('expect') and pg.locator(page['expect']).count() == 0:
                unsettled.append('%s@%s' % (page['id'], vp['id']))
                print('  ! 没截到该截的画面（缺 %s）：%s@%s' % (page['expect'], page['id'], vp['id']))
            if page.get('frame_expect'):  # 嵌入页：框里的台页也得画出来，不只是外面有个空框
                fr_sel, inner = page['frame_expect']
                try: pg.frame_locator(fr_sel).locator(inner).wait_for(timeout=SETTLE_MS)
                except Exception:
                    unsettled.append('%s@%s' % (page['id'], vp['id']))
                    print('  ! 框里没画出该有的台页（缺 %s）：%s@%s' % (inner, page['id'], vp['id']))
            page_w = pg.evaluate('() => document.documentElement.scrollWidth')
            if page_w > vp['width']:  # 整页被撑得比视口宽（如 390 下 /use 顶栏放不下），基线会把溢出冻进去，当失败
                unsettled.append('%s@%s' % (page['id'], vp['id']))
                print('  ! 页面比视口宽（%d > %d）：%s@%s' % (page_w, vp['width'], page['id'], vp['id']))
            try: pg.evaluate('() => document.fonts.ready')
            except Exception: pass
            if is_mcp_responsibility:
                pg.mouse.move(0, 0)
            pg.wait_for_timeout(700)
            masks = [pg.locator(m['selector']) for m in cfg.get('masks', []) if m['page'] == page['id']]
            name = page['names'][vp['id']]  # 图名由 scripts/lib/screenshot-gate.mjs 的 imageName 定（带布局），这里不自己拼
            pg.screenshot(path=os.path.join(OUT, name), full_page=True, animations='disabled', caret='hide', scale='css', mask=masks)
            if is_mcp_responsibility and cfg.get('verify_mcp_responsibility'):
                try: check_mcp_responsibility(pg, page['expect'], posts, vp['id'])
                except Exception as e:
                    unsettled.append(name)
                    print(f'  ! {name} 提议责任人浏览器断言失败：{e}')
            if errs: errors_seen.append((name, errs[:2]))
            index.append({'name': name, 'finalPath': pg.url.replace(BASE, '').split('?')[0].replace('/' + APP_CARD, '/{app_card}').replace('/' + APP + '/', '/{app}/').replace('/' + CARD, '/{card}')})
            pg.close()
            if page.get('person'): ctx.clear_cookies()
        with_admin.close(); no_admin.close()
    b.close()
json.dump(index, open(os.path.join(OUT, 'index.json'), 'w'), ensure_ascii=False, indent=2)
for name, errs in errors_seen: print('  ! 未捕获的脚本错误', name, errs)
sys.exit(1 if unsettled else 0)