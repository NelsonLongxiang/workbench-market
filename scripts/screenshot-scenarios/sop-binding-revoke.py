import os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _helpers import route_sops_fixture


def setup(env):
    route_sops_fixture(env)
    pg, base, state = env['pg'], env['base'], env['state']
    binding = {'id': 17, 'agent_node': 'dsh/1234abcd', 'direction': 'admits', 'mode': 'read',
               'remote_api_key': '', 'revoked_at': '', 'created_at': '2026-01-01 00:00:00'}
    revoke_requests = []
    state['revoke_requests'] = revoke_requests

    def list_bindings(route):
        if route.request.method != 'GET':
            return route.abort()
        return route.fulfill(json=[binding])

    def revoke_binding(route):
        if route.request.method != 'DELETE':
            return route.abort()
        revoke_requests.append(route.request.method)
        binding['revoked_at'] = '2026-01-01 00:00:01'
        return route.fulfill(json={'ok': True})

    pg.route(base + '/api/bindings?type=sop&slug=snapshot-sop', list_bindings)
    pg.route(base + '/api/a2a/teams', lambda route: route.fulfill(json={'teams': [
        {'team': 'dsh/canvas/合成队', 'name': '合成队', 'seats': [{'seat': 'dsh/1234abcd', 'name': '合成席位'}]}]}))
    pg.route(base + '/api/bindings/17', revoke_binding)


def before_click(env):
    pg = env['pg']
    pg.get_by_role('row').filter(has_text='合成 SOP').get_by_role('button', name='更多操作').click()
    pg.get_by_role('menuitem', name='给智能体用', exact=True).click()


def after_screenshot(env):
    pg, vp, state = env['pg'], env['vp'], env['state']
    revoke_requests = state['revoke_requests']
    modal = pg.get_by_role('dialog', name='不给合成席位用了？')
    confirm = modal.get_by_test_id('sop-binding-revoke-confirm')
    modal.get_by_role('button', name='取消', exact=True).click()
    modal.wait_for(state='hidden')
    assert revoke_requests == [], '取消不能发出撤销请求'
    pg.get_by_test_id('sop-binding-revoke-open').click()
    confirm.click()
    modal.wait_for(state='hidden')
    pg.get_by_role('row').filter(has_text='合成席位').get_by_text('已收回', exact=True).wait_for()
    assert revoke_requests == ['DELETE'], '确认必须撤销一次并刷新绑定列表'
    print(f"  ✓ sop-binding-revoke@{vp['id']} 取消不写入，确认后刷新为已收回")
