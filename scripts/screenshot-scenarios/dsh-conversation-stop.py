import re

from _helpers import route_team_fixture


SEAT = {'host': 'ab12cd34', 'team': 'ops/canvas/fixture',
        'seat': 'ops/00000002', 'seat_id': 'seat-worker'}


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    pg.add_init_script("""(() => {
        const getItem = Storage.prototype.getItem;
        Storage.prototype.getItem = function (key) {
            if (this === window.localStorage && key === 'wm.conversation.dsh') return '1';
            return getItem.call(this, key);
        };
    })()""")
    route_team_fixture(env, {
        'host': SEAT['host'], 'team': SEAT['team'], 'name': '合成团队',
        'status': 'active', 'in_roster': True,
        'department': {'id': 'fixture', 'name': '合成部门'}, 'leads': [],
        'members': [{**SEAT, 'name': '小算', 'role': 'worker', 'online': True, 'assigned_to': {'principal': 'user:fixture', 'display_name': '合成同事'}}],
    })
    pg.route(base + '/api/teams/mine', lambda route: route.fulfill(json={
        'principal': 'user:fixture', 'teams': [], 'members': [SEAT],
    }))
    state['writes'] = []

    def seat_session(route):
        if route.request.method == 'POST':
            state['writes'].append(route.request.post_data_json)
            return route.fulfill(json={'ok': True, 'stopped': True})
        return route.fulfill(json={
            'ok': True, 'from': 0, 'to': 1, 'total': 1, 'stale': False,
            'entries': [{'i': 0, 'role': 'assistant', 'text': '合成消息'}],
        })

    pg.route(base + '/api/teams/seat-session*', seat_session)


def before_click(env):
    pg = env['pg']
    pg.get_by_test_id('team-seat-session-open').click()
    pg.get_by_test_id('seat-conversation-message').wait_for(timeout=20000)


def after_screenshot(env):
    pg, state = env['pg'], env['state']
    dialog = pg.locator('.ant-modal-confirm').filter(has_text='停止当前轮？')
    dialog.get_by_role('button', name=re.compile(r'^取\s*消$')).click()
    dialog.wait_for(state='hidden')
    assert state['writes'] == [], '取消时不应提交操作'

    pg.get_by_test_id('conversation-stop').click()
    pg.get_by_test_id('dsh-conversation-stop-submit').click()
    dialog.wait_for(state='hidden')
    pg.get_by_test_id('conversation-action-result').get_by_text(re.compile('队列保留')).wait_for()
    assert state['writes'] == [{**SEAT, 'action': 'stop'}], state['writes']
    print(f"  ✓ {env['name']} 取消零请求、确认单次停止并保留队列")
