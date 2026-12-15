import os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _helpers import route_team_fixture


def setup(env):
    team = {'host': 'ab12cd34', 'team': 'ops/canvas/fixture', 'name': '合成团队',
            'status': 'active', 'can_assign': True, 'in_roster': True,
            'department': {'id': 'fixture', 'name': '合成部门'}, 'leads': [],
            'members': [{'seat': 'ops/00000002', 'seat_id': 'seat-worker', 'name': '小算',
                         'role': 'worker', 'online': True, 'router': False, 'active_items': 0, 'queued': 0,
                         'assigned_to': {'principal': 'user:fixture', 'display_name': '合成同事'}}]}
    route_team_fixture(env, team)
