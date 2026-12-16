"""Shared read-only fixture helpers for per-scene screenshot gate modules."""


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def route_mcp_decision_fixture(env):
    """Stable read-only fixture shared by bench-mcp-approve and bench-mcp-reject."""
    pg, base, cfg = env['pg'], env['base'], env['cfg']
    pg.route(base + '/api/bench-views/' + cfg['bench'] + '/mcp-grants', lambda route: route.fulfill(json={
        'bench': {'slug': cfg['bench'], 'title': '合成·截图台'},
        'can': {'decide': True}, 'grants': [], 'log': [],
        'requests': [{'id': 1, 'session': '截图会话', 'status': 'pending',
                      'tools': [{'name': 'dataset_list', 'category': 'read'}],
                      'reason': '合成申请', 'created_at': 1796004000000}],
    }))


def route_sops_fixture(env):
    pg, base = env['pg'], env['base']
    pg.route(base + '/api/sops', lambda route: route.fulfill(json=[{
        'id': 1, 'slug': 'snapshot-sop', 'title': '合成 SOP', 'status': 'draft',
        'active_version': 1, 'versions': [], 'kind': 'sop',
        'created_at': '2026-01-01 00:00:00', 'updated_at': '2026-01-01 00:00:00',
    }]))


def route_team_fixture(env, team):
    """两个席位场景共用：拦截名单接口，收回与分配入口才会渲染。"""
    pg, base = env['pg'], env['base']
    pg.route(base + '/api/teams', lambda route: route.fulfill(json={
        'departments': [{'id': 'fixture', 'name': '合成部门', 'teams': [team]}],
    }))


def pin_dataset_write_timestamp(env):
    """Keep the seeded write row stable behind the dataset dialogs."""
    pg, base, cfg = env['pg'], env['base'], env['cfg']

    def writes(route):
        response = route.fetch()
        if not response.ok:
            return route.fulfill(response=response)
        body = response.json()
        for row in body['writes']:
            row['at'] = 1796004000000
        route.fulfill(response=response, json=body)

    pg.route(base + '/api/bench-views/' + cfg['bench'] + '/datasets/runs/writes', writes)
