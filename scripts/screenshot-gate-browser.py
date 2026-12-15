"""#1108 片 D 截图零差异门的浏览器一侧：由 scripts/screenshot-gate-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
口径和 #1199 的 route-baseline-browser.py 一致：管理员口令在每个文档加载前写进 sessionStorage，浏览器时钟钉在 2026-11-30 10:00（上海），zh-CN，
只放行本实例的请求，等转圈和骨架屏退掉再截。另外固定：简体浅色主题、减少动效、设备像素比 1、关动画、藏光标、等字体就绪。
每页每个视口一张整页截图，图名用 config 里给的（shell 页 <页>@<视口>.png，其余 <页>@<布局>@<视口>.png）。遮罩只认配置里逐条写明原因的那几条。没画完的页点名并退出码 1：不裁决不确定的画面。"""
import json, os, re, sys, time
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



VAULT_GENERATE = BASE + '/api/vault/generate'
VAULT_GENERATE_TITLE = '.ant-modal-title:text-is("生成强密码")'
VAULT_EDIT = ':text-is("编辑")'


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def set_vault_admin(pg, token, currently_admin):
    # 遮罩下通过用户卡进入产品的口令保存和权限订阅链。
    if pg.get_by_test_id('wm-me').get_attribute('aria-expanded') != 'true':
        pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    name = '口令已设' if currently_admin else '口令'
    pg.locator('.wm-me-pop button').filter(has_text=re.compile('^' + name + '$')).evaluate('(button) => button.click()', timeout=4000)
    token_input = pg.get_by_placeholder('ADMIN_TOKEN（仅本页；刷新或在本标签页跳出后需重输）')
    token_input.evaluate("""(input, next) => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setValue.call(input, next);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }""", token)
    pg.locator('.ant-popover').filter(has=token_input).locator('button').filter(has_text=re.compile(r'^保\s*存$')).evaluate('(button) => button.click()', timeout=4000)
    if token:
        pg.get_by_text('合成·截图登录条目', exact=True).wait_for(state='visible')
        # 收起用户卡，避免遮住编辑入口。
        if pg.get_by_test_id('wm-me').get_attribute('aria-expanded') == 'true':
            pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    else:
        pg.get_by_text('先确认管理员身份', exact=True).wait_for(state='visible')
    check(pg.url == BASE + '/vault', '权限变化应留在凭据库页')


def vault_password_screenshot(pg, options, viewport, errors):
    """真实库的合成条目。成功请求、晚到请求均使用这个实例的真实生成端点。"""
    title = pg.locator(VAULT_GENERATE_TITLE)
    field = pg.locator('.ant-modal:visible input[autocomplete="new-password"]')
    console = []
    evaluated = []
    canaries = cfg.setdefault('vault_canaries', [])
    pg.on('console', lambda message: console.append(message.text))

    def record_password(response):
        check(response.ok, '隔离实例生成请求应成功')
        value = response.json().get('password')
        check(isinstance(value, str) and len(value) == 24, '生成应返回 24 位合成值')
        canaries.append(value)
        return value

    def strength(route):
        # 固定强度提示的像素，并观察旧回包是否触发再次评估。
        evaluated.append(route.request.post_data_json.get('password'))
        route.fulfill(json={'score': 90, 'verdict': 'strong', 'feedback': [], 'bits': 100})

    def open_generator():
        pg.locator(':text-is("生成")').click()
        title.wait_for(state='visible')

    def generate():
        with pg.expect_response(lambda r: r.url == VAULT_GENERATE and r.request.method == 'POST') as reply:
            pg.locator(':text-is("生成并填入")').click()
        value = record_password(reply.value)
        title.wait_for(state='hidden')
        pg.wait_for_function('(value) => document.querySelector(\'input[autocomplete="new-password"]\')?.value === value', arg=value)
        check(field.get_attribute('type') == 'password', '合成值必须只呈现在遮蔽输入框')
        pg.get_by_text('强（90）', exact=True).wait_for(state='visible')
        return value

    def snap():
        open_generator()
        pg.mouse.move(0, 0)
        pg.evaluate('() => document.fonts.ready')
        pg.wait_for_timeout(450)
        return pg.screenshot(**options)

    phase = '生成并截图'
    try:
        pg.route(BASE + '/api/vault/strength', strength)
        first = generate()
        first_png = snap()
        second = generate()
        second_png = snap()
        check(first != second, '截图隔离对照需要两个不同的合成值')
        check(first_png == second_png, '更换同长度合成值后的截图必须相同')

        phase = '截留响应、撤权和恢复'
        pending = []

        def hold(route):
            response = route.fetch()
            pending.append((route, response, record_password(response)))

        pg.route(VAULT_GENERATE, hold, times=1)
        with pg.expect_request(lambda request: request.url == VAULT_GENERATE):
            pg.locator(':text-is("生成并填入")').click()
        deadline = time.monotonic() + 8
        while not pending and time.monotonic() < deadline:
            pg.wait_for_timeout(25)
        check(len(pending) == 1, '生成响应必须在撤权前被截留')
        route, upstream, late = pending[0]
        set_vault_admin(pg, '', currently_admin=True)
        title.wait_for(state='hidden')
        set_vault_admin(pg, cfg['admin_token'], currently_admin=False)
        title.wait_for(state='hidden')
        pg.locator(VAULT_EDIT).click()
        open_generator()
        check(field.input_value() == '', '恢复权限后的表单应等候新输入')
        with pg.expect_response(lambda r: r.url == VAULT_GENERATE) as released:
            route.fulfill(response=upstream)
        check(released.value.ok and released.value.json().get('password') == late,
              '迟到的成功回包必须实际送达浏览器')
        pg.wait_for_timeout(450)
        check(title.is_visible() and field.input_value() == '' and late not in evaluated,
              '旧回包不得填入恢复权限后的表单或关闭新弹窗')

        phase = '错误提示和日志隔离'
        pg.route(VAULT_GENERATE, lambda r: r.fulfill(status=503, json={'error': '合成生成失败'}), times=1)
        pg.locator(':text-is("生成并填入")').click()
        pg.get_by_text('合成生成失败', exact=True).wait_for(state='visible')
        visible_text = pg.locator('body').inner_text()
        check(all(value not in visible_text for value in canaries), '合成值出现在页面文本或错误提示中')
        check(all(value not in line for value in canaries for line in console + errors), '合成值出现在浏览器日志中')
        check(all(value.encode() not in png for value in canaries for png in (first_png, second_png)), '合成值出现在截图文件中')
        print(f'  ✓ vault-password-generator@{viewport}: 真实生成并填入、撤权关窗、恢复后重开、迟到回包隔离、截图和错误提示隔离')
        return second_png
    except AssertionError:
        raise
    except Exception as e:
        raise AssertionError(f'{phase}失败（{type(e).__name__}）') from None
    finally:
        # 仅传给父进程扫描原始日志。配置位于一次性目录，不作为产物。
        with open(sys.argv[1], 'w', encoding='utf-8') as out:
            json.dump(cfg, out, ensure_ascii=False)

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
            team = None
            if page['id'] == 'team-seat-unassign':
                team = {'host': 'ab12cd34', 'team': 'ops/canvas/fixture', 'name': '合成团队',
                        'status': 'active', 'can_assign': True, 'in_roster': True,
                        'department': {'id': 'fixture', 'name': '合成部门'}, 'leads': [],
                        'members': [{'seat': 'ops/00000002', 'seat_id': 'seat-worker', 'name': '小算',
                                     'role': 'worker', 'online': True, 'router': False, 'active_items': 0, 'queued': 0,
                                     'assigned_to': {'principal': 'user:fixture', 'display_name': '合成同事'}}]}
            if page['id'] == 'team-seat-assign':
                team = {'host': 'ab12cd34', 'team': 'ops/canvas/fixture', 'name': '合成团队',
                        'status': 'active', 'can_assign': True, 'in_roster': True,
                        'department': {'id': 'fixture', 'name': '合成部门'}, 'leads': [],
                        'assignable': [{'principal': 'user:fixture', 'display_name': '合成同事'}],
                        'members': [{'seat': 'ops/00000002', 'seat_id': 'seat-worker', 'name': '小算',
                                     'role': 'worker', 'online': True, 'router': False, 'active_items': 0, 'queued': 0}]}
            if team is not None:  # 两个席位场景共用：拦截名单接口，收回与分配入口才会渲染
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
            options = dict(full_page=True, animations='disabled', caret='hide', scale='css', mask=masks)
            if page['id'] == 'vault-password-generator':
                try:
                    png = vault_password_screenshot(pg, options, vp['id'], errs)
                    with open(os.path.join(OUT, name), 'wb') as output:
                        output.write(png)
                except AssertionError as e:
                    unsettled.append(name)
                    print(f'  ! {name} 凭据库生成断言失败: {e}')
                except Exception as e:
                    unsettled.append(name)
                    print(f'  ! {name} 凭据库浏览器操作失败: {type(e).__name__}')
            else:
                pg.screenshot(path=os.path.join(OUT, name), **options)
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
