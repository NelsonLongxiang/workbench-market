from _helpers import pin_health_uptime


def setup(env):
    pg, base = env['pg'], env['base']
    pin_health_uptime(env)
    pg.route(base + '/api/person/delegations', lambda route: route.fulfill(
        json={'delegations': []}) if route.request.method == 'GET' else route.abort())
    pg.route(base + '/api/teams/mine', lambda route: route.fulfill(json={'members': [
        {'assistant': True, 'host': 'ab12cd34', 'team': 'ops/canvas/fixture',
         'seat': 'ops/0123abcd', 'seat_id': 'fixture', 'name': '合成助理席位'}]}))
