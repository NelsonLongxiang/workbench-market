import json


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    state['writes'] = writes = []
    upstream = {'prefix': 'fixture', 'kind': 'http', 'url': 'https://example.invalid/mcp', 'enabled': True}
    for endpoint in ('tools', 'sessions', 'calls?limit=100', 'access-requests?status=pending'):
        pg.route(base + '/api/mcp/' + endpoint, lambda route: route.fulfill(json=[]))
    pg.route(base + '/api/mcp/responsibilities/mine', lambda route: route.fulfill(json={'proposals': []}))

    def handle(route):
        if route.request.method == 'GET':
            return route.fulfill(json=[] if writes else [upstream])
        if route.request.method == 'PUT':
            writes.append(json.loads(route.request.post_data))
            return route.fulfill(json={'ok': True})
        return route.abort()

    pg.route(base + '/api/mcp/upstreams', handle)


def before_click(env):
    env['pg'].get_by_role('tab', name='上游聚合', exact=False).click()


def after_screenshot(env):
    pg = env['pg']
    writes = env['state']['writes']
    dialog = pg.get_by_role('dialog', name='移除上游 fixture？')
    dialog.get_by_role('button', name='取消', exact=True).click()
    dialog.wait_for(state='hidden')
    assert not writes, '取消应发送零次 PUT'
    pg.get_by_role('button', name='移除', exact=True).click()
    dialog.get_by_role('button', name='移除', exact=True).click()
    dialog.wait_for(state='hidden')
    pg.get_by_role('row').filter(has_text='fixture').wait_for(state='hidden')
    assert writes == [{'upstreams': []}], '确认应只提交一次移除'
    print(f"  ✓ {env['name']} 取消零请求、确认只提交一次")
