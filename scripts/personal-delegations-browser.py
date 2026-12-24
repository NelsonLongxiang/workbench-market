"""#1107 D1 设置页「代办委托」：浏览器这一段；由 scripts/personal-delegations-browser.mjs 起合成实例、种好席位后调用，参数为配置 JSON 路径。
  一、有助理席位的人（alpha）：空清单 → 签（席位、作用域、台、期限）→ 清单出现一条「有效」→ 撤（二次确认）→ 读回「已撤销」、撤销按钮没了；
  二、表单没填好不能签，说的是哪一项；签、看、撤的请求不带管理口令、不带 Authorization；
  三、没有助理席位的人（beta）：卡片说明下一步，没有「签委托」按钮；
  四、另一个人（beta）的清单里看不到 alpha 的委托（本人只看自己的）。"""
import json, sys
from playwright.sync_api import sync_playwright, expect

cfg = json.load(open(sys.argv[1]))
M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

def tick(pg, value, on):
    # antd 5 的 Checkbox.Group 受控时把 value 经 useEffect 抄进内部状态，框里的勾比表单状态晚一两帧（同 personal-tokens-browser.py #1071）
    box = pg.locator(f'[data-testid=pd-draft-scopes] input[value="{value}"]')
    box.click()
    (expect(box).to_be_checked if on else expect(box).not_to_be_checked)(timeout=5000)

with sync_playwright() as p:
    b = p.chromium.launch()
    def ctx_for(session):
        c = b.new_context(viewport={'width': 1400, 'height': 1000})
        c.add_cookies([{'name': 'session_id', 'value': session, 'url': M}])
        return c
    def modal_gone(pg):
        pg.wait_for_function("() => [...document.querySelectorAll('.ant-modal-wrap')].every(w => getComputedStyle(w).display === 'none')", timeout=5000)
        return True

    print('一、有助理席位的人：签、列、撤')
    ctx = ctx_for(cfg['session_alpha']); pg = ctx.new_page(); pg.set_default_timeout(15000)
    reqs = []
    pg.on('request', lambda r: reqs.append((r.method, dict(r.headers))) if '/api/person/delegations' in r.url else None)
    pg.goto(f'{M}/settings?v=delegations'); pg.wait_for_selector('[data-testid=pd-list]')
    pg.wait_for_function("() => document.querySelector('[data-testid=pd-list]')?.textContent.includes('还没有签过委托')")
    check('设置页有「代办委托」卡片、空清单；有助理席位的人看得到「签委托」', pg.locator('[data-testid=pd-card]').count() == 1 and pg.locator('[data-testid=pd-new]').count() == 1)
    check('说明：只认本人登录', '只有你自己' in pg.locator('[data-testid=pd-note]').inner_text())
    pg.locator('[data-testid=pd-new]').click(); pg.wait_for_selector('.ant-modal [data-testid=pd-draft-seat]')
    issue = pg.locator('[data-testid=pd-issue]')
    check('没填之前「签」不能点，先说席位', issue.is_disabled() and '席位' in pg.locator('[data-testid=pd-draft-problem]').inner_text())
    pg.locator('[data-testid=pd-draft-seat]').click()
    pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').first.click()
    pg.wait_for_function("() => document.querySelector('[data-testid=pd-draft-problem]')?.textContent.includes('能做的事')")
    check('选了席位没选作用域：不能点，说作用域', issue.is_disabled())
    tick(pg, 'bench:read', True)
    pg.wait_for_function("() => document.querySelector('[data-testid=pd-draft-problem]')?.textContent.includes('台')")
    check('选了作用域没选台：不能点，说台', issue.is_disabled())
    pg.locator('[data-testid=pd-draft-benches]').click()
    pg.keyboard.type('bench-pd')
    pg.keyboard.press('Enter')
    pg.keyboard.press('Escape')
    pg.wait_for_function("() => document.querySelector('[data-testid=pd-issue]')?.disabled === false")
    check('席位、作用域、台都齐了：可以签；期限缺省 30 天', not issue.is_disabled() and '30 天' in pg.locator('[data-testid=pd-draft-days]').inner_text())
    issue.click(); pg.wait_for_selector('[data-testid=pd-state]')
    check('签完：清单一条「有效」，对话框关上', pg.locator('[data-testid=pd-state]').first.inner_text() == '有效' and modal_gone(pg))
    body = pg.locator('[data-testid=pd-list]').inner_text()
    check('这一行：读台数据、还剩 30 天', '读台数据' in body and '还剩 30 天' in body, body)
    print('二、请求形状')
    check('签的请求是 POST、不带管理口令与 Authorization', any(m == 'POST' for m, _ in reqs) and all('x-admin-token' not in h and 'authorization' not in h for _, h in reqs), [m for m, _ in reqs])
    print('撤')
    revoke = pg.get_by_test_id('pd-revoke')
    dialog = pg.get_by_role('dialog').filter(has=pg.get_by_test_id('pd-revoke-confirm'))
    revoke.click()
    dialog.get_by_role('button', name='算了').click()
    dialog.wait_for(state='hidden')
    check('取消撤销不发 DELETE', sum(m == 'DELETE' for m, _ in reqs) == 0)
    revoke.click()
    dialog.get_by_test_id('pd-revoke-confirm').click()
    pg.wait_for_function("() => document.querySelector('[data-testid=pd-state]')?.textContent === '已撤销'")
    check('撤销后这一行是已撤销，撤销按钮没了', pg.locator('[data-testid=pd-revoke]').count() == 0)
    check('撤销请求是 DELETE、不带管理口令与 Authorization', sum(m == 'DELETE' for m, _ in reqs) == 1 and all('x-admin-token' not in h and 'authorization' not in h for _, h in reqs))
    pg.reload(); pg.wait_for_function("() => document.querySelector('[data-testid=pd-state]')?.textContent === '已撤销'")
    check('刷新后读回：仍是已撤销', pg.locator('[data-testid=pd-state]').first.inner_text() == '已撤销')
    ctx.close()

    print('三、没有助理席位的人')
    ctx = ctx_for(cfg['session_beta']); pg = ctx.new_page(); pg.set_default_timeout(15000)
    pg.goto(f'{M}/settings?v=delegations'); pg.wait_for_selector('[data-testid=pd-list]')
    pg.wait_for_selector('[data-testid=pd-no-seat]')
    note = pg.locator('[data-testid=pd-no-seat]').inner_text()
    check('卡片说明下一步（团队页标助理），没有「签委托」按钮', '团队负责人' in note and pg.locator('[data-testid=pd-new]').count() == 0, note)
    check('清单里看不到别人的委托', pg.locator('[data-testid=pd-state]').count() == 0)
    listed = pg.locator('[data-testid=pd-list]').inner_text()
    whole = pg.locator('main').inner_text()
    check('下一步只说一次：清单空行写「还没有签过委托」，不再重复提示里那句', '还没有签过委托' in listed and '团队负责人' not in listed and whole.count('还没有能签委托的席位') == 1, (listed, whole.count('还没有能签委托的席位')))
    ctx.close()
    b.close()
print(f'\npersonal-delegations-browser: {ok} 过 / {fail} 败'); sys.exit(1 if fail else 0)
