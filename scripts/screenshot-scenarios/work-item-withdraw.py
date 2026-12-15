def setup(env):
    pg, base = env['pg'], env['base']
    pg.route(base + '/api/work-items/wi-shot-withdraw', lambda route: route.fulfill(json={
        'item': {'id': 'wi-shot-withdraw', 'title': '合成·待派事项', 'state': 'held',
                 'created_via': 'assistant', 'created_by': 'user:synthetic',
                 'updated_at': '2026-11-29 08:00:00'},
        'can_withdraw_delegated': True, 'log': [], 'messages': [],
    }) if route.request.method == 'GET' else route.abort())
    pg.route(base + '/api/work-items/wi-shot-withdraw/withdraw', lambda route: route.abort())
