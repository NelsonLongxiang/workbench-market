def setup(env):
    pg, base = env['pg'], env['base']
    pg.route(base + '/api/local-accounts', lambda route: route.fulfill(json={
        'accounts': [{'username': 'shot-signup', 'display_name': '合成注册者', 'pending': True}],
    }) if route.request.method == 'GET' else route.abort())
    pg.route(base + '/api/local-accounts/shot-signup/reject', lambda route: route.abort())
