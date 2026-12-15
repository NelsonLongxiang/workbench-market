def setup(env):
    pg, base = env['pg'], env['base']
    pg.route(base + '/api/areas', lambda route: route.fulfill(json={
        'areas': [], 'can': {'create': False, 'migrate': True, 'assign_lead': False},
    }) if route.request.method == 'GET' else route.abort())
    pg.route(base + '/api/areas/migrate', lambda route: route.abort())
