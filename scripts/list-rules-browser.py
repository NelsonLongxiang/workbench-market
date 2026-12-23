"""#319 列表规则浏览器回归；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
（统一待办 /tasks 那一段随页面删了：旧页面删除清单第二批）
工作台市场 / SOP 列表：状态列固定最左、操作列固定最右、每行直接操作 ≤2（其余在「更多」）、时间为相对时间；
类型管理：数字列右对齐；MCP 网关：ProTable（上一版的技能市场总表 /skills 2026-11-14 删了）。"""
import json, re, sys, urllib.request
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout
cfg = json.load(open(sys.argv[1]))
M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
REL = re.compile(r'前|后|刚刚')
def headers(pg, scope):
    return [t.strip() for t in pg.locator(f'{scope} thead th').all_inner_texts() if t.strip()]
def direct_actions(pg, scope):
    """每行操作列里除「更多操作」外的直接按钮数"""
    out = []
    for r in pg.locator(f'{scope} .ant-table-row').all():
        cell = r.locator('td').last
        out.append(cell.locator('.ant-btn:not([aria-label="更多操作"])').count())
    return out

def open_more(pg, row, tries=4):
    """点开行的「更多」并读出菜单项。表格首屏会因数据刷新重渲染，把刚打开的下拉关掉（CI 上读到过空）——
    等表格稳定后再点，并在同一次 JS 求值里确认菜单项可见再读；读不到就关掉重开，最多 tries 次。"""
    pg.wait_for_load_state('networkidle')
    for _ in range(tries):
        row.get_by_role('button', name='更多操作').click()
        try:
            h = pg.wait_for_function("""() => {
              const items = [...document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item')]
                .filter(e => e.offsetParent !== null).map(e => e.innerText.trim()).filter(Boolean);
              return items.length ? items : null;
            }""", timeout=3000)
            return h.json_value()
        except Exception:
            pg.keyboard.press('Escape')
            # 等下拉收起来（动画走完），再重开
            try: pg.wait_for_function("() => ![...document.querySelectorAll('.ant-dropdown')].some(e => !e.classList.contains('ant-dropdown-hidden') && e.getBoundingClientRect().height > 0)", timeout=10000)
            except PWTimeout: pass
    return []

with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
    # Attach the test-driver credential only to this fixture's task API, not page storage.
    pg.route(M + '/api/tasks', lambda r: r.continue_(headers={**r.request.headers, 'x-admin-token': cfg['token']}))
    # ── 工作台管理（原来的工作台市场表格，新市场页之后在 /market/manage） ──
    pg.goto(M + '/market/manage'); pg.wait_for_selector('.ant-table-row')
    h = headers(pg, '.wm-page')
    check('市场列序：状态最左、名称第二、操作最右', h[0] == '状态' and h[1] == '名称' and h[-1] == '操作', h)
    check('市场状态列固定最左、操作列固定最右', pg.locator('.wm-page thead th').first.evaluate("e=>e.className").find('fix-left') >= 0 and pg.locator('.wm-page thead th').last.evaluate("e=>e.className").find('fix-right') >= 0)
    da = direct_actions(pg, '.wm-page')
    check(f'市场每行直接操作 ≤2（{da}）', da and max(da) <= 2)
    items = open_more(pg, pg.locator('.ant-table-row').first)
    check('「更多」里有 检测 / 复制工作台 / 删除', all(x in items for x in ['检测', '复制工作台', '删除']), items)
    pg.keyboard.press('Escape')
    st = pg.locator('.ant-table-row').first.locator('td').first.inner_text()
    check('市场检测时间为相对时间', bool(REL.search(st)), st)
    # 不是管理员直接打开这一页：要管理员的都是灰的，不让他填完一整张表才被拒；「使用」照样能点
    row = pg.locator('.ant-table-row').first
    open_more(pg, row)
    off = {t: pg.locator('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item', has_text=t).get_attribute('aria-disabled') for t in ('复制工作台', '删除', '检测')}
    pg.keyboard.press('Escape')
    check('没口令：新增、编辑、启用开关、检测、全部检测、复制、删除都按不了，写明由管理员来', pg.locator('[data-testid=workbench-form-create]').is_disabled() and row.locator('[data-testid=workbench-form-edit]').is_disabled()
          and row.locator('.ant-switch').is_disabled() and pg.get_by_role('button', name='全部检测').is_disabled() and all(v == 'true' for v in off.values()) and '由管理员来' in pg.locator('.wm-page').inner_text(), off)
    check('没口令：「使用」照样能点', row.get_by_role('button', name='使用').is_enabled())
    # ── SOP 列表 ──
    pg.goto(M + '/sops'); pg.wait_for_selector('.ant-table-row')
    h = headers(pg, '.wm-page .ant-pro-table')
    check('SOP 列序：状态最左、标题第二、操作最右', h[0] == '状态' and h[1] == '标题' and h[-1] == '操作', h)
    da = direct_actions(pg, '.wm-page .ant-pro-table')
    check(f'SOP 每行直接操作 ≤2（{da}）', da and max(da) <= 2)
    upd = pg.locator('.wm-page .ant-pro-table .ant-table-row').first.locator('td').nth(h.index('更新时间')).inner_text()
    check('SOP 更新时间为相对时间', bool(REL.search(upd)), upd)
    said = [r.locator('td').first.inner_text().strip() for r in pg.locator('.wm-page .ant-pro-table .ant-table-row').all()]
    check('SOP 状态写中文', said and all(x in ('草稿', '已发布', '已停用') for x in said), said)
    # ── 类型管理：数字右对齐 ──
    pg.goto(M + '/types'); pg.wait_for_selector('.ant-table-row')
    h = headers(pg, '.wm-page')
    al = [pg.locator('.ant-table-row').first.locator('td').nth(h.index(c)).evaluate('e=>getComputedStyle(e).textAlign') for c in ('默认端口', '使用中')]
    check('类型数字列右对齐', al == ['right', 'right'], al)
    me = pg.get_by_test_id('wm-me')
    if me.get_attribute('aria-expanded') != 'true':
        me.click()
    pg.locator('.wm-me-pop button', has_text='管理员口令').click()
    token_field = pg.get_by_placeholder('ADMIN_TOKEN', exact=False)
    token_field.fill(cfg['token'])
    save_token = pg.locator('.ant-popover:visible button', has_text=re.compile(r'^保\s*存$'))
    save_token.click()
    pg.wait_for_selector('[data-testid=nav-admin]')
    create_type = pg.locator('.wm-page button', has_text='新增类型')
    create_type.click()
    dialog = pg.get_by_role('dialog').filter(has=pg.get_by_placeholder('例如：comfyui'))
    dialog.wait_for(state='visible')
    # 权限变化可能来自弹窗之外，绕过遮罩触发已有的口令控件。
    if me.get_attribute('aria-expanded') != 'true':
        me.evaluate('button => button.click()')
    pg.locator('.wm-me-pop:visible').locator('button', has_text='口令已设').evaluate('button => button.click()')
    token_field.fill('')
    save_token.evaluate('button => button.click()')
    dialog.wait_for(state='hidden')
    check('同页清除管理口令关闭类型表单', pg.url == M + '/types' and create_type.is_disabled())
    # ── MCP 网关：ProTable（上一版的技能市场总表 /skills 2026-11-14 删了，技能在市场里一个技能一页） ──
    for path in ('/mcp-gateways',):
        pg.goto(M + path); pg.wait_for_selector('.wm-page .ant-table')
        check(f'{path} 列表为 ProTable', pg.locator('.wm-page .ant-pro-table').count() >= 1)
    b.close()
print(f'list-rules-browser: {ok} passed / {fail} failed'); sys.exit(1 if fail else 0)
