def setup(env):
    pg, state = env['pg'], env['state']
    state['logs'] = []
    pg.on('console', lambda message: state['logs'].append(message.text))
    # 这里只填合成值，真提交由 access-browser.py 验
    pg.route(env['base'] + '/api/auth/me', lambda route: route.fulfill(json={
        'authenticated': True, 'principal': 'user:shot-password', 'display_name': '合成站内用户',
        'login': 'shot-password', 'local_account': True, 'local_username': 'shot-password',
    }))


def verify(env):
    """填进去的口令只在遮着的框里：不进页面的 HTML，不进浏览器日志。"""
    pg, (current, following) = env['pg'], env['cfg']['password_change_canaries']
    for testid, value in (('pw-current', current), ('pw-next', following), ('pw-confirm', following)):
        field = pg.get_by_test_id(testid)
        field.fill(value)
        assert field.input_value() == value and field.get_attribute('type') == 'password', '三个口令框应已填且遮着'
    html = pg.content()
    assert current not in html and following not in html, '口令进了页面的 HTML'
    assert not any(value in line for value in (current, following) for line in env['state']['logs']), '口令进了浏览器日志'
    return '填了值，HTML 和浏览器日志里都没有'
