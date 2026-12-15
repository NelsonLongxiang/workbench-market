"""#1108 片 D 截图零差异门的浏览器一侧：由 scripts/screenshot-gate-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
口径和 #1199 的 route-baseline-browser.py 一致：管理员口令在每个文档加载前写进 sessionStorage，浏览器时钟钉在 2026-11-30 10:00（上海），zh-CN，
只放行本实例的请求，等转圈和骨架屏退掉再截。另外固定：简体浅色主题、减少动效、设备像素比 1、关动画、藏光标、等字体就绪。
每页每个视口一张整页截图，图名用 config 里给的（shell 页 <页>@<视口>.png，其余 <页>@<布局>@<视口>.png）。遮罩只认配置里逐条写明原因的那几条。没画完的页点名并退出码 1：不裁决不确定的画面。"""
import json, os, re, sys, time, traceback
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

        phase = '错误提示和日志隔离：触发生成 POST'
        error_canary = f'synthetic-vault-generator-503-{viewport}'
        canaries.append(error_canary)
        pg.route(VAULT_GENERATE, lambda r: r.fulfill(status=503, json={'error': error_canary}), times=1)
        with pg.expect_response(lambda r: r.url == VAULT_GENERATE and r.request.method == 'POST') as failed:
            pg.locator(':text-is("生成并填入")').click()
            phase = '错误提示和日志隔离：等待生成 POST 响应'
        check(failed.value.status == 503, '生成失败夹具应返回 503')
        phase = '错误提示和日志隔离：等待固定提示'
        print(f'  · vault-password-generator@{viewport}: 生成 POST 已返回 503，开始等待固定提示', flush=True)
        pg.get_by_text('无法生成密码，请重试', exact=True).wait_for(state='visible')
        check(error_canary not in pg.content(), '生成失败标记出现在页面 DOM 中')
        visible_text = pg.locator('body').inner_text()
        check(all(value not in visible_text for value in canaries), '合成值出现在页面文本或错误提示中')
        check(all(value not in line for value in canaries for line in console + errors), '合成值或生成失败标记出现在浏览器日志中')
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


VAULT_ENTRIES = BASE + '/api/vault/entries'
VAULT_API = re.compile(re.escape(BASE) + r'/api/vault/')


def vault_entry_screenshot_fixture(pg):
    # Keep the baseline picture deterministic and capture it before any secret is entered.
    entry = {'id': 'synthetic-vault-entry', 'title': '合成条目', 'kind': 'login', 'passwordHistoryCount': 0}
    stats = {'total': 1, 'byKind': {'login': 1}, 'byTag': {}, 'withTotp': 0,
             'trashCount': 0, 'favoriteCount': 0, 'expired': 0}

    def handle(route):
        url = route.request.url.split('?', 1)[0]
        if url == BASE + '/api/vault/status':
            return route.fulfill(json={'exists': True, 'unlocked': True, 'path': 'synthetic-vault', 'upstream': 'test'})
        if url == VAULT_ENTRIES and route.request.method == 'GET':
            return route.fulfill(json={'entries': [entry], 'stats': stats})
        return route.abort()

    pg.route(VAULT_API, handle)
    return handle


def check_vault_entry(pg, screenshot_fixture, viewport):
    pg.unroute(VAULT_API, screenshot_fixture)
    pg.reload(wait_until='load')
    dialog = pg.get_by_role('dialog')
    secret = dialog.locator('input[type=password]').first
    title = dialog.get_by_label('标题', exact=True)
    add = pg.get_by_text('新增条目', exact=True)
    save = dialog.get_by_role('button', name=re.compile(r'^保\s*存$'))
    cancel = dialog.get_by_role('button', name=re.compile(r'^取\s*消$'))
    canary = cfg['vault_entry_secret']
    error_canary = cfg['vault_entry_error']
    entry_title = f'合成新增-{viewport}'
    headers = {'X-Admin-Token': cfg['admin_token'], 'Origin': BASE}
    console_leaks = []
    writes = []
    pg.on('console', lambda msg: console_leaks.append(True) if error_canary in msg.text or canary in msg.text else None)

    def track_write(req):
        if req.url.startswith(VAULT_ENTRIES) and req.method in ('POST', 'PUT'):
            writes.append(req.method)

    pg.on('request', track_write)
    add.click()
    secret.fill(canary)
    cancel.click()
    dialog.wait_for(state='hidden')
    add.click()
    assert secret.input_value() == '' and title.input_value() == '', '取消后重开应为空表单'
    title.fill(entry_title)
    secret.fill(canary)

    def refuse_save(route):
        if route.request.method == 'POST':
            return route.fulfill(status=500, json={'error': error_canary})
        return route.fallback()

    pg.route(VAULT_ENTRIES, refuse_save)
    try:
        with pg.expect_response(lambda res: res.url == VAULT_ENTRIES and res.request.method == 'POST') as denied:
            save.click()
        assert denied.value.status == 500, '应收到合成的保存失败响应'
        pg.get_by_text('无法保存凭据，请重试', exact=True).wait_for()
        assert error_canary not in pg.locator('body').inner_text() and dialog.is_visible(), '失败提示不得回显服务端内容'
    finally:
        pg.unroute(VAULT_ENTRIES, refuse_save)

    # The error can render before Ant Design's loading button accepts another click.
    retry_save = save.and_(pg.locator('button:not(.ant-btn-loading)'))
    with pg.expect_response(lambda res: res.url == VAULT_ENTRIES and res.request.method == 'POST') as created:
        retry_save.click()
    assert created.value.status == 201, '真实隔离库新增失败'
    entry_id = created.value.json()['id']
    entry_url = VAULT_ENTRIES + '/' + entry_id
    dialog.wait_for(state='hidden')
    readback = pg.request.get(entry_url, headers=headers)
    assert readback.ok and readback.json().get('password') == canary, '真实隔离库未保存合成值'
    edit = pg.get_by_role('row').filter(has_text=entry_title).get_by_text('编辑', exact=True)
    edit.click()
    title.wait_for()
    assert title.input_value() == entry_title and secret.input_value() == canary, '编辑应加载当前合成条目'
    secret.fill('')
    with pg.expect_response(lambda res: res.url == entry_url and res.request.method == 'PUT') as updated:
        save.click()
    assert updated.value.ok, '真实隔离库编辑失败'
    dialog.wait_for(state='hidden')
    readback = pg.request.get(entry_url, headers=headers)
    assert readback.ok and not readback.json().get('password'), '编辑应清除真实隔离库中的密码字段'
    add.click()
    assert secret.input_value() == '', '保存后重开应为空表单'
    secret.fill(canary)
    pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    pg.locator('.wm-me-pop button').filter(has_text='口令已设').evaluate('(button) => button.click()', timeout=4000)
    token = pg.get_by_placeholder('ADMIN_TOKEN（仅本页；刷新或在本标签页跳出后需重输）')
    token.evaluate("""(input) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }""")
    pg.locator('.ant-popover').filter(has=token).locator('button').filter(has_text=re.compile(r'^保\s*存$')).evaluate('(button) => button.click()', timeout=4000)
    dialog.wait_for(state='hidden')
    pg.get_by_text('先确认管理员身份', exact=True).wait_for()
    assert add.count() == 0 and edit.count() == 0, '同页撤权应移除新增和编辑入口'
    assert writes == ['POST', 'POST', 'PUT'] and pg.url == BASE + '/vault', '撤权后不得多写或跳转'
    assert not console_leaks, '合成凭据或失败标记进入浏览器日志'
    # Keep the original generator fixture as the only entry for subsequent screenshots.
    assert pg.request.delete(entry_url, headers=headers).ok, '合成条目移入回收站失败'
    assert pg.request.delete(BASE + '/api/vault/trash/' + entry_id, headers=headers).ok, '合成条目清理失败'
    print(f'  ✓ vault-entry-editor@{viewport} 真实隔离库新增、编辑、清除；撤权移除入口；失败标记未回显')


def check_mcp_grants_editor(pg, viewport, session_name):
    """授权编辑对话框的同页撤权：清掉管理口令后关窗、入口禁用；恢复后重开是空表单。与 mcp-responsibility 同一口径。"""
    dialog = pg.locator('[role=dialog]').filter(has_text=f'授权编辑：{session_name}')
    entry = pg.locator(f'[data-testid=mcp-grants-edit][data-name="{session_name}"]')
    dialog.locator('[role=combobox]').wait_for(state='visible', timeout=SETTLE_MS)
    pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    pg.locator('.wm-me-pop button').filter(has_text='口令已设').evaluate('(button) => button.click()', timeout=4000)
    token_input = pg.get_by_placeholder('ADMIN_TOKEN（仅本页；刷新或在本标签页跳出后需重输）')
    token_input.evaluate("""(input) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }""")
    pg.locator('.ant-popover').filter(has=token_input).locator('button').filter(has_text=re.compile(r'^保\s*存$')).evaluate('(button) => button.click()', timeout=4000)
    dialog.wait_for(state='hidden', timeout=SETTLE_MS)
    # 撤权后入口必为禁用（按钮仍在，只是不可点）；不再用「或」放宽。
    entry.first.wait_for(state='visible', timeout=SETTLE_MS)
    assert entry.first.is_disabled(), '撤权应关闭弹窗并禁用入口'
    if pg.get_by_test_id('wm-me').get_attribute('aria-expanded') == 'true':
        pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    pg.get_by_placeholder('管理员口令（有管理员授予的站内账号登录后免输）').fill(cfg['admin_token'])
    pg.get_by_role('button', name=re.compile(r'^载\s*入$')).click()
    entry.first.wait_for(state='visible', timeout=SETTLE_MS)
    entry.first.click()
    dialog.wait_for(state='visible', timeout=SETTLE_MS)
    assert dialog.locator('[role=combobox]:visible').count() >= 1, '恢复后重开应能看到工具选择'
    dialog.get_by_role('button', name=re.compile(r'^取\s*消$')).click()
    dialog.wait_for(state='hidden', timeout=SETTLE_MS)
    print(f'  ✓ mcp-grants-editor@{viewport} 同页撤权关窗、禁用入口、恢复后重开')


def password_change_screenshot(pg, options, logs):
    values = cfg['password_change_canaries']
    check(len(values) == 4 and len(set(values)) == 4 and len(set(map(len, values))) == 1,
          '改密截图需要四个不同且等长的合成口令')
    fields = [pg.get_by_test_id(testid) for testid in ('pw-current', 'pw-next', 'pw-confirm')]

    def snap(current, next_value):
        for field, value in zip(fields, (current, next_value, next_value)):
            field.fill(value)
        fields[-1].blur()
        pg.mouse.move(0, 0)
        for field, value in zip(fields, (current, next_value, next_value)):
            check(field.input_value() == value and field.get_attribute('type') == 'password',
                  '三个合成口令字段必须已填且保持遮蔽')
        html = pg.content()
        check(all(value not in html for value in values), '合成口令进入序列化 DOM')
        png = pg.screenshot(**options)
        check(all(value.encode() not in png for value in values), '合成口令进入 PNG 字节')
        return png

    first = snap(*values[:2])
    second = snap(*values[2:])
    check(first == second, '更换等长合成口令后截图不同')
    check(all(value not in line for value in values for line in logs), '合成口令进入浏览器日志')
    return second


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
    ordinary = [page for page in cfg['pages'] if not page.get('seed_mcp_session')]
    seeded_pages = [page for page in cfg['pages'] if page.get('seed_mcp_session')]
    # Both viewports must finish ordinary scenes before a fixture writes to the shared database.
    batches = [(vp, pages) for pages in (ordinary, seeded_pages) if pages for vp in cfg['viewports']]
    seeded_names = set()
    for vp, pages in batches:
        # admin: false 的页另开一个不带管理口令的上下文：本标签页存着口令时 GoFrame 不内嵌（#292 M4），带口令截到的是「暂不内嵌」提示
        with_admin, no_admin = new_ctx(vp, True), new_ctx(vp, False)
        for page in pages:
            ctx = no_admin if page.get('admin') is False else with_admin
            if page.get('person'):  # 业务会话：视图台入口按业务身份判权（见 scripts/lib/screenshot-gate.mjs 的 PAGES）
                ck_name, ck_value = cfg['person_cookie'].split('=', 1)
                ctx.add_cookies([{'name': ck_name, 'value': ck_value, 'url': BASE}])
            pg = ctx.new_page()
            errs = []
            is_vault_entry = page['id'] == 'vault-entry-editor'
            pg.on('pageerror', lambda e: errs.append('凭据库页面脚本错误' if is_vault_entry else str(e)))
            vault_fixture = vault_entry_screenshot_fixture(pg) if is_vault_entry else None
            is_mcp_responsibility = page['id'] == 'mcp-responsibility'
            posts = mcp_responsibility_fixture(pg) if is_mcp_responsibility else []
            if page['id'] == 'personal-token-issue':
                # Capture an empty form. Issuance and one-time display use the real service in personal-tokens-browser.py.
                pg.route(BASE + '/api/owner/personal-tokens', lambda route: route.fulfill(
                    json={'personal_tokens': []}) if route.request.method == 'GET' else route.abort())
            if page['id'] == 'personal-token-revoke':
                pg.route(BASE + '/api/owner/personal-tokens', lambda route: route.fulfill(json={
                    'personal_tokens': [{'id': 'shot-revoke', 'name': '合成演示令牌', 'scopes': [], 'benches': [],
                                         'created_at': 1796004000000, 'expires_at': 4102444800000}],
                }) if route.request.method == 'GET' else route.abort())
            if page['id'] == 'personal-delegation-revoke':
                pg.route(re.compile(re.escape(BASE) + r'/api/person/delegations(?:/[^/?]+)?$'), lambda route: route.fulfill(json={
                    'delegations': [{'id': 'shot-delegation', 'principal_id': 'synthetic', 'seat': '合成助理席位',
                                     'scopes': [], 'benches': [], 'status': 'active',
                                     'created_at': 1796004000000, 'expires_at': 4102444800000}],
                }) if route.request.method == 'GET' else route.abort())

            cockpit_deletes = []
            if page['id'] == 'cockpit-delete':
                cockpit_url = BASE + '/api/cockpits'
                readonly = {'id': 92, 'name': '合成·只读驾驶舱', 'panels': [],
                            'updated_at': '2026-11-30 10:00:00', 'can': {'edit': False}}
                editable = {**readonly, 'id': 91, 'name': '合成·驾驶舱', 'can': {'edit': True}}
                pg.route(cockpit_url, lambda route: route.fulfill(json=[readonly] if cockpit_deletes else [editable, readonly]))

                def delete_cockpit(route):
                    if route.request.method != 'DELETE':
                        return route.abort()
                    cockpit_deletes.append(route.request.url)
                    route.fulfill(json={'ok': True})

                pg.route(cockpit_url + '/91', delete_cockpit)

            if page['id'] == 'work-item-withdraw':
                pg.route(BASE + '/api/work-items/wi-shot-withdraw', lambda route: route.fulfill(json={
                    'item': {'id': 'wi-shot-withdraw', 'title': '合成·待派事项', 'state': 'held',
                             'created_via': 'assistant', 'created_by': 'user:synthetic',
                             'updated_at': '2026-11-29 08:00:00'},
                    'can_withdraw_delegated': True, 'log': [], 'messages': [],
                }) if route.request.method == 'GET' else route.abort())
                pg.route(BASE + '/api/work-items/wi-shot-withdraw/withdraw', lambda route: route.abort())
            if page['id'] == 'account-reject':
                pg.route(BASE + '/api/local-accounts', lambda route: route.fulfill(json={
                    'accounts': [{'username': 'shot-signup', 'display_name': '合成注册者', 'pending': True}],
                }) if route.request.method == 'GET' else route.abort())
                pg.route(BASE + '/api/local-accounts/shot-signup/reject', lambda route: route.abort())
            if page['id'] == 'account-reset-password':
                pg.route(BASE + '/api/local-accounts', lambda route: route.fulfill(json={
                    'accounts': [{
                        'username': 'shot-member', 'display_name': '合成成员', 'pending': False,
                        'must_change': False, 'locked': False, 'created_by': 'admin-token',
                        'created_at': 1796004000000, 'last_login_at': None,
                        'principal': 'user:shot-member', 'principal_status': 'active',
                    }],
                }) if route.request.method == 'GET' else route.abort())
                pg.route(BASE + '/api/local-accounts/shot-member/reset-password', lambda route: route.abort())
            password_change_logs = []
            if page['id'] == 'password-change':
                pg.on('console', lambda message: password_change_logs.append(message.text))
                pg.on('pageerror', lambda error: password_change_logs.append(str(error)))
                # 截图只填写合成值，实际提交由 access-browser.py 验证。
                pg.route(BASE + '/api/auth/me', lambda route: route.fulfill(json={
                    'authenticated': True, 'principal': 'user:shot-password', 'display_name': '合成站内用户',
                    'login': 'shot-password', 'local_account': True, 'local_username': 'shot-password',
                }))
            if page['id'] in ('sop-publish', 'sop-binding-revoke'):
                pg.route(BASE + '/api/sops', lambda route: route.fulfill(json=[{
                    'id': 1, 'slug': 'snapshot-sop', 'title': '合成 SOP', 'status': 'draft',
                    'active_version': 1, 'versions': [], 'kind': 'sop',
                    'created_at': '2026-01-01 00:00:00', 'updated_at': '2026-01-01 00:00:00',
                }]))
            if page['id'] == 'report-review-status':
                pg.route(BASE + '/api/bench-views/' + CARD + '/entry', lambda route: route.fulfill(json={
                    'bench': {'slug': cfg['bench'], 'title': '合成报告台', 'workbench_id': int(CARD)},
                    'version': 1, 'title': '合成报告台', 'default_view': 'overview',
                    'views': [{'key': 'overview', 'title': '概览'}],
                    'can': {'reports': True, 'respond': False, 'rename': False},
                }))
                pg.route(BASE + '/api/bench-views/' + CARD + '/report-review/events', lambda route: route.fulfill(json={'events': []}))
                pg.route(BASE + '/api/bench-views/' + CARD + '/report-review*', lambda route: route.fallback() if '/events' in route.request.url else route.fulfill(json={
                    'columns': [{'id': 'pending', 'name': '待看', 'position': 0}], 'cards': [], 'updated_at': 1,
                    'names': {'dimensions': {}, 'actors': {}}, 'can': {'move': True, 'edit_columns': True},
                }) if route.request.method == 'GET' else route.abort())
            if page['id'] == 'sop-binding-revoke':
                binding = {'id': 17, 'agent_node': 'dsh/1234abcd', 'direction': 'admits', 'mode': 'read',
                           'remote_api_key': '', 'revoked_at': '', 'created_at': '2026-01-01 00:00:00'}
                revoke_requests = []

                def list_bindings(route):
                    if route.request.method != 'GET':
                        return route.abort()
                    return route.fulfill(json=[binding])

                def revoke_binding(route):
                    if route.request.method != 'DELETE':
                        return route.abort()
                    revoke_requests.append(route.request.method)
                    binding['revoked_at'] = '2026-01-01 00:00:01'
                    return route.fulfill(json={'ok': True})

                pg.route(BASE + '/api/bindings?type=sop&slug=snapshot-sop', list_bindings)
                pg.route(BASE + '/api/bindings/17', revoke_binding)
            if page['id'] == 'personal-delegation-issue':
                pg.route(BASE + '/api/person/delegations', lambda route: route.fulfill(
                    json={'delegations': []}) if route.request.method == 'GET' else route.abort())
                pg.route(BASE + '/api/teams/mine', lambda route: route.fulfill(json={'members': [
                    {'assistant': True, 'host': 'ab12cd34', 'team': 'ops/canvas/fixture',
                     'seat': 'ops/0123abcd', 'seat_id': 'fixture', 'name': '合成助理席位'}]}))
            mcp_revoke_requests = []
            if page['id'] == 'mcp-session-revoke':
                revoked = {'id': 81, 'name': '截图会话', 'grants': [], 'revoked_at': None,
                           'last_used_at': None, 'created_at': '2026-11-29T12:00:00Z',
                           'responsibility_kind': 'self', 'responsible_principal': 'user:fixture'}
                for endpoint, response in {
                    'tools': [], 'upstreams': [], 'calls?limit=100': [], 'access-requests?status=pending': [],
                    'responsibilities/mine': {'proposals': []},
                }.items():
                    def respond(route, request, reply=response):
                        route.fulfill(json=reply)
                    pg.route(BASE + '/api/mcp/' + endpoint, respond)

                def revoke_sessions(route):
                    if route.request.method != 'GET':
                        return route.abort()
                    return route.fulfill(json=[revoked])

                def revoke_session(route):
                    if route.request.method != 'DELETE':
                        return route.abort()
                    mcp_revoke_requests.append(route.request.method)
                    revoked['revoked_at'] = '2026-01-01 00:00:01'
                    return route.fulfill(json={'ok': True})

                pg.route(BASE + '/api/mcp/sessions', revoke_sessions)
                pg.route(BASE + '/api/mcp/sessions/81', revoke_session)
            if page.get('mcp_decision_fixture'):
                # Stable read-only fixture shared by the baseline and candidate captures.
                pg.route(BASE + '/api/bench-views/' + cfg['bench'] + '/mcp-grants', lambda route: route.fulfill(json={
                    'bench': {'slug': cfg['bench'], 'title': '合成·截图台'},
                    'can': {'decide': True}, 'grants': [], 'log': [],
                    'requests': [{'id': 1, 'session': '截图会话', 'status': 'pending',
                                  'tools': [{'name': 'dataset_list', 'category': 'read'}],
                                  'reason': '合成申请', 'created_at': 1796004000000}],
                }))
            if page['id'] == 'report-subject-names':
                report_base = BASE + '/api/bench-views/' + CARD
                pg.route(report_base + '/entry', lambda route: route.fulfill(json={
                    'bench': {'slug': cfg['bench'], 'title': '合成·报告台', 'workbench_id': int(CARD)},
                    'version': 1, 'views': [{'key': 'overview', 'title': '总览'}],
                    'can': {'reports': True},
                }) if route.request.method == 'GET' else route.abort())
                pg.route(re.compile(re.escape(report_base + '/report-review') + r'(?:\?.*)?$'), lambda route: route.fulfill(json={
                    'columns': [{'id': 'pending', 'name': '待看', 'position': 0}], 'cards': [], 'updated_at': 1,
                    'names': {'dimensions': {}, 'actors': {}}, 'can': {'move': True, 'edit_columns': True},
                }) if route.request.method == 'GET' else route.abort())
                pg.route(report_base + '/report-review/events', lambda route: route.fulfill(json={'events': []}))
                pg.route(report_base + '/report-subject-names', lambda route: route.fulfill(json={
                    'names': [{'subject': 'item:7', 'display_name': '合成登记对象'}],
                }) if route.request.method == 'GET' else route.abort())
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
            session_name = page.get('seed_mcp_session')
            if session_name and session_name not in seeded_names:
                seeded = ctx.request.post(BASE + '/api/mcp/sessions', headers={'x-admin-token': cfg['admin_token'], 'sec-fetch-site': 'same-origin'}, data={'name': session_name})
                if not seeded.ok:
                    raise RuntimeError('seed mcp session failed: HTTP %s' % seeded.status)
                seeded_names.add(session_name)
            pg.goto(BASE + fill(page['url']), wait_until='load')
            pg.wait_for_timeout(500)
            try: pg.wait_for_function(SETTLED, timeout=SETTLE_MS)
            except Exception:
                unsettled.append('%s@%s' % (page['id'], vp['id']))
                print('  ! 没画完（%d 毫秒内转圈或骨架屏未退）：%s@%s' % (SETTLE_MS, page['id'], vp['id']))
            if page.get('pre_click'):
                pg.locator(page['pre_click']).click()
            if page['id'] == 'mcp-grants-editor':
                pg.locator('[data-testid=mcp-grants-edit]').first.wait_for(state='visible')
            if page['id'] in ('sop-publish', 'sop-binding-revoke'):
                pg.get_by_role('row').filter(has_text='合成 SOP').get_by_role('button', name='更多操作').click()
            if page['id'] == 'sop-binding-revoke':
                pg.get_by_text('网络暴露', exact=True).click()
                pg.get_by_test_id('sop-binding-admin-token').fill('synthetic-binding-token')
                pg.get_by_role('button', name='载入绑定').click()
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
            elif page['id'] == 'password-change':
                try:
                    png = password_change_screenshot(pg, options, password_change_logs)
                    with open(os.path.join(OUT, name), 'wb') as output:
                        output.write(png)
                    print(f'  ✓ {name} 已填值，DOM 与浏览器日志无原文，等长换值截图一致')
                except AssertionError as error:
                    unsettled.append(name)
                    print(f'  ! {name} 改密快照断言失败：{error}')
                except Exception as error:
                    unsettled.append(name)
                    print(f'  ! {name} 改密截图操作失败：{type(error).__name__}')
            else:
                if is_vault_entry:
                    password = pg.get_by_role('dialog').locator('input[type=password]').first
                    assert password.input_value() == '', '凭据截图只能使用空白表单'
                pg.screenshot(path=os.path.join(OUT, name), **options)
                if page['id'] == 'mcp-grants-editor' and cfg.get('verify_mcp_responsibility'):
                    try: check_mcp_grants_editor(pg, vp['id'], session_name)
                    except Exception as e:
                        unsettled.append(name)
                        print(f'  ! {name} 授权编辑浏览器断言失败：{e}')
            if page['id'] == 'sop-binding-revoke':
                modal = pg.get_by_role('dialog', name='撤销绑定 17？')
                confirm = modal.get_by_test_id('sop-binding-revoke-confirm')
                modal.get_by_role('button', name='取消', exact=True).click()
                modal.wait_for(state='hidden')
                assert revoke_requests == [], '取消不能发出撤销请求'
                pg.get_by_test_id('sop-binding-revoke-open').click()
                confirm.click()
                modal.wait_for(state='hidden')
                pg.get_by_role('row').filter(has_text='dsh/1234abcd').get_by_text('已撤销', exact=True).wait_for()
                assert revoke_requests == ['DELETE'], '确认必须撤销一次并刷新绑定列表'
                print(f"  ✓ sop-binding-revoke@{vp['id']} 取消不写入，确认后刷新为已撤销")
            if page['id'] == 'mcp-session-revoke':
                modal = pg.get_by_role('dialog', name='吊销 截图会话？')
                modal.get_by_role('button', name='取消', exact=True).click()
                modal.wait_for(state='hidden')
                assert mcp_revoke_requests == [], '取消不能发出吊销请求'
                pg.get_by_test_id('mcp-session-revoke-open').click()
                modal.get_by_test_id('mcp-session-revoke-confirm').click()
                modal.wait_for(state='hidden')
                pg.get_by_role('row').filter(has_text='截图会话').get_by_text('留审计', exact=True).wait_for()
                assert mcp_revoke_requests == ['DELETE'], '确认必须软吊销一次并保留审计行'
                print(f"  ✓ mcp-session-revoke@{vp['id']} 取消不写入，确认后软吊销并保留审计行")
            if is_mcp_responsibility and cfg.get('verify_mcp_responsibility'):
                try: check_mcp_responsibility(pg, page['expect'], posts, vp['id'])
                except Exception as e:
                    unsettled.append(name)
                    print(f'  ! {name} 提议责任人浏览器断言失败：{e}')
            if is_vault_entry and cfg.get('verify_vault_entry'):
                try: check_vault_entry(pg, vault_fixture, vp['id'])
                except Exception as error:
                    unsettled.append(name)
                    line = next((frame.lineno for frame in traceback.extract_tb(error.__traceback__) if frame.name == 'check_vault_entry'), 0)
                    print(f'  ! {name} 凭据表单浏览器断言失败（第 {line} 行，{type(error).__name__}）')
            if page['id'] == 'cockpit-delete':
                try:
                    dialog = pg.get_by_role('dialog')
                    opens = pg.get_by_test_id('cockpit-delete-open')
                    assert opens.count() == 1, '只读驾驶舱不应出现删除入口'
                    dialog.get_by_role('button', name='取消', exact=True).click()
                    dialog.wait_for(state='hidden')
                    assert not cockpit_deletes, '取消不应发送删除请求'
                    opens.click()
                    dialog.get_by_test_id('cockpit-delete-submit').click()
                    dialog.wait_for(state='hidden')
                    opens.wait_for(state='hidden')
                    pg.get_by_text('合成·只读驾驶舱', exact=True).wait_for(state='visible')
                    assert cockpit_deletes == [cockpit_url + '/91'], '确认应只删除目标驾驶舱一次'
                    print(f"  ✓ cockpit-delete@{vp['id']} 取消不请求、确认只删除一次、只读项保留")
                except Exception as error:
                    unsettled.append(name)
                    print(f'  ! {name} 删除驾驶舱断言失败：{error}')
            if errs: errors_seen.append((name, errs[:2]))
            index.append({'name': name, 'finalPath': pg.url.replace(BASE, '').split('?')[0].replace('/' + APP_CARD, '/{app_card}').replace('/' + APP + '/', '/{app}/').replace('/' + CARD, '/{card}')})
            pg.close()
            if page.get('person'): ctx.clear_cookies()
        with_admin.close(); no_admin.close()
    b.close()
json.dump(index, open(os.path.join(OUT, 'index.json'), 'w'), ensure_ascii=False, indent=2)
for name, errs in errors_seen: print('  ! 未捕获的脚本错误', name, errs)
sys.exit(1 if unsettled else 0)
