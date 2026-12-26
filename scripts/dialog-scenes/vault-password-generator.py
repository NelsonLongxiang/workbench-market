import time

from _helpers import set_admin_token

SECRET = True  # 出错时只报哪一行、什么错：错误原文里可能带着生成出来的值


def verify(env):
    """真库里的合成条目：生成一次填一次；请求还没回来就撤权，恢复后重开的空表单不能被晚到的回包填上。"""
    pg, base, canaries = env['pg'], env['base'], env['canaries']
    generate_url = base + '/api/vault/generate'
    title = pg.locator('.ant-modal-title:text-is("生成强密码")')
    field = pg.locator('.ant-modal:visible input[autocomplete="new-password"]')
    fill = pg.locator(':text-is("生成并填入")')
    console, evaluated = [], []
    pg.on('console', lambda message: console.append(message.text))

    def taken(response):
        assert response.ok, '生成请求应成功'
        value = response.json().get('password')
        assert isinstance(value, str) and len(value) == 24, '应生成 24 位'
        canaries.append(value)
        return value

    def strength(route):  # 顺便看晚到的回包有没有再触发一次评估
        evaluated.append(route.request.post_data_json.get('password'))
        route.fulfill(json={'score': 90, 'verdict': 'strong', 'feedback': [], 'bits': 100})

    pg.route(base + '/api/vault/strength', strength)
    with pg.expect_response(lambda r: r.url == generate_url and r.request.method == 'POST') as reply:
        fill.click()
    value = taken(reply.value)
    title.wait_for(state='hidden')
    pg.wait_for_function('(value) => document.querySelector(\'input[autocomplete="new-password"]\')?.value === value', arg=value)
    assert field.get_attribute('type') == 'password', '生成的值只能出现在遮着的框里'
    pg.get_by_text('强（90）', exact=True).wait_for()

    pending = []

    def hold(route):
        response = route.fetch()
        pending.append((route, response, taken(response)))

    pg.locator(':text-is("生成")').click()
    title.wait_for()
    pg.route(generate_url, hold, times=1)
    with pg.expect_request(lambda request: request.url == generate_url):
        fill.click()
    deadline = time.monotonic() + 8
    while not pending and time.monotonic() < deadline:
        pg.wait_for_timeout(25)
    assert len(pending) == 1, '生成的应答应在撤权之前被截住'
    route, upstream, late = pending[0]
    set_admin_token(env, '')
    title.wait_for(state='hidden')
    pg.get_by_text('凭据库只给管理员', exact=True).wait_for()
    set_admin_token(env, env['cfg']['admin_token'])
    pg.get_by_text('合成·登录条目', exact=True).wait_for()
    pg.get_by_role('row').filter(has_text='合成·登录条目').get_by_text('编辑', exact=True).click()  # 同一个实例里别的场景会真的加条目
    pg.locator(':text-is("生成")').click()
    title.wait_for()
    assert field.input_value() == '', '恢复以后应是空表单'
    with pg.expect_response(lambda r: r.url == generate_url) as released:
        route.fulfill(response=upstream)
    assert released.value.ok, '晚到的应答应真的送到页面'
    pg.wait_for_timeout(450)
    assert title.is_visible() and field.input_value() == '' and late not in evaluated, '晚到的应答不能填进新表单，也不能关掉新弹窗'

    refused = 'synthetic-vault-generator-503'
    canaries.append(refused)
    pg.route(generate_url, lambda r: r.fulfill(status=503, json={'error': refused}), times=1)
    fill.click()
    pg.get_by_text('无法生成密码，请重试', exact=True).wait_for()
    seen = pg.locator('body').inner_text() + '\n'.join(console)
    assert refused not in pg.content() and not any(v in seen for v in canaries), '合成值或失败标记出现在页面或浏览器日志里'
    return '生成并填入；撤权关窗，恢复后晚到的应答不作数；失败提示不回显'
