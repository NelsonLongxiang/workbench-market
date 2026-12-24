def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    mcp_revoke_requests = []
    state['mcp_revoke_requests'] = mcp_revoke_requests
    revoked = {'id': 81, 'name': '截图会话', 'grants': [], 'revoked_at': None,
               'last_used_at': None, 'created_at': '2026-11-29T12:00:00Z',
               'responsibility_kind': 'self', 'responsible_principal': 'user:fixture'}
    for endpoint, response in {
        'tools': [], 'upstreams': [], 'calls?limit=100': [], 'access-requests?status=pending': [],
        'responsibilities/mine': {'proposals': []},
    }.items():
        def respond(route, request, reply=response):
            route.fulfill(json=reply)
        pg.route(base + '/api/mcp/' + endpoint, respond)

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

    pg.route(base + '/api/mcp/sessions', revoke_sessions)
    pg.route(base + '/api/mcp/sessions/81', revoke_session)


def open_more(pg):
    pg.get_by_role('row').filter(has_text='截图会话').get_by_role('button', name='更多操作').click()
    pg.wait_for_timeout(300)


def before_click(env):
    open_more(env['pg'])


def after_screenshot(env):
    pg, vp, state = env['pg'], env['vp'], env['state']
    mcp_revoke_requests = state['mcp_revoke_requests']
    modal = pg.get_by_role('dialog', name='吊销 截图会话？')
    modal.get_by_role('button', name='取消', exact=True).click()
    modal.wait_for(state='hidden')
    assert mcp_revoke_requests == [], '取消不能发出吊销请求'
    open_more(pg)
    pg.get_by_role('menuitem', name='吊销').click()
    modal.get_by_test_id('mcp-session-revoke-confirm').click()
    modal.wait_for(state='hidden')
    pg.get_by_test_id('mcp-session-parts-revoked').click()
    pg.get_by_role('row').filter(has_text='截图会话').get_by_text('已吊销', exact=True).wait_for()
    assert mcp_revoke_requests == ['DELETE'], '确认必须软吊销一次，「已吊销」里还看得到它'
    print(f"  ✓ mcp-session-revoke@{vp['id']} 取消不写入，确认后软吊销并保留审计行")
