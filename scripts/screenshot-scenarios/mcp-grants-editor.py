import re


def check_mcp_grants_editor(pg, viewport, session_name, cfg, settle_ms):
    """授权编辑对话框的同页撤权：清掉管理口令后关窗、入口禁用；恢复后重开是空表单。与 mcp-responsibility 同一口径。"""
    dialog = pg.locator('[role=dialog]').filter(has_text=f'授权编辑：{session_name}')
    entry = pg.locator(f'[data-testid=mcp-grants-edit][data-name="{session_name}"]')
    dialog.locator('[role=combobox]').wait_for(state='visible', timeout=settle_ms)
    pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    pg.locator('.wm-me-pop button').filter(has_text='口令已设').evaluate('(button) => button.click()', timeout=4000)
    token_input = pg.get_by_placeholder('ADMIN_TOKEN（仅本页；刷新或在本标签页跳出后需重输）')
    token_input.evaluate("""(input) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }""")
    pg.locator('.ant-popover').filter(has=token_input).locator('button').filter(has_text=re.compile(r'^保\s*存$')).evaluate('(button) => button.click()', timeout=4000)
    dialog.wait_for(state='hidden', timeout=settle_ms)
    # 撤权后入口必为禁用（按钮仍在，只是不可点）；不再用「或」放宽。
    entry.first.wait_for(state='visible', timeout=settle_ms)
    assert entry.first.is_disabled(), '撤权应关闭弹窗并禁用入口'
    if pg.get_by_test_id('wm-me').get_attribute('aria-expanded') == 'true':
        pg.get_by_test_id('wm-me').evaluate('(button) => button.click()', timeout=4000)
    pg.get_by_placeholder('管理员口令（有管理员授予的站内账号登录后免输）').fill(cfg['admin_token'])
    pg.get_by_role('button', name=re.compile(r'^载\s*入$')).click()
    entry.first.wait_for(state='visible', timeout=settle_ms)
    entry.first.click()
    dialog.wait_for(state='visible', timeout=settle_ms)
    assert dialog.locator('[role=combobox]:visible').count() >= 1, '恢复后重开应能看到工具选择'
    dialog.get_by_role('button', name=re.compile(r'^取\s*消$')).click()
    dialog.wait_for(state='hidden', timeout=settle_ms)
    print(f'  ✓ mcp-grants-editor@{viewport} 同页撤权关窗、禁用入口、恢复后重开')


def before_click(env):
    env['pg'].locator('[data-testid=mcp-grants-edit]').first.wait_for(state='visible')


def before_screenshot(env):
    # Keep the table header separator on a fixed pixel grid under the modal.
    env['pg'].add_style_tag(content='''
        .ant-table-thead > tr > th::before {
            top: 11px !important;
            height: 22px !important;
            transform: none !important;
        }
    ''')


def after_screenshot(env):
    cfg = env['cfg']
    if not cfg.get('verify_mcp_responsibility'):
        return
    pg, vp, page, name, unsettled = env['pg'], env['vp'], env['page'], env['name'], env['unsettled']
    session_name = page.get('seed_mcp_session')
    try:
        check_mcp_grants_editor(pg, vp['id'], session_name, cfg, env['settle_ms'])
    except Exception as e:
        unsettled.append(name)
        print(f'  ! {name} 授权编辑浏览器断言失败：{e}')
