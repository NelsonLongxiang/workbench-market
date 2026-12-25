"""#1063 设置页「个人令牌」：浏览器这一段；由 scripts/personal-tokens-browser.mjs 起合成实例、授好属主后调用，参数为配置 JSON 路径。个人令牌接口不截。
  一、属主：空清单；签发对话框别的都填好了，只差选台；只选报告维度、不选台可以签；
  二、只显示一次：原文 wmu_ 加 43 位、可复制，对话框关上；不进本地存储、会话存储、地址；本页存着管理口令也不随请求发出；点「我已保存」就没了，刷新后行还在、原文看不到；
  三、名字重复：对话框里照服务端说，对话框不关、不出原文；「算了」关上，再开清掉旧说法；
  四、撤销：二次确认后行变已撤销、撤销按钮没了，请求是 DELETE；之后拿这枚令牌请求一律 401；
  五、非属主：卡片说只有属主，没有「签发令牌」。"""
import base64, json, re, sys
from playwright.sync_api import sync_playwright, expect

cfg = json.load(open(sys.argv[1]))
M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
TOKEN = re.compile(r'^wmu_[A-Za-z0-9_-]{43}$')

# 勾作用域：像人一样点一下，再等勾选状态到位（expect 自带重试），不用 Locator.check()。
# antd 5 的 Checkbox.Group 受控时把 value 经 useEffect 抄进内部状态，框里的勾比表单状态晚一两帧（约 12～17 毫秒）才画上；
# check() 在点完的那一刻就读 checked，读到旧值会报「Clicking the checkbox did not change its state」（#1071 browser-security）。
# 表单状态（下面的「说法」与签发请求）在点击当下就已更新，这里核的是用户最终看到的勾。
def tick(pg, value, on):
    box = pg.locator(f'[data-testid=pt-draft-scopes] input[value="{value}"]')
    box.click()
    (expect(box).to_be_checked if on else expect(box).not_to_be_checked)(timeout=5000)

def only_report(pg):
    """先勾好的「读台数据」去掉，只留报告维度：不用选台就能签"""
    tick(pg, 'bench:read', False); tick(pg, 'report-dimensions', True)

with sync_playwright() as p:
    b = p.chromium.launch()
    def ctx_for(session):
        c = b.new_context(viewport={'width': 1400, 'height': 1000})
        c.add_cookies([{'name': 'session_id', 'value': session, 'url': M}])
        return c
    def modal_gone(pg):
        pg.wait_for_function("() => [...document.querySelectorAll('.ant-modal-wrap')].every(w => getComputedStyle(w).display === 'none')", timeout=5000)
        return True
    def cancel(pg):
        pg.locator('.ant-modal-footer .ant-btn').filter(has_text='算').click()

    print('一、属主')
    ctx = ctx_for(cfg['session_owner']); pg = ctx.new_page(); pg.set_default_timeout(15000)
    reqs, browser_logs = [], []
    pg.on('console', lambda message: browser_logs.append(message.text))
    pg.on('pageerror', lambda error: browser_logs.append(str(error)))
    pg.on('request', lambda r: reqs.append((r.method, dict(r.headers))) if '/api/owner/personal-tokens' in r.url else None)
    pg.goto(f'{M}/'); pg.evaluate("() => sessionStorage.setItem('wm-admin-token', 'synthetic-pt-admin-token')")
    pg.goto(f'{M}/settings'); pg.wait_for_selector('[data-testid=pt-list]')
    pg.wait_for_function("() => document.querySelector('[data-testid=pt-list]').textContent.includes('还没有签过个人令牌')")
    pg.locator('[data-testid=pt-new]').wait_for()  # 清单还没读到时也写着「还没有签过」，等到按钮出来才算读完
    check('设置页有「个人令牌」卡片、空清单，属主看得到「签发令牌」', pg.locator('[data-testid=pt-new]').count() == 1)
    guidance = pg.locator('[data-testid=pt-https-note]').all_inner_texts()
    check('个人令牌卡说明从 HTTPS 打开设置，以及没有地址时找部署维护方', len(guidance) == 1
          and 'HTTPS' in guidance[0] and '部署维护方' in guidance[0], guidance)
    pg.locator('[data-testid=pt-new]').click(); pg.wait_for_selector('.ant-modal [data-testid=pt-draft-name]')
    issue = pg.locator('[data-testid=pt-issue]')
    scopes = pg.locator('[data-testid=pt-draft-scopes] input:checked')
    expect(scopes).to_have_count(1)
    check('名字、能做的事（只有「读台数据」）、有效期都先填好了；没选台之前「签发」不能点，旁边写着差什么', scopes.get_attribute('value') == 'bench:read' and issue.is_disabled() and pg.locator('[data-testid=pt-draft-name]').input_value() == 'token-1'
          and pg.locator('[data-testid=pt-draft-days] input[type=radio]').count() >= 2 and pg.locator('[data-testid=pt-draft-days] input[type=radio]:checked').count() == 1 and '至少选一个台' in pg.locator('[data-testid=pt-draft-problem]').inner_text(), pg.locator('[data-testid=pt-draft-problem]').inner_text())
    pg.locator('[data-testid=pt-draft-name]').fill('')
    pg.wait_for_function("() => document.querySelector('[data-testid=pt-draft-problem]')?.textContent.includes('名字')")
    check('名字清空：不能点，说名字怎么写', issue.is_disabled())
    pg.locator('[data-testid=pt-draft-name]').fill('laptop wm')
    tick(pg, 'bench:read', False)
    pg.wait_for_function("() => document.querySelector('[data-testid=pt-draft-problem]')?.textContent.includes('能做的事')")
    check('能做的事一项都没勾：不能点，说要选能做的事', issue.is_disabled())
    tick(pg, 'report-dimensions', True)
    pg.wait_for_function("() => document.querySelector('[data-testid=pt-issue]')?.disabled === false")
    check('只选报告维度、不选台：可以签', not issue.is_disabled())

    print('二、只显示一次')
    issue.click(); pg.wait_for_selector('[data-testid=pt-fresh-token]')
    token = pg.locator('[data-testid=pt-fresh-token]').inner_text().strip()
    check('原文 wmu_ 加 43 位，清单里有这一行', bool(TOKEN.fullmatch(token)) and 'laptop wm' in pg.locator('[data-testid=pt-list]').inner_text())
    check('签发后对话框关上', modal_gone(pg))
    where = pg.evaluate('() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage) + location.href')
    check('原文不在本地存储、会话存储、地址', token not in where)
    check('个人令牌的请求不带管理口令与 Authorization（本页存着管理口令）', len(reqs) >= 2 and all('x-admin-token' not in h and 'authorization' not in h for _, h in reqs), [m for m, _ in reqs])
    pg.locator('[data-testid=pt-fresh-done]').click()
    pg.wait_for_selector('[data-testid=pt-fresh]', state='detached')
    check('点「我已保存」：原文从页面上消失', token not in pg.content())
    pg.reload(); pg.wait_for_function("() => document.querySelector('[data-testid=pt-list]')?.textContent.includes('laptop wm')")
    t = pg.locator('[data-testid=pt-list]').inner_text()
    check('刷新后：行还在，原文看不到', token not in pg.content())
    check('这一行：还没用过、可用、报告维度、还剩 30 天', all(s in t for s in ['还没用过', '可用', '报告维度', '还剩 30 天']), t)

    print('三、名字重复')
    pg.locator('[data-testid=pt-new]').click(); pg.wait_for_selector('.ant-modal [data-testid=pt-draft-name]')
    pg.locator('[data-testid=pt-draft-name]').fill('laptop wm')
    only_report(pg)
    pg.locator('[data-testid=pt-issue]').click(); pg.wait_for_selector('.ant-modal [data-testid=pt-issue-err]')
    check('对话框里照服务端说「此令牌名称已使用」，对话框不关、不出原文', '此令牌名称已使用' in pg.locator('.ant-modal [data-testid=pt-issue-err]').inner_text()
          and pg.locator('[data-testid=pt-fresh]').count() == 0 and pg.locator('[data-testid=pt-err]').count() == 0)
    cancel(pg); check('「算了」：对话框关上', modal_gone(pg))
    pg.locator('[data-testid=pt-new]').click(); pg.wait_for_selector('.ant-modal [data-testid=pt-draft-name]')
    check('再开对话框：旧的出错说法清掉了', pg.locator('[data-testid=pt-issue-err]').count() == 0)
    cancel(pg); modal_gone(pg)

    print('四、撤销')
    api = p.request.new_context()
    before = api.get(f'{M}/api/bench-views', headers={'authorization': 'Bearer ' + token}).status
    revoke_entry = pg.get_by_test_id('pt-revoke')
    revoke_modal = pg.get_by_role('dialog').filter(has=pg.get_by_test_id('pt-revoke-warning'))
    revoke_entry.click()
    revoke_modal.wait_for()
    revoke_modal.get_by_role('button', name='算了').click()
    revoke_modal.wait_for(state='hidden')
    check('取消撤销不发送 DELETE', not any(m == 'DELETE' for m, _ in reqs))
    revoke_entry.click()
    revoke_modal.get_by_test_id('pt-confirm-revoke').click()
    revoke_modal.wait_for(state='hidden')
    pg.wait_for_function("() => document.querySelector('[data-testid=pt-state]')?.textContent === '已撤销'")
    check('撤销后这一行是已撤销，撤销按钮没了，页面没有残留对话框', pg.locator('[data-testid=pt-revoke]').count() == 0 and modal_gone(pg))
    delete_count = sum(method == 'DELETE' for method, _ in reqs)
    check('确认撤销恰好发送一次 DELETE', delete_count == 1, delete_count)
    after = api.get(f'{M}/api/bench-views', headers={'authorization': 'Bearer ' + token}).status
    check('撤销前令牌被认出（不是 401），撤销后一律 401', before != 401 and after == 401, (before, after))
    api.dispose()

    print('迟到的签发成功')
    endpoint = M + '/api/owner/personal-tokens'
    held = []

    def hold_issue(route):
        if route.request.method == 'POST':
            held.append(route)
        else:
            route.fallback()

    def open_issue():
        pg.get_by_test_id('pt-new').click()
        pg.get_by_test_id('pt-draft-name').wait_for()

    def card_state():
        # 像素对不上时看差在哪（只用于失败时的说明，断言不变）：卡片的位置和文字、页眉和正文区的滚动尺寸
        return pg.evaluate('''() => {
          const c = document.querySelector('[data-testid=pt-card]'), r = c.getBoundingClientRect();
          const m = document.querySelector('.wm-main'), h = document.querySelector('.wm-side');
          const a = document.activeElement;
          return { box: [r.x, r.y, r.width, r.height].map(Math.round), text: c.innerText,
                   focus: a && a !== document.body ? (a.tagName + '.' + String(a.className).slice(0, 60) + ' ' + (a.textContent || '').slice(0, 20)) : null,
                   focus_visible: [...c.querySelectorAll(':focus-visible, :hover')].map((e) => e.tagName + '.' + String(e.className).slice(0, 40)).slice(0, 4),
                   main: m && [m.scrollTop, m.scrollHeight, m.clientHeight, m.clientWidth],
                   head: h && [h.scrollWidth, h.clientWidth, h.offsetHeight] };
        }''')

    def pixel_diff(a, b, box):
        # 在浏览器里把两张图画进 canvas 逐像素比：差了几个像素、差在哪一块、那块中心是什么元素（CI 没装 Pillow）
        return pg.evaluate('''async ([a, b, box]) => {
          const load = (s) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = 'data:image/png;base64,' + s; });
          const [ia, ib] = await Promise.all([load(a), load(b)]);
          const c = document.createElement('canvas'); c.width = ia.width; c.height = ia.height;
          const x = c.getContext('2d', { willReadFrequently: true });
          x.drawImage(ia, 0, 0); const da = x.getImageData(0, 0, c.width, c.height).data;
          x.clearRect(0, 0, c.width, c.height); x.drawImage(ib, 0, 0); const db = x.getImageData(0, 0, c.width, c.height).data;
          let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
          for (let i = 0; i < da.length; i += 4) {
            if (da[i] !== db[i] || da[i + 1] !== db[i + 1] || da[i + 2] !== db[i + 2] || da[i + 3] !== db[i + 3]) {
              n++; const q = i / 4, px = q % c.width, py = Math.floor(q / c.width);
              x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py);
            }
          }
          if (!n) return { n };
          const e = document.elementFromPoint(box[0] + (x0 + x1) / 2, box[1] + (y0 + y1) / 2);
          return { n, at: [x0, y0, x1, y1], el: e && (e.tagName + '.' + String(e.className).slice(0, 60) + ' ' + (e.textContent || '').trim().slice(0, 16)) };
        }''', [base64.b64encode(a).decode(), base64.b64encode(b).decode(), box])

    def png_size(png):
        return (int.from_bytes(png[16:20], 'big'), int.from_bytes(png[20:24], 'big'))

    def card_snapshot():
        pg.evaluate('() => document.activeElement?.blur()')
        pg.mouse.move(0, 0)
        pg.evaluate('() => document.fonts.ready')
        return pg.get_by_test_id('pt-card').screenshot(animations='disabled', caret='hide')

    late_token = cfg['late_issue_token']
    pg.route(endpoint, hold_issue)
    pristine = card_snapshot()
    pristine_state = card_state()
    open_issue()
    pg.get_by_test_id('pt-draft-name').fill('late reply')
    only_report(pg)
    with pg.expect_request(lambda request: request.url == endpoint and request.method == 'POST'):
        pg.get_by_test_id('pt-issue').click()
    cancel(pg)
    modal_gone(pg)
    open_issue()
    issuing = pg.get_by_test_id('pt-issue')
    expect(issuing).to_have_class(re.compile(r'ant-btn-loading'))
    check('关闭后重开，在途签发仍只有一次', len(held) == 1)
    with pg.expect_response(lambda response: response.url == endpoint and response.request.method == 'POST'):
        held[0].fulfill(status=201, json={'token': late_token})
    expect(issuing).not_to_have_class(re.compile(r'ant-btn-loading'))
    check('关闭后的迟到成功不显示原文，也不关闭新表单', pg.get_by_test_id('pt-fresh').count() == 0
          and pg.get_by_test_id('pt-draft-name').is_visible() and late_token not in pg.content())
    cancel(pg)
    modal_gone(pg)
    after_late = card_snapshot()
    after_state = card_state()
    same_text = pristine_state['text'] == after_state['text']
    check('迟到令牌不进截图，卡片像素与请求前一致', late_token.encode() not in after_late and pristine == after_late,
          {'size': [png_size(pristine), png_size(after_late)], 'same_text': same_text,
           'pixels': None if pristine == after_late or png_size(pristine) != png_size(after_late) else pixel_diff(pristine, after_late, after_state['box']),
           'focus': [pristine_state['focus'], after_state['focus']], 'focus_visible': [pristine_state['focus_visible'], after_state['focus_visible']],
           'box': [pristine_state['box'], after_state['box']], 'main': [pristine_state['main'], after_state['main']],
           'head': [pristine_state['head'], after_state['head']],
           'text_diff': None if same_text else [re.sub(r'wmu_[A-Za-z0-9_-]{20,}', '<令牌>', l).replace(late_token, '<令牌>')
                                                for l in after_state['text'].splitlines() if l not in pristine_state['text'].splitlines()][:5]})
    ctx.close()
    check('已签发的令牌和迟到合成令牌均不出现在浏览器日志', all(
        value not in line for value in (token, late_token) for line in browser_logs))

    print('五、非属主')
    ctx = ctx_for(cfg['session_other']); pg = ctx.new_page(); pg.set_default_timeout(15000)
    pg.goto(f'{M}/settings'); pg.wait_for_selector('[data-testid=settings-by-admin]'); pg.wait_for_selector('[data-testid=pd-list]')
    parts = pg.locator('[data-testid^=settings-parts-]').all_inner_texts()
    body = pg.locator('main').inner_text()
    check('设置页只剩和他有关的两块：代办委托、关于；没有个人令牌、巡检、备份和口令，写明由管理员设置', [x.strip() for x in parts] == ['代办委托', '关于'] and pg.locator('[data-testid=pt-new], [data-testid=pt-problem]').count() == 0 and '由管理员设置' in body, (parts, body[:400]))
    pg.get_by_test_id('settings-parts-about').click(); pg.get_by_text('构建提交').wait_for()
    check('点「关于」换成那一块，地址跟着变；手写别人那块的地址，也只到自己看得见的第一块', 'v=about' in pg.url and pg.locator('[data-testid=pd-list]').count() == 0, pg.url)
    pg.goto(f'{M}/settings?v=backup'); pg.wait_for_selector('[data-testid=pd-list]')
    check('没有的那一块：回到第一块，不出导入导出', pg.get_by_role('button', name='导入 JSON').count() == 0 and pg.get_by_test_id('settings-parts-delegations').get_attribute('aria-pressed') == 'true')
    ctx.close()

    print('六、正式地址拒绝')
    ctx = ctx_for(cfg['session_owner']); pg = ctx.new_page(); pg.set_default_timeout(15000)
    pg.route('**/api/owner/personal-tokens', lambda r: r.fulfill(status=403, json={
        'error': 'personal_token_surface_denied', 'message': '请从市场的正式地址打开个人令牌设置。',
    }))
    pg.goto(f'{M}/settings')
    problem = pg.locator('[data-testid=pt-problem]')
    problem.wait_for()
    text = problem.inner_text()
    check('正式地址被拒时，卡片告诉属主改用 HTTPS 或联系部署维护方', 'HTTPS' in text and '部署维护方' in text
          and pg.locator('[data-testid=pt-new]').count() == 0, text)
    ctx.close(); b.close()
print(f'\npersonal-tokens-browser: {ok} 过 / {fail} 败'); sys.exit(1 if fail else 0)
