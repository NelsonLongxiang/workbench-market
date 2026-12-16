from _helpers import pin_health_uptime


def setup(env):
    pg, base = env['pg'], env['base']
    pin_health_uptime(env)
    pg.route(base + '/api/owner/personal-tokens', lambda route: route.fulfill(json={
        'personal_tokens': [{'id': 'shot-revoke', 'name': '合成演示令牌', 'scopes': [], 'benches': [],
                             'created_at': 1796004000000, 'expires_at': 4102444800000}],
    }) if route.request.method == 'GET' else route.abort())
