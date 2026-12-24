"""几个弹窗场景共用的替身和动作。"""
import re


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def route_mcp_decision_fixture(env):
    """批准、不给两个场景共用：一条等人决定的申请。"""
    pg, base, cfg = env['pg'], env['base'], env['cfg']
    pg.route(base + '/api/bench-views/' + cfg['bench'] + '/mcp-grants', lambda route: route.fulfill(json={
        'bench': {'slug': cfg['bench'], 'title': '合成·台'},
        'can': {'decide': True}, 'grants': [], 'log': [],
        'requests': [{'id': 1, 'session': '合成会话', 'status': 'pending',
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


def set_admin_token(env, value):
    """在用户卡里换掉本页的管理口令：空串是清掉，弹窗挡着也能换。换完把用户卡收起来。"""
    pg, me = env['pg'], env['pg'].get_by_test_id('wm-me')
    press = lambda target: target.evaluate('(button) => button.click()', timeout=4000)
    if me.get_attribute('aria-expanded') != 'true':
        press(me)
    press(pg.locator('.wm-me-pop button').filter(has_text=re.compile('^管理员口令(已设)?$')))
    field = pg.get_by_placeholder('ADMIN_TOKEN（仅本页；刷新或在本标签页跳出后需重输）')
    field.evaluate("""(input, next) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, next);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }""", value)
    press(pg.locator('.ant-popover').filter(has=field).locator('button').filter(has_text=re.compile(r'^保\s*存$')))
    if me.get_attribute('aria-expanded') == 'true':
        press(me)
