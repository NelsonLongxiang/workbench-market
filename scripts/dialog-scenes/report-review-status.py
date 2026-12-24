def setup(env):
    pg, base, cfg, card = env['pg'], env['base'], env['cfg'], env['cfg']['card']
    pg.route(base + '/api/bench-views/' + card + '/entry', lambda route: route.fulfill(json={
        'bench': {'slug': cfg['bench'], 'title': '合成报告台', 'workbench_id': int(card)},
        'version': 1, 'title': '合成报告台', 'default_view': 'overview',
        'views': [{'key': 'overview', 'title': '概览'}],
        'can': {'reports': True, 'respond': False, 'rename': False},
    }))
    pg.route(base + '/api/bench-views/' + card + '/report-review/events', lambda route: route.fulfill(json={'events': []}))
    pg.route(base + '/api/bench-views/' + card + '/report-review*', lambda route: route.fallback() if '/events' in route.request.url else route.fulfill(json={
        'columns': [{'id': 'pending', 'name': '待看', 'position': 0}], 'cards': [], 'updated_at': 1,
        'names': {'dimensions': {}, 'actors': {}}, 'can': {'move': True, 'edit_columns': True},
    }) if route.request.method == 'GET' else route.abort())
