import re


def setup(env):
    pg, base, cfg, card = env['pg'], env['base'], env['cfg'], env['cfg']['card']
    report_base = base + '/api/bench-views/' + card
    pg.route(report_base + '/entry', lambda route: route.fulfill(json={
        'bench': {'slug': cfg['bench'], 'title': '合成·报告台', 'workbench_id': int(card)},
        'version': 1, 'views': [{'key': 'overview', 'title': '总览'}],
        'can': {'reports': True},
    }) if route.request.method == 'GET' else route.abort())
    pg.route(re.compile(re.escape(report_base + '/report-review') + r'(?:\?.*)?$'), lambda route: route.fulfill(json={
        'columns': [{'id': 'pending', 'name': '待看', 'position': 0}], 'cards': [], 'updated_at': 1,
        'names': {'dimensions': {}, 'actors': {}}, 'can': {'move': True, 'edit_columns': True},
    }) if route.request.method == 'GET' else route.abort())
    pg.route(report_base + '/report-review/events', lambda route: route.fulfill(json={'events': []}))
    pg.route(report_base + '/report-subject-names', lambda route: route.fulfill(json={
        'names': [{'subject': 'item:7', 'display_name': '合成登记对象'}],
    }) if route.request.method == 'GET' else route.abort())
