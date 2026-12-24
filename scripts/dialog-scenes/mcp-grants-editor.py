import re

from _helpers import set_admin_token


def before_click(env):
    env['pg'].locator('[data-testid=mcp-grants-edit]').first.wait_for(state='visible')


def verify(env):
    """开着弹窗清掉管理口令：关窗、入口停用；重输以后再开是空表单。和 mcp-responsibility 同一口径。"""
    pg, session_name = env['pg'], env['scene']['seed_mcp_session']
    dialog = pg.locator('[role=dialog]').filter(has_text=f'授权编辑：{session_name}')
    entry = pg.locator(f'[data-testid=mcp-grants-edit][data-name="{session_name}"]')
    dialog.locator('[role=combobox]').wait_for(state='visible')
    set_admin_token(env, '')
    dialog.wait_for(state='hidden')
    entry.first.wait_for(state='visible')
    assert entry.first.is_disabled(), '撤权应关闭弹窗并禁用入口'
    pg.get_by_placeholder('管理员口令（有管理员授予的站内账号登录后免输）').fill(env['cfg']['admin_token'])
    pg.get_by_role('button', name=re.compile(r'^载\s*入$')).click()
    entry.first.click()
    dialog.wait_for(state='visible')
    assert dialog.locator('[role=combobox]:visible').count() >= 1, '恢复后重开应能看到工具选择'
    dialog.get_by_role('button', name=re.compile(r'^取\s*消$')).click()
    dialog.wait_for(state='hidden')
    return '撤权关窗并停用入口，恢复后能重开'
