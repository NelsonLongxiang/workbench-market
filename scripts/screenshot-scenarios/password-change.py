import os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _helpers import check


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    logs = []
    state['logs'] = logs
    pg.on('console', lambda message: logs.append(message.text))
    pg.on('pageerror', lambda error: logs.append(str(error)))
    # 截图只填写合成值，实际提交由 access-browser.py 验证。
    pg.route(base + '/api/auth/me', lambda route: route.fulfill(json={
        'authenticated': True, 'principal': 'user:shot-password', 'display_name': '合成站内用户',
        'login': 'shot-password', 'local_account': True, 'local_username': 'shot-password',
    }))


def password_change_screenshot(pg, options, logs, cfg):
    values = cfg['password_change_canaries']
    check(len(values) == 4 and len(set(values)) == 4 and len(set(map(len, values))) == 1,
          '改密截图需要四个不同且等长的合成口令')
    fields = [pg.get_by_test_id(testid) for testid in ('pw-current', 'pw-next', 'pw-confirm')]

    def snap(current, next_value):
        for field, value in zip(fields, (current, next_value, next_value)):
            field.fill(value)
        fields[-1].blur()
        pg.mouse.move(0, 0)
        for field, value in zip(fields, (current, next_value, next_value)):
            check(field.input_value() == value and field.get_attribute('type') == 'password',
                  '三个合成口令字段必须已填且保持遮蔽')
        html = pg.content()
        check(all(value not in html for value in values), '合成口令进入序列化 DOM')
        png = pg.screenshot(**options)
        check(all(value.encode() not in png for value in values), '合成口令进入 PNG 字节')
        return png

    first = snap(*values[:2])
    second = snap(*values[2:])
    check(first == second, '更换等长合成口令后截图不同')
    check(all(value not in line for value in values for line in logs), '合成口令进入浏览器日志')
    return second


def capture(env, options):
    pg, out, name, cfg, unsettled, state = env['pg'], env['out'], env['name'], env['cfg'], env['unsettled'], env['state']
    try:
        png = password_change_screenshot(pg, options, state['logs'], cfg)
        with open(os.path.join(out, name), 'wb') as output:
            output.write(png)
        print(f'  ✓ {name} 已填值，DOM 与浏览器日志无原文，等长换值截图一致')
    except AssertionError as error:
        unsettled.append(name)
        print(f'  ! {name} 改密快照断言失败：{error}')
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 改密截图操作失败：{type(error).__name__}')
