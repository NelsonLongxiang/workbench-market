from _helpers import route_sops_fixture


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    route_sops_fixture(env)
    run = {'id': 7, 'sop_slug': 'snapshot-sop', 'sop_version': 1, 'status': 'running', 'started_by': 'user:fixture', 'steps': 2,
           'started_at': '2026-01-01 00:00:00', 'updated_at': '2026-01-01 00:00:00', 'finished_at': '', 'data': {}, 'private_read': False}
    state['voids'] = []
    pg.route(base + '/api/sop/runs?*', lambda route: route.fulfill(json=[run]))
    pg.route(base + '/api/sop/runs/7', lambda route: route.fulfill(json=run))

    def void(route):
        state['voids'].append(route.request.post_data_json)
        run['status'] = 'finished'
        route.fulfill(json={'ok': True})

    pg.route(base + '/api/sop/runs/7/void', void)


def verify(env):
    pg, voids = env['pg'], env['state']['voids']
    opener, dialog, submit = pg.get_by_test_id('sop-run-void'), pg.get_by_role('dialog'), pg.get_by_test_id('sop-run-void-submit')
    assert submit.is_disabled(), '没给原因时不能作废'
    dialog.get_by_test_id('sop-run-void-reason').fill('合成：点错了')
    dialog.locator('.ant-modal-footer button').first.click()
    dialog.wait_for(state='hidden')
    assert voids == [], '取消不应发请求'
    opener.click()
    dialog.get_by_test_id('sop-run-void-reason').fill('合成：点错了')
    submit.click()
    dialog.wait_for(state='hidden')
    opener.wait_for(state='hidden')
    assert voids == [{'reason': '合成：点错了'}], f'确认应只发一次：{voids}'
    return '没给原因不能点；取消不发请求，确认只发一次'
