"""workbench-disable: 停用工作台确认框（#1108 片 D，#1548）。

详情页读一个合成台，点击「停用」后截图确认框。写请求一律中止，截图门不产生停用副作用。
"""

WORKBENCH_ID = 987654321


def setup(env):
    pg, base = env['pg'], env['base']
    shot = {'id': WORKBENCH_ID, 'name': '合成·截图台', 'category': 'tools', 'url': base + '/shot', 'enabled': True,
            'last_status': 'up', 'last_checked_at': '2026-12-15 08:00:00', 'tags': [], 'description': '合成·截图用', 'icon': ''}
    pg.route(base + '/api/workbenches/' + str(WORKBENCH_ID),
             lambda route: route.fulfill(json=shot) if route.request.method == 'GET' else route.abort())
