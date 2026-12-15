def setup(env):
    pg, base = env['pg'], env['base']
    pg.route(base + '/api/local-accounts', lambda route: route.fulfill(json={
        'accounts': [{
            'username': 'shot-member', 'display_name': '合成成员', 'pending': False,
            'must_change': False, 'locked': False, 'created_by': 'admin-token',
            'created_at': 1796004000000, 'last_login_at': None,
            'principal': 'user:shot-member', 'principal_status': 'active',
        }],
    }) if route.request.method == 'GET' else route.abort())
    pg.route(base + '/api/local-accounts/shot-member/reset-password', lambda route: route.abort())
