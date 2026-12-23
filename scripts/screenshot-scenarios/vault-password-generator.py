import json, os, re, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _helpers import check, pin_vault_entry_timestamps

VAULT_GENERATE_TITLE = '.ant-modal-title:text-is("生成强密码")'
VAULT_EDIT = ':text-is("编辑")'


def set_vault_admin(pg, base, token, currently_admin):
    # 遮罩下通过用户卡进入产品的口令保存和权限订阅链。
    if pg.get_by_test_id('wm-me').get_attribute('aria-expanded') != 'true':
        pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    name = '管理员口令已设' if currently_admin else '管理员口令'
    pg.locator('.wm-me-pop button').filter(has_text=re.compile('^' + name + '$')).evaluate('(button) => button.click()', timeout=4000)
    token_input = pg.get_by_placeholder('ADMIN_TOKEN（仅本页；刷新或在本标签页跳出后需重输）')
    token_input.evaluate("""(input, next) => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setValue.call(input, next);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }""", token)
    pg.locator('.ant-popover').filter(has=token_input).locator('button').filter(has_text=re.compile(r'^保\s*存$')).evaluate('(button) => button.click()', timeout=4000)
    if token:
        pg.get_by_text('合成·截图登录条目', exact=True).wait_for(state='visible')
        # 收起用户卡，避免遮住编辑入口。
        if pg.get_by_test_id('wm-me').get_attribute('aria-expanded') == 'true':
            pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    else:
        pg.get_by_text('凭据库只给管理员', exact=True).wait_for(state='visible')
    check(pg.url == base + '/vault', '权限变化应留在凭据库页')


def vault_password_screenshot(pg, options, viewport, errors, base, cfg, cfg_path):
    """真实库的合成条目。成功请求、晚到请求均使用这个实例的真实生成端点。"""
    vault_generate = base + '/api/vault/generate'
    title = pg.locator(VAULT_GENERATE_TITLE)
    field = pg.locator('.ant-modal:visible input[autocomplete="new-password"]')
    console = []
    evaluated = []
    canaries = cfg.setdefault('vault_canaries', [])
    pg.on('console', lambda message: console.append(message.text))

    def record_password(response):
        check(response.ok, '隔离实例生成请求应成功')
        value = response.json().get('password')
        check(isinstance(value, str) and len(value) == 24, '生成应返回 24 位合成值')
        canaries.append(value)
        return value

    def strength(route):
        # 固定强度提示的像素，并观察旧回包是否触发再次评估。
        evaluated.append(route.request.post_data_json.get('password'))
        route.fulfill(json={'score': 90, 'verdict': 'strong', 'feedback': [], 'bits': 100})

    def open_generator():
        pg.locator(':text-is("生成")').click()
        title.wait_for(state='visible')

    def generate():
        with pg.expect_response(lambda r: r.url == vault_generate and r.request.method == 'POST') as reply:
            pg.locator(':text-is("生成并填入")').click()
        value = record_password(reply.value)
        title.wait_for(state='hidden')
        pg.wait_for_function('(value) => document.querySelector(\'input[autocomplete="new-password"]\')?.value === value', arg=value)
        check(field.get_attribute('type') == 'password', '合成值必须只呈现在遮蔽输入框')
        pg.get_by_text('强（90）', exact=True).wait_for(state='visible')
        return value

    def snap():
        open_generator()
        pg.mouse.move(0, 0)
        pg.evaluate('() => document.fonts.ready')
        pg.wait_for_timeout(450)
        return pg.screenshot(**options)

    phase = '生成并截图'
    try:
        pg.route(base + '/api/vault/strength', strength)
        first = generate()
        first_png = snap()
        second = generate()
        second_png = snap()
        check(first != second, '截图隔离对照需要两个不同的合成值')
        check(first_png == second_png, '更换同长度合成值后的截图必须相同')

        phase = '截留响应、撤权和恢复'
        pending = []

        def hold(route):
            response = route.fetch()
            pending.append((route, response, record_password(response)))

        pg.route(vault_generate, hold, times=1)
        with pg.expect_request(lambda request: request.url == vault_generate):
            pg.locator(':text-is("生成并填入")').click()
        deadline = time.monotonic() + 8
        while not pending and time.monotonic() < deadline:
            pg.wait_for_timeout(25)
        check(len(pending) == 1, '生成响应必须在撤权前被截留')
        route, upstream, late = pending[0]
        set_vault_admin(pg, base, '', currently_admin=True)
        title.wait_for(state='hidden')
        set_vault_admin(pg, base, cfg['admin_token'], currently_admin=False)
        title.wait_for(state='hidden')
        pg.locator(VAULT_EDIT).click()
        open_generator()
        check(field.input_value() == '', '恢复权限后的表单应等候新输入')
        with pg.expect_response(lambda r: r.url == vault_generate) as released:
            route.fulfill(response=upstream)
        check(released.value.ok and released.value.json().get('password') == late,
              '迟到的成功回包必须实际送达浏览器')
        pg.wait_for_timeout(450)
        check(title.is_visible() and field.input_value() == '' and late not in evaluated,
              '旧回包不得填入恢复权限后的表单或关闭新弹窗')

        phase = '错误提示和日志隔离：触发生成 POST'
        error_canary = f'synthetic-vault-generator-503-{viewport}'
        canaries.append(error_canary)
        pg.route(vault_generate, lambda r: r.fulfill(status=503, json={'error': error_canary}), times=1)
        with pg.expect_response(lambda r: r.url == vault_generate and r.request.method == 'POST') as failed:
            pg.locator(':text-is("生成并填入")').click()
            phase = '错误提示和日志隔离：等待生成 POST 响应'
        check(failed.value.status == 503, '生成失败夹具应返回 503')
        phase = '错误提示和日志隔离：等待固定提示'
        print(f'  · vault-password-generator@{viewport}: 生成 POST 已返回 503，开始等待固定提示', flush=True)
        pg.get_by_text('无法生成密码，请重试', exact=True).wait_for(state='visible')
        check(error_canary not in pg.content(), '生成失败标记出现在页面 DOM 中')
        visible_text = pg.locator('body').inner_text()
        check(all(value not in visible_text for value in canaries), '合成值出现在页面文本或错误提示中')
        check(all(value not in line for value in canaries for line in console + errors), '合成值或生成失败标记出现在浏览器日志中')
        check(all(value.encode() not in png for value in canaries for png in (first_png, second_png)), '合成值出现在截图文件中')
        print(f'  ✓ vault-password-generator@{viewport}: 真实生成并填入、撤权关窗、恢复后重开、迟到回包隔离、截图和错误提示隔离')
        return second_png
    except AssertionError:
        raise
    except Exception as e:
        raise AssertionError(f'{phase}失败（{type(e).__name__}）') from None
    finally:
        # 仅传给父进程扫描原始日志。配置位于一次性目录，不作为产物。
        with open(cfg_path, 'w', encoding='utf-8') as out:
            json.dump(cfg, out, ensure_ascii=False)


def setup(env):
    pin_vault_entry_timestamps(env)


def capture(env, options):
    pg, vp, out, name, unsettled = env['pg'], env['vp'], env['out'], env['name'], env['unsettled']
    try:
        png = vault_password_screenshot(pg, options, vp['id'], env['errs'], env['base'], env['cfg'], env['cfg_path'])
        with open(os.path.join(out, name), 'wb') as output:
            output.write(png)
    except AssertionError as e:
        unsettled.append(name)
        print(f'  ! {name} 凭据库生成断言失败: {e}')
    except Exception as e:
        unsettled.append(name)
        print(f'  ! {name} 凭据库浏览器操作失败: {type(e).__name__}')
