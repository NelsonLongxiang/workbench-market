def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    team = {'host': 'ab12cd34', 'team': 'ops/canvas/gone', 'name': '合成·拆掉的团队', 'status': 'claimable', 'members': [], 'leads': [], 'areas': [],
            'roster_stale': True, 'roster_stale_for_minutes': 3000}
    teams = state['teams'] = {'departments': [], 'unclaimed': [team], 'can': {'release': True, 'claim': True}}
    state['released'] = []
    pg.route(base + '/api/teams', lambda route: route.fulfill(json=teams))

    def release(route):
        state['released'].append(route.request.post_data_json)
        teams['unclaimed'] = []
        route.fulfill(json={'ok': True})

    pg.route(base + '/api/teams/release', release)


def verify(env):
    pg, released = env['pg'], env['state']['released']
    opener, dialog = pg.get_by_test_id('team-remove-open'), pg.get_by_role('dialog')
    dialog.locator('.ant-modal-close').click()
    dialog.wait_for(state='hidden')
    assert released == [], '关掉不应发请求'
    opener.click()
    dialog.get_by_test_id('team-remove-confirm').click()
    opener.wait_for(state='hidden')
    assert released == [{'host': 'ab12cd34', 'team': 'ops/canvas/gone', 'remove': True}], f'确认应只发一次：{released}'
    return '关掉不发请求，确认只移除这一个'
