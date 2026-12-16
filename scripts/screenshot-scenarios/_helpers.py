"""Shared read-only fixture helpers for per-scene screenshot gate modules."""
import re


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


def pin_health_uptime(env):
    """Keep /api/health uptime_s stable on /settings scenes."""
    pg, base = env['pg'], env['base']

    def health(route):
        response = route.fetch()
        if not response.ok:
            return route.fulfill(response=response)
        route.fulfill(response=response, json={**response.json(), 'uptime_s': 226})

    pg.route(base + '/api/health', health)


def pin_workbench_checked_at(env):
    """Keep /api/workbenches last_checked_at stable across UTC day boundaries."""
    pg, base = env['pg'], env['base']

    def workbenches(route):
        if route.request.method != 'GET':
            return route.continue_()
        response = route.fetch()
        if not response.ok:
            return route.fulfill(response=response)
        body = response.json()
        if isinstance(body, list):
            for row in body:
                if isinstance(row, dict) and row.get('last_checked_at'):
                    row['last_checked_at'] = '2026-12-15 08:00:00'
        route.fulfill(response=response, json=body)

    pg.route(re.compile(re.escape(base) + r'/api/workbenches(?:\?.*)?$'), workbenches)


def pin_vault_entry_timestamps(env):
    """Keep seeded vault entry timestamps stable behind the password generator modal."""
    pg, base = env['pg'], env['base']

    def entries(route):
        if route.request.method != 'GET':
            return route.continue_()
        response = route.fetch()
        if not response.ok:
            return route.fulfill(response=response)
        body = response.json()
        if isinstance(body, dict) and isinstance(body.get('entries'), list):
            for entry in body['entries']:
                if isinstance(entry, dict):
                    if entry.get('updatedAt'):
                        entry['updatedAt'] = 1797321600000
                    if entry.get('createdAt'):
                        entry['createdAt'] = 1797321600000
        route.fulfill(response=response, json=body)

    pg.route(re.compile(re.escape(base) + r'/api/vault/entries(?:\?.*)?$'), entries)
