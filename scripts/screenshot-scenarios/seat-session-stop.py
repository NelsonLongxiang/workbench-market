from _helpers import route_team_fixture


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    person = {'principal': 'user:fixture', 'display_name': '合成同事'}
    target = {'host': 'ab12cd34', 'team': 'ops/canvas/fixture',
              'seat': 'ops/00000002', 'seat_id': 'seat-worker'}
    team = {'host': target['host'], 'team': target['team'], 'name': '合成团队',
            'status': 'active', 'in_roster': True, 'leads': [],
            'members': [{'seat': target['seat'], 'seat_id': target['seat_id'], 'name': '合成席位',
                         'role': 'worker', 'online': True, 'router': False, 'active_items': 0,
                         'queued': 1, 'assigned_to': person}]}
    route_team_fixture(env, team)
    pg.route(base + '/api/teams/mine', lambda route: route.fulfill(json={
        'principal': person['principal'], 'teams': [], 'members': [target],
    }))
    state['target'], state['writes'] = target, []

    def seat_session(route):
        if route.request.method == 'POST':
            state['writes'].append(route.request.post_data_json)
            route.fulfill(json={'ok': True, 'stopped': True})
        else:
            route.fulfill(json={'ok': True, 'from': 0, 'to': 1, 'total': 1, 'stale': False,
                                'entries': [{'i': 0, 'role': 'assistant', 'text': '合成会话内容'}]})

    pg.route(base + '/api/teams/seat-session*', seat_session)


def after_screenshot(env):
    pg, state = env['pg'], env['state']
    writes = state['writes']
    confirmation = pg.get_by_role('dialog', name='停止当前轮？')
    confirmation.get_by_role('button', name='取消').click()
    confirmation.wait_for(state='hidden')
    assert not writes, '打开和取消确认时应发送零次 POST'

    pg.get_by_test_id('seat-session-stop-open').click()
    # 同一轮事件重复触发确认，验证同步防重入。
    confirmation.get_by_test_id('seat-session-stop-confirm').evaluate('(button) => { button.click(); button.click(); }')
    confirmation.wait_for(state='hidden')
    pg.get_by_test_id('seat-session-action-result').get_by_text('队列保留', exact=False).wait_for()
    assert len(writes) == 1, f'确认应只发送一次 POST，实际 {len(writes)} 次'
    actual = dict(writes[0])
    request_id = actual.pop('request_id', None)
    assert request_id and actual == {**state['target'], 'action': 'stop'}, f'停止请求字段不符：{actual}'
    print(f"  ✓ seat-session-stop@{env['vp']['id']} 取消零请求、重复点击只提交一次、队列保留")
