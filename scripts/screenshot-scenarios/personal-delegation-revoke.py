import re

from _helpers import pin_health_uptime


def setup(env):
    pg, base = env['pg'], env['base']
    pin_health_uptime(env)
    pg.route(re.compile(re.escape(base) + r'/api/person/delegations(?:/[^/?]+)?$'), lambda route: route.fulfill(json={
        'delegations': [{'id': 'shot-delegation', 'principal_id': 'synthetic', 'seat': '合成助理席位',
                         'scopes': [], 'benches': [], 'status': 'active',
                         'created_at': 1796004000000, 'expires_at': 4102444800000}],
    }) if route.request.method == 'GET' else route.abort())
