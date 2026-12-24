import re

from _helpers import set_admin_token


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


def setup(env):
    env['state']['posts'], env['state']['proposal_url'] = mcp_responsibility_fixture(env['pg'], env['base'])


def verify(env):
    """开着弹窗清掉管理口令：关窗、入口停用、草稿丢掉；重输以后再开是空表单，只提交一次当前选的人。"""
    pg, posts = env['pg'], env['state']['posts']
    title, trigger = pg.locator(env['scene']['expect']), pg.get_by_test_id('mcp-owner-open')
    ok = pg.locator('.ant-modal:visible').get_by_role('button', name=re.compile(r'^提\s*交$'))
    pick(pg, '合成同事甲')
    set_admin_token(env, '')
    title.wait_for(state='hidden')
    assert trigger.is_disabled() and posts == [] and pg.url == env['base'] + '/mcp-gateways', '撤权应关窗、禁用入口并丢弃草稿'
    pg.get_by_placeholder('管理员口令（有管理员授予的站内账号登录后免输）').fill(env['cfg']['admin_token'])
    pg.get_by_role('button', name=re.compile(r'^载\s*入$')).click()
    trigger.click()
    title.wait_for(state='visible')
    assert '合成同事甲' not in pg.locator('.ant-modal:visible').inner_text() and ok.is_disabled(), '恢复后重开应是空白表单'
    pick(pg, '合成同事乙')
    with pg.expect_response(lambda response: response.url == env['state']['proposal_url']) as submitted:
        ok.click()
    assert submitted.value.status == 201 and posts == [{'principal': 'user:proposed-fixture'}], '应只向合成旧会话提交一次当前值'
    title.wait_for(state='hidden')
    return '撤权关窗，恢复后重开是空表单，只提交一次'
