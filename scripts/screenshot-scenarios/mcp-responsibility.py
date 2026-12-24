import re


def mcp_responsibility_fixture(pg, base):
    proposal_url = base + '/api/mcp/sessions/81/responsibility-proposals'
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
        pg.route(base + '/api/mcp/' + endpoint, respond(body))

    def submit(route):
        posts.append(route.request.post_data_json)
        route.fulfill(status=201, json={'id': 17})

    pg.route(proposal_url, submit)
    who = lambda name, label: {'id': 'user:' + name, 'kind': 'person', 'display_name': label, 'owner': False, 'status': 'active'}
    pg.route(base + '/api/principals', respond({'principals': [who('discarded-fixture', '合成同事甲'), who('proposed-fixture', '合成同事乙')]}))
    return posts, proposal_url


def pick(pg, label):
    pg.get_by_test_id('mcp-responsibility-person').click()
    pg.wait_for_timeout(300)
    pg.locator('.ant-select-dropdown:visible .ant-select-item-option', has_text=label).click()


def check_mcp_responsibility(pg, selector, posts, viewport, base, cfg, proposal_url):
    title = pg.locator(selector)
    trigger = pg.get_by_test_id('mcp-owner-open')
    ok = pg.locator('.ant-modal:visible').get_by_role('button', name=re.compile(r'^提\s*交$'))
    pick(pg, '合成同事甲')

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
    assert trigger.is_disabled() and posts == [] and pg.url == base + '/mcp-gateways', '撤权应关窗、禁用入口并丢弃草稿'

    if pg.get_by_test_id('wm-me').get_attribute('aria-expanded') == 'true':
        pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    pg.get_by_placeholder('管理员口令（有管理员授予的站内账号登录后免输）').fill(cfg['admin_token'])
    pg.get_by_role('button', name=re.compile(r'^载\s*入$')).click()
    trigger.click()
    title.wait_for(state='visible')
    assert '合成同事甲' not in pg.locator('.ant-modal:visible').inner_text() and ok.is_disabled(), '恢复后重开应是空白表单'
    pick(pg, '合成同事乙')
    with pg.expect_response(lambda response: response.url == proposal_url) as submitted:
        ok.click()
    assert submitted.value.status == 201 and posts == [{'principal': 'user:proposed-fixture'}], '应只向合成旧会话提交一次当前值'
    title.wait_for(state='hidden')
    print(f'  ✓ mcp-responsibility@{viewport} 同页撤权关窗、恢复后重开、单次提交')


def setup(env):
    posts, proposal_url = mcp_responsibility_fixture(env['pg'], env['base'])
    env['state']['posts'] = posts
    env['state']['proposal_url'] = proposal_url


def before_screenshot(env):
    env['pg'].mouse.move(0, 0)


def after_screenshot(env):
    cfg = env['cfg']
    if not cfg.get('verify_mcp_responsibility'):
        return
    pg, page, vp, name, unsettled, state = env['pg'], env['page'], env['vp'], env['name'], env['unsettled'], env['state']
    try:
        check_mcp_responsibility(pg, page['expect'], state['posts'], vp['id'], env['base'], cfg, state['proposal_url'])
    except Exception as e:
        unsettled.append(name)
        print(f'  ! {name} 提议责任人浏览器断言失败：{e}')
