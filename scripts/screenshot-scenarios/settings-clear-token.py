def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    state['requests'] = []

    def health(route):
        response = route.fetch()
        if not response.ok:
            return route.fulfill(response=response)
        route.fulfill(response=response, json={**response.json(), 'uptime_s': 226})

    pg.route(base + '/api/health', health)

    def clear(route):
        if route.request.method != 'DELETE':
            return route.abort()
        state['requests'].append(route.request.method)
        route.fulfill(json={'ok': True})

    pg.route(base + '/api/admin-token', clear)
    pg.route(base + '/api/admin-token/state', lambda route: route.fulfill(json={
        'source': 'none' if state['requests'] else 'db', 'settable': True,
    }))


def after_screenshot(env):
    pg, state = env['pg'], env['state']
    dialog = pg.get_by_role('dialog').filter(has=pg.get_by_test_id('settings-clear-token-submit'))
    opener = pg.get_by_test_id('settings-clear-token-open')
    dialog.get_by_role('button', name='取消', exact=True).click()
    dialog.wait_for(state='hidden')
    assert state['requests'] == [], '取消不应清除口令'

    opener.click()
    dialog.get_by_test_id('settings-clear-token-submit').click()
    dialog.wait_for(state='hidden')
    pg.get_by_text('未设置 · 控制面休眠', exact=True).wait_for()
    opener.wait_for(state='hidden')
    assert state['requests'] == ['DELETE'], '确认应只清除一次'
    print(f"  ✓ {env['name']} 取消零请求、确认单次清除并刷新状态")
