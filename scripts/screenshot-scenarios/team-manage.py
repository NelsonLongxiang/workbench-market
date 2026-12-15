"""Team management with isolated read and write fixtures."""


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    primary = {'id': 'fixture', 'name': '合成主领域', 'primary': True}
    partner = {'id': 'partner', 'name': '合成协作领域'}
    team = {'host': 'ab12cd34', 'team': 'ops/canvas/fixture', 'name': '合成团队',
            'status': 'active', 'areas': [primary], 'members': [],
            'leads': [{'principal': 'user:fixture', 'display_name': '合成负责人', 'source': 'explicit'}]}
    calls = state['calls'] = []
    pg.route(base + '/api/teams', lambda route: route.fulfill(json={
        'unclaimed': [], 'departments': [{'id': primary['id'], 'name': primary['name'], 'teams': [team]}],
    }))
    pg.route(base + '/api/areas', lambda route: route.fulfill(json={'areas': [primary, partner]}))
    pg.route(base + '/api/principals', lambda route: route.fulfill(json={'principals': []}))

    def add_area(route):
        if route.request.method != 'POST':
            return route.abort()
        calls.append(route.request.post_data_json)
        team['areas'] = [primary, partner]
        return route.fulfill(json={'ok': True})

    pg.route(base + '/api/teams/areas/add', add_area)


def after_screenshot(env):
    pg = env['pg']
    opener = pg.get_by_test_id('team-manage-open')
    dialog = pg.get_by_role('dialog').filter(has=pg.get_by_test_id('team-manage-modal'))
    pg.keyboard.press('Escape')
    dialog.wait_for(state='hidden')
    assert env['state']['calls'] == [], '关闭管理窗不应写入'
    opener.click()
    dialog.get_by_test_id('team-manage-add-area-select').click()
    # Ant Design 的虚拟列表另有隐藏的 ARIA 选项。点击下拉中实际显示的选项。
    pg.locator('.ant-select-dropdown:visible .ant-select-item-option-content').get_by_text('合成协作领域', exact=True).click()
    dialog.get_by_test_id('team-manage-add-area-btn').click()
    dialog.get_by_test_id('team-manage-area-row').filter(has_text='合成协作领域').wait_for(state='visible')
    assert env['state']['calls'] == [{'host': 'ab12cd34', 'team': 'ops/canvas/fixture', 'area': 'partner'}]
    print(f"  ✓ team-manage@{env['vp']['id']} 关闭不写入，添加协作领域只提交一次并刷新读回")
