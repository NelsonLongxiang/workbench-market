"""「等你拍板」三处同数的浏览器回归；由 scripts/home-count-browser.mjs 起合成实例、造好数据后调用，参数为配置 JSON 路径。
phase=lead（team-a 的负责人，也是会话登录的管理员、没有管理层授予）：两件交给 team-a、等他放行的事项 → 侧栏角标、总结句、卡片区件数都是 2；
  要到别处处理的不进这三处，单列一组；没有「可以代办」那一组。不刷新页面，当场放行一件 → 三处一起变成 1；
  再放行一件 → 角标消失、总结句不再说有等你拍板的、卡片区为 0。建立人 alpha：这两件等的是负责人放行，不轮到他 → 三处都是 0。
phase=proxy（只有管理层授予）：两件交给没有负责人的 team-b → 在「可以代办」那一组，不进角标、不算进总结句的等你拍板数，三处都是 0。"""
import json, os, re, sys, urllib.request
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout
cfg = json.load(open(sys.argv[1])); M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def soft(fn):
    """等条件成立；等不到不在这里抛错，照常往下，由后面原来的断言报（带着当时的值）"""
    try: fn()
    except PWTimeout: pass
def until(pg, pred, timeout=10000):
    """等测试这边记下的状态（请求日志/截留队列）满足 pred：每 20 毫秒看一次，期间照常处理截下的请求；到点就停，不抛错"""
    for _ in range(timeout // 20):
        if pred(): return
        pg.wait_for_timeout(20)
def painted(pg):
    """等页面再画两帧"""
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
def attention(session):
    req = urllib.request.Request(M + '/api/attention', headers={'cookie': f'session_id={session}', 'sec-fetch-site': 'same-origin'})
    return json.load(urllib.request.urlopen(req)).get('items', [])
def three(pg):
    """页面上的三个数：角标、总结句里的数、「等你拍板」标题旁的数"""
    badge = pg.locator('[data-testid=nav-pending]')
    summary = pg.locator('[data-testid=home-summary]').inner_text()
    m = re.search(r'有 (\d+) 件等你拍板', summary)
    head = pg.locator('[data-testid=home-decide-n]')  # 一件也没有时首屏给「接着用」，不摆「等你拍板 0」这一段
    return (int(badge.inner_text()) if badge.count() else 0, int(m.group(1)) if m else 0, int(head.inner_text()) if head.count() else 0, summary)
def open_home(b, session):
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    ctx.add_cookies([{'name': 'session_id', 'value': session, 'url': M}])
    pg = ctx.new_page(); pg.set_default_timeout(10000); pg.goto(M + '/')
    pg.wait_for_selector('[data-testid=home-summary]')
    # 等全景与侧栏各自的 /api/attention、/api/auth/me 都回来并画出摘要和人名，再等网络静下来和两帧绘制
    soft(lambda: pg.wait_for_function("() => document.querySelector('.wm-home .wm-sec-h, [data-testid=home-start]') && !document.querySelector('.wm-home .ant-skeleton') && !document.querySelector('[data-testid=home-decide-loading]') && (document.querySelector('[data-testid=home-summary]')?.textContent || '').trim().length > 0 && (document.querySelector('[data-testid=wm-me-name]')?.textContent || '').trim().length > 0", timeout=10000))
    soft(lambda: pg.wait_for_load_state('networkidle', timeout=10000)); painted(pg)
    return ctx, pg

with sync_playwright() as p:
    b = p.chromium.launch()
    if cfg['phase'] == 'proxy':
        items = attention(cfg['mgmt_session'])
        proxy = [x for x in items if x.get('answers') and x.get('mine') is False]
        now_ = [x for x in items if x.get('answers') and x.get('mine') is not False]
        check('造出来的数据：管理层（只有管理层授予）有 2 件可以代办（mine 为假）、0 件轮到他', sorted(x.get('source_id') for x in proxy) == sorted(cfg['items']) and not now_, (len(proxy), len(now_)))
        ctx, pg = open_home(b, cfg['mgmt_session'])
        badge, in_sum, head, summary = three(pg)
        check(f'管理层：没有轮到他的，角标、总结句、卡片区三处同数，都是 0（{badge} / {in_sum} / {head}）', badge == 0 and in_sum == 0 and head == 0, summary)
        px = pg.locator('[data-testid=decisions-proxy] [data-testid=decision-card]')
        texts = ' '.join(px.all_inner_texts())
        check(f'那两件在「可以代办」那一组（{px.count()} 张），总结句说「另有 2 件别人的事你可以代办」、不算进等你拍板', px.count() == 2 and all(t in texts for t in cfg['titles']) and '另有 2 件别人的事你可以代办' in summary and '件等你拍板' not in summary, (texts, summary))
        check('「等你拍板」里没有卡片', pg.locator('[data-testid=decisions-now] [data-testid=decision-card]').count() == 0)
        ctx.close(); b.close()
        print(f'home-count-browser（管理层代办）: {ok} passed / {fail} failed'); sys.exit(1 if fail else 0)
    items = attention(cfg['lead_session'])
    mine_now = [x for x in items if x.get('answers') and x.get('mine') is not False]
    elsewhere = [x for x in items if not x.get('answers')]
    check(f'造出来的数据：负责人有 2 件轮到他能当场办的、{len(elsewhere)} 件要到别处处理的', sorted(x.get('source_id') for x in mine_now) == sorted(cfg['items']) and len(elsewhere) >= 3, (len(mine_now), len(elsewhere)))
    ctx, pg = open_home(b, cfg['lead_session'])
    badge, in_sum, head, summary = three(pg)
    check(f'负责人：角标、总结句、卡片区件数三处同数，都是 2（{badge} / {in_sum} / {head}）', badge == 2 and in_sum == 2 and head == 2, summary)
    now = pg.locator('[data-testid=decisions-now] [data-testid=decision-card]')
    texts = ' '.join(now.all_inner_texts())
    check('「等你拍板」里就是那两件，都带「派出去」', now.count() == 2 and all(t in texts for t in cfg['titles']) and texts.count('派出去') == 2, texts)
    other = pg.locator('[data-testid=decisions-elsewhere] [data-testid=decision-card]')
    # 全景每类只列前三条（产品形态研究 5.1 B），多的给「还有 N 条」入口；总数在汇总格上，和总结句同数
    shown = min(len(elsewhere), 3)
    more_el = pg.locator('[data-testid=home-more-elsewhere]')
    tile_n = pg.locator('[data-testid=home-tiles-elsewhere-n]')
    check(f'要到别处处理的单列一组（列 {other.count()} 张，共 {len(elsewhere)} 件），总结句另说一句、不算进等你拍板',
          other.count() == shown and f'{len(elsewhere)} 件要到别处处理' in summary
          and (tile_n.count() == 1 and tile_n.inner_text().strip() == str(len(elsewhere)))
          and ((more_el.count() == 1 and f'还有 {len(elsewhere) - 3} 条' in more_el.inner_text()) if len(elsewhere) > 3 else more_el.count() == 0),
          (summary, other.count(), tile_n.all_inner_texts(), more_el.all_inner_texts()))
    check('负责人这一视角没有「可以代办」那一组', pg.locator('[data-testid=decisions-proxy]').count() == 0)
    # 汇总格（产品形态研究 S2、S4）：「轮到你拍板」的数字和总结句同数；点一格只看那一类，再点一下回到全部
    now_n = pg.locator('[data-testid=home-tiles-now-n]')
    check('汇总格「轮到你拍板」和总结句同数', now_n.count() == 1 and now_n.inner_text().strip() == '2' and '有 2 件等你拍板' in summary, (now_n.all_inner_texts(), summary))
    el_tile = pg.locator('[data-testid=home-tiles-elsewhere]')
    el_tile.click()
    soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=home-tiles-elsewhere]')?.getAttribute('aria-pressed') === 'true' && !document.querySelector('[data-testid=decisions-now]')", timeout=5000))
    check('点「要到别处处理」：这一格选中，下面只剩这一类', el_tile.get_attribute('aria-pressed') == 'true'
          and pg.locator('[data-testid=decisions-now]').count() == 0 and pg.locator('[data-testid=decisions-elsewhere]').count() == 1)
    el_tile.click()
    soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=home-tiles-elsewhere]')?.getAttribute('aria-pressed') === 'false' && !!document.querySelector('[data-testid=decisions-now]')", timeout=5000))
    check('再点一下：回到全部，两类都在', el_tile.get_attribute('aria-pressed') == 'false'
          and pg.locator('[data-testid=decisions-now]').count() == 1 and pg.locator('[data-testid=decisions-elsewhere]').count() == 1)
    # 选中的那一格没了（要到别处处理的都办完了、格子不出了）：当没选，下面照常列全部，不留一片空、也不会没有格子可以点掉。
    # 这一步把「关注」截成只剩轮到他的两件，再发一次「关注变了」；核完放开、读回真数据，后面照旧
    el_tile.click()
    soft(lambda: pg.wait_for_function("() => !document.querySelector('[data-testid=decisions-now]')", timeout=5000))
    att_pat = re.compile(r'/api/attention$')
    pg.route(att_pat, lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'items': mine_now, 'counts': {'total': len(mine_now)}, 'sources': {}})))
    pg.wait_for_timeout(2100)  # 「关注」有 2 秒的共用缓存（api.ts 的 SHARED_TTL），过了再发事件才会重读
    pg.evaluate("() => window.dispatchEvent(new Event('wm-attention-changed'))")
    soft(lambda: pg.wait_for_function("() => !document.querySelector('[data-testid=home-tiles-elsewhere]') && document.querySelectorAll('[data-testid=decisions-now] [data-testid=decision-card]').length === 2", timeout=10000))
    check('选中的「要到别处处理」没了：回到全部，轮到他的两件照常列出，没有哪一格是选中的',
          pg.locator('[data-testid=home-tiles-elsewhere]').count() == 0 and pg.locator('[data-testid=decisions-now] [data-testid=decision-card]').count() == 2
          and pg.locator('[data-testid=home-tiles] [aria-pressed=true]').count() == 0)
    pg.unroute(att_pat)
    pg.wait_for_timeout(2100)
    pg.evaluate("() => window.dispatchEvent(new Event('wm-attention-changed'))")
    soft(lambda: pg.wait_for_selector('[data-testid=home-tiles-elsewhere]', timeout=10000))
    check('那一格回来了也不自动选回去：没有哪一格是选中的，轮到他的两件还在',
          pg.locator('[data-testid=home-tiles-elsewhere][aria-pressed=false]').count() == 1 and pg.locator('[data-testid=home-tiles] [aria-pressed=true]').count() == 0
          and pg.locator('[data-testid=decisions-now] [data-testid=decision-card]').count() == 2)
    # 完整列表（/attention，全景「全部 →」链过去）：同一张卡、同一个算法——等你拍板的件数和全景一样，要到别处处理的单列
    pa = ctx.new_page(); pa.set_default_timeout(10000); pa.goto(M + '/attention?view=cards'); pa.wait_for_selector('[data-testid=attention-summary]')
    soft(lambda: pa.wait_for_function("() => { const s = (document.querySelector('[data-testid=attention-summary]')?.textContent || '').trim(); return s.length > 0 && !s.includes('正在读') && !document.querySelector('.wm-home .ant-skeleton'); }", timeout=10000)); painted(pa)
    a_sum = pa.locator('[data-testid=attention-summary]').inner_text()
    a_now = pa.locator('[data-testid=attention-now] [data-testid=decision-card]').count()
    a_else = pa.locator('[data-testid=attention-elsewhere] [data-testid=decision-card]').count()
    check(f'完整列表：总结句和全景同一句，等你拍板 {a_now} 张、要到别处处理的 {a_else} 张', a_sum == summary and a_now == 2 and a_else == len(elsewhere), (a_sum, summary))
    pa.locator('[data-testid=attention-filter]').get_by_text('等审核', exact=False).first.click()
    soft(lambda: pa.locator('[data-testid=attention-now]').wait_for(state='detached', timeout=10000)); painted(pa)
    check('按类别筛：只看「等审核」时等你拍板那一组不在了，总结句不变', pa.locator('[data-testid=attention-now]').count() == 0 and pa.locator('[data-testid=attention-summary]').inner_text() == a_sum)
    pa.close()
    # 当场放行一件（不刷新页面）：三处一起从 2 变成 1。角标不能直接没了
    now.first.get_by_role('button', name=re.compile('派出去')).click()
    soft(lambda: pg.wait_for_function("document.querySelectorAll('[data-testid=decisions-now] [data-testid=decision-card]').length === 1", timeout=10000))
    soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=nav-pending]')?.textContent?.trim() !== '2'", timeout=10000))
    soft(lambda: pg.wait_for_load_state('networkidle', timeout=10000)); painted(pg)
    badge, in_sum, head, summary = three(pg)
    check(f'办完一件，三处一起从 2 变成 1（{badge} / {in_sum} / {head}）', badge == 1 and in_sum == 1 and head == 1, summary)
    one = pg.locator('[data-testid=decisions-now]').evaluate("(g) => { const a = g.getBoundingClientRect(), b = g.firstElementChild.getBoundingClientRect(); return [g.children.length, Math.round(a.width - b.width)]; }")
    check('只剩一张时，这一张铺满一行', one == [1, 0], one)
    # 再放行一件：三处都是 0
    pg.locator('[data-testid=decisions-now] [data-testid=decision-card]').first.get_by_role('button', name=re.compile('派出去')).click()
    soft(lambda: pg.wait_for_function("!document.querySelector('[data-testid=nav-pending]')", timeout=10000))
    soft(lambda: pg.wait_for_function("() => document.querySelectorAll('[data-testid=decisions-now] [data-testid=decision-card]').length === 0 && (document.querySelector('[data-testid=home-summary]')?.textContent || '').includes('眼下没有要你当场拍板的')", timeout=10000))
    soft(lambda: pg.wait_for_load_state('networkidle', timeout=10000)); painted(pg)
    badge, in_sum, head, summary = three(pg)
    check(f'都放行之后三处一起变成 0（{badge} / {in_sum} / {head}），总结句不再说有等你拍板的', badge == 0 and in_sum == 0 and head == 0 and '眼下没有要你当场拍板的' in summary, summary)
    ctx.close()
    # 建立人：这件事（已派出去）不轮到他
    ctx, pg = open_home(b, cfg['alpha_session'])
    badge, in_sum, head, summary = three(pg)
    check(f'建立人 alpha：没有轮到他的，三处都是 0（{badge} / {in_sum} / {head}）', badge == 0 and in_sum == 0 and head == 0, summary)
    # 外壳两处：用户卡写显示名（不是登录名），头像取显示名首字；两个字的按钮不插空格（全站一处设）
    me_name = pg.locator('[data-testid=wm-me-name]').inner_text().strip()
    me_av = pg.locator('[data-testid=wm-me-avatar]').inner_text().strip()
    check(f'用户卡写显示名、头像取显示名首字（{me_name} / {me_av}）', me_name == 'Synthetic alpha' and me_av == 'S', (me_name, me_av))
    pg.goto(M + '/work-items'); pg.wait_for_selector('[data-testid=work-items-views]')
    btn = pg.get_by_role('button', name='刷新').first
    check('两个字的按钮不在字中间插空格（「刷新」不是「刷 新」）', btn.inner_text().strip() == '刷新', btn.inner_text())
    # 地址里带视角和席位（驾驶舱「AI 员工」点卡过来的）：页面认得；这个视角还不能用时退回能看的、告诉一声，不报错
    pg.goto(M + '/work-items?view=seats&seat=s-synthetic'); pg.wait_for_selector('[data-testid=work-items-views]')
    soft(lambda: pg.locator('[data-testid=work-items-url-filter], [data-testid=work-items-url-filter-note]').first.wait_for(state='visible', timeout=10000))
    soft(lambda: pg.wait_for_load_state('networkidle', timeout=10000)); painted(pg)
    shown = pg.locator('[data-testid=work-items-url-filter], [data-testid=work-items-url-filter-note]')
    check('事项列表认地址里的 view / seat：要么按它筛着，要么说清这个视角还看不了', shown.count() >= 1 and pg.locator('.ant-alert-error').count() == 0, shown.all_inner_texts())
    # 一件都没有时给下一步去哪，不是只有一句「没有」
    pg.route(re.compile(r'/api/attention$'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'items': [], 'counts': {'total': 0}, 'sources': {}})))
    pg.goto(M + '/')
    soft(lambda: pg.locator('[data-testid=home-empty-market]').wait_for(timeout=10000))
    go = pg.locator('[data-testid=home-empty-market]')
    whole = pg.locator('main').inner_text()
    check('一件也没有、也没开过台：「没有要你拍板的」只说一遍，给一个主按钮去工作台市场，不摆「等你拍板 0」和空的图',
          go.count() == 1 and whole.count('眼下没有要你拍板的') == 1 and pg.locator('[data-testid=home-decide-n], main .ant-empty').count() == 0
          and pg.locator('main .ant-btn-primary, main .wm-go-btn').count() == 1, whole)
    if go.count() == 1:
        go.click(); soft(lambda: pg.wait_for_url(M + '/market', timeout=10000))
    check('点了就到工作台市场', pg.evaluate('location.pathname') == '/market', pg.evaluate('location.pathname'))
    ctx.close()
    # 卡片上的链接和两种要填的答法（条目用页面里截下来的合成夹具）：
    #   接口地址、路由表里没有的页面不做成链接；MCP 权限申请「不给」可写一句理由（可空）；对接外部账号勾「新建」要再确认一次
    syn = [
        {'source': 'relation-proposals', 'source_id': '9001', 'category': 'grant', 'title': '合成：关系的提议', 'waiting_for': 'person:x', 'waiting_for_name': '合成同事甲', 'since': '2026-11-12T00:00:00Z', 'answers': [], 'object': '', 'phase': '', 'link': '/teams', 'mine': True},
        {'source': 'relation-proposals', 'source_id': '9003', 'category': 'grant', 'title': '合成：另一条关系的提议（新形状）', 'waiting_for': 'person:synthetic-beta', 'since': '2026-11-12T00:00:00Z', 'answers': [], 'object': '', 'phase': 'team-lead', 'link': '/team', 'mine': True, 'creator': {'principal': 'person:synthetic-beta', 'display_name': 'Synthetic beta'}},
        {'source': 'principal-pending', 'source_id': 'synthetic:ext-1', 'category': 'grant', 'title': '合成账号等对接到主体', 'waiting_for': 'synthetic:ext-1', 'since': '2026-11-12T00:00:00Z', 'answers': ['bind'], 'object': '', 'phase': '', 'link': '/api/principals/pending', 'mine': True},
        {'source': 'mcp-access', 'source_id': '9002', 'category': 'grant', 'title': 'MCP 会话 合成会话 申请用市场的 2 个工具（含写）', 'waiting_for': 'mcp:合成会话', 'since': '2026-11-12T00:00:00Z', 'answers': ['approve', 'reject'], 'object': '', 'phase': '', 'link': '/mcp-gateways?access_request=9002', 'mine': True,
         'detail': {'session': '合成会话', 'tools': [{'tool': 'owner_choice_list', 'category': 'read'}, {'tool': 'owner_lesson_write', 'category': 'write'}], 'reason': '合成：想照着以前选的先排一遍'}},
        {'source': 'mcp-access', 'source_id': '9004', 'category': 'grant', 'title': 'MCP 会话 合成旧会话 申请工具：list_rows', 'waiting_for': 'mcp:合成旧会话', 'since': '2026-11-12T00:00:00Z', 'answers': ['approve', 'reject'], 'object': '', 'phase': '', 'link': '/mcp-gateways?access_request=9004', 'mine': True},  # 没带明细的旧应答
        # 对端公钥待确认（和服务端 a2a-peers 来源同形）：两个答法走条目自带的答复入口
        {'source': 'a2a-peers', 'source_id': 'peer-syn-1', 'category': 'grant', 'title': '合成对端的名片公钥变了，向对端核对新指纹后，在这里填入完整指纹确认，或者停用这个对端', 'waiting_for': 'https://peer.example.invalid', 'since': '2026-11-12T00:00:00Z', 'answers': ['confirm-key', 'disable'], 'object': '', 'phase': '', 'link': None, 'mine': True,
         'answer_via': {'method': 'POST', 'path': '/api/a2a/peers/peer-syn-1/confirm-key', 'answers': {
             'confirm-key': {'body': {'from_attention': True}, 'input': {'fingerprint': {'to': 'fingerprint', 'required': True, 'max': 71}}},
             'disable': {'path': '/api/a2a/peers/peer-syn-1/disable', 'body': {'from_attention': True}, 'input': {'reason': {'to': 'reason', 'required': True, 'max': 500}}}}}},
    ]
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); ctx.add_cookies([{'name': 'session_id', 'value': cfg['lead_session'], 'url': M}])
    ctx.route('**/api/attention', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'items': syn, 'counts': {'total': len(syn)}, 'sources': {}})))
    sent = []
    who = lambda i, name, kind='person', status='active': {'id': i, 'kind': kind, 'display_name': name, 'owner': False, 'status': status}
    ctx.route('**/api/principals', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'principals': [who('user:syn-a', '合成同事甲'), who('user:syn-b', '合成同事乙'), who('user:syn-c', '合成同事乙'), who('user:syn-d', '合成停用的', status='disabled'), who('seat:syn-e', '合成席位', 'seat')]})))
    ctx.route('**/api/attention/answer', lambda r: (sent.append(json.loads(r.request.post_data or '{}')), r.fulfill(status=200, content_type='application/json', body='{"ok":true}')))
    pg = ctx.new_page(); pg.set_default_timeout(10000); pg.goto(M + '/attention?view=cards'); pg.wait_for_selector('[data-testid=decision-card]')
    soft(lambda: pg.wait_for_function(f"() => document.querySelectorAll('[data-testid=decision-card]').length >= {len(syn)}", timeout=10000)); painted(pg)
    card = lambda t: pg.locator('[data-testid=decision-card]', has_text=t).first
    check('路由表里没有的页面（/teams）不做成坏链接，按来源给缺省去处（团队页）', card('合成：关系的提议').locator('a.wm-decision-more').get_attribute('href') == '/team')
    check('新形状的关系提议自带 /team：要到别处处理的卡都有去处', card('另一条关系的提议').locator('a.wm-decision-more').get_attribute('href') == '/team')
    heads = ' '.join(pg.locator('[data-testid=decision-card] .wm-decision-head').all_inner_texts())
    check('卡片第一行不露主体键和来源代号（person: / synthetic: / mcp: / task-center）', not any(x in heads for x in ['person:', 'synthetic:', 'mcp:', 'task-center']) and 'Synthetic beta' in heads and '一个外部账号' in heads and '合成同事甲' in heads, heads)
    check('接口地址（/api/…）不做成链接', card('合成账号').locator('a.wm-decision-more[href^="/api"]').count() == 0)
    check('站内真有的页面照样是链接', card('合成旧会话').locator('a.wm-decision-more').get_attribute('href') == '/mcp-gateways?access_request=9004')
    mc = card('合成会话'); says = [mc.locator('.wm-decision-title').inner_text(), mc.locator('[data-testid=decision-grant]').inner_text().split('\n')]
    check('AI 会话申请市场的工具：要哪几个、哪些会改数据、拿去干什么，卡上就写成人话；都写全了，不再给「看详情」', mc.locator('a.wm-decision-more').count() == 0 and says == ['AI 会话「合成会话」想用市场的 2 个工具', ['只读：读属主做过的选择（owner_choice_list）', '申请理由：合成：想照着以前选的先排一遍', '会改数据：把几次选择写成一条经验（owner_lesson_write）']], says)
    mc.get_by_role('button', name=re.compile('不\\s*给')).click()
    soft(lambda: mc.locator('textarea').wait_for(state='visible', timeout=10000))
    check('MCP 权限申请「不给」：列出现成的理由、下面一格可以补一句；一个都不点也能直接确定', mc.get_by_role('button', name='用途没写清', exact=True).count() == 1 and mc.locator('textarea').count() == 1 and mc.get_by_role('button', name=re.compile('确定')).is_enabled())
    check('展开理由时只留「确定不给」和「取消」，「批准」先收起来', mc.get_by_role('button', name=re.compile('批\\s*准')).count() == 0 and mc.locator('[data-testid=decision-cancel]').count() == 1)
    mc.locator('[data-testid=decision-cancel]').click()
    soft(lambda: mc.locator('textarea').wait_for(state='detached', timeout=10000))
    check('「取消」收起理由框、回到原来两个按钮', mc.locator('textarea').count() == 0 and mc.get_by_role('button', name=re.compile('批\\s*准')).count() == 1)
    mc.get_by_role('button', name=re.compile('不\\s*给')).click()
    soft(lambda: mc.locator('textarea').wait_for(state='visible', timeout=10000))
    pg.wait_for_timeout(300); small = pg.evaluate(open('scripts/lib/mouse-targets.js', encoding='utf-8').read(), '[data-testid=reason-pick]')
    check('现成的理由每个都点得到（不小于 32 见方）', small == [], small)
    mc.get_by_role('button', name='先用只读的', exact=True).click(); mc.locator('textarea').fill('先不开'); mc.get_by_role('button', name=re.compile('确定')).click()
    until(pg, lambda: any(x.get('source') == 'mcp-access' for x in sent))
    check('理由带在请求里：点的那个，加上补的那句', any(x.get('source') == 'mcp-access' and x.get('answer') == 'reject' and x.get('input', {}).get('note') == '先用只读的；先不开' for x in sent), sent)
    kc = card('合成对端的名片公钥变了')
    kbtn = [t.strip() for t in kc.locator('.wm-decision-actions button').all_inner_texts()]
    check('对端公钥卡片：两个按钮写「确认新公钥」「停用这个对端」，不露 confirm-key、disable 这类代号', kbtn == ['确认新公钥', '停用这个对端'] and not any(re.search('[A-Za-z]', t) for t in kbtn), kbtn)
    kc.get_by_role('button', name='确认新公钥').click()
    soft(lambda: kc.locator('textarea').wait_for(state='visible', timeout=10000))
    ph = kc.locator('textarea').get_attribute('placeholder') or ''
    check('点「确认新公钥」：输入框提示填完整的新指纹，不说「理由」；确定按钮就写「确认新公钥」（不叠成「确定确认新公钥」）', '指纹' in ph and '理由' not in ph and kc.locator('[data-testid=decision-confirm]').inner_text().replace(' ', '') == '确认新公钥', (ph, kc.locator('[data-testid=decision-confirm]').inner_text()))
    kc.locator('[data-testid=decision-cancel]').click()
    soft(lambda: kc.locator('textarea').wait_for(state='detached', timeout=10000))
    allbtn = ' '.join(pg.locator('[data-testid=decision-card] button').all_inner_texts())
    check('「关注」里所有卡片的按钮都不露答法代号', not re.search(r'\b(confirm-key|disable|approve|reject|release|withdraw|finish|bind|verify)\b', allbtn), allbtn)
    # 外部账号对到人：从名单里点，不用打标识；名单里没有才新建，标识按账号名填好
    pc = card('合成账号'); pc.get_by_role('button', name=re.compile('对\\s*接')).click()
    soft(lambda: pc.locator('[data-testid=decision-bind-person]').wait_for(state='visible', timeout=10000))
    check('点「对接」：给一个选人的下拉，没有要打字的框；没选人之前不能确定', pc.locator('textarea').count() == 0 and pc.locator('[data-testid=decision-bind-name]').count() == 0 and pc.locator('[data-testid=decision-confirm]').is_disabled())
    pc.locator('[data-testid=decision-bind-person]').click(); pg.wait_for_timeout(400)
    names = [x.strip() for x in pg.locator('.ant-select-dropdown:visible .ant-select-item-option').all_inner_texts()]
    check('名单里只有在用的人，写名字；重名的带上标识，停用的和席位不进来', names == ['合成同事甲', '合成同事乙（syn-b）', '合成同事乙（syn-c）'], names)
    pg.locator('.ant-select-dropdown:visible .ant-select-item-option', has_text='合成同事甲').click()
    pc.locator('[data-testid=decision-confirm]').click()
    until(pg, lambda: any(x.get('source') == 'principal-pending' for x in sent))
    check('选了人就能确定：发出去的是那个人的标识，不带新建', [x.get('input') for x in sent if x.get('source') == 'principal-pending'] == [{'principal': 'user:syn-a'}], sent)
    sent[:] = [x for x in sent if x.get('source') != 'principal-pending']
    pc.get_by_role('button', name=re.compile('对\\s*接')).click(); pc.locator('[data-testid=decision-bind-create]').click()
    check('名单里没有这个人：勾「新建」，标识按账号名填好', pc.locator('[data-testid=decision-bind-name] input, input[data-testid=decision-bind-name]').first.input_value() == 'ext-1', pc.inner_text())
    pc.locator('[data-testid=decision-bind-name] input, input[data-testid=decision-bind-name]').first.fill('synthetic-new')
    pc.locator('[data-testid=decision-confirm]').click()
    # 证明「没确认不发」：等再确认弹层出来（或回归时请求已发出），再等两帧让同步/微任务请求落到截留列表
    dlg = pg.locator('[role=dialog]:visible [data-testid=decision-action-confirm-submit]')
    until(pg, lambda: dlg.count() >= 1 or any(x.get('source') == 'principal-pending' for x in sent))
    painted(pg)
    check('勾了「新建主体」：先弹再确认一次，没确认不发', dlg.count() >= 1 and not any(x.get('source') == 'principal-pending' for x in sent))
    pg.get_by_role('button', name='新建并对接').click()
    until(pg, lambda: any(x.get('source') == 'principal-pending' for x in sent))
    check('确认之后发：对到的主体、create 为真', any(x.get('source') == 'principal-pending' and x.get('input', {}).get('principal') == 'user:synthetic-new' and x.get('input', {}).get('create') is True for x in sent), sent)
    ctx.close()
    shot = os.environ.get('WM_SHOT')  # 本机看样子用，CI 不设
    # 理由和答复不用打字（属主 2026-12-24 的 OA 产品设计规范）：验收打回、答席位的提问，都是点一个现成的再交；席位给了选项的照旧点选项
    asks = {'w1': [{'id': 'a1', 'status': 'open', 'question': '合成：数量对不上，要不要先停', 'options': []}], 'w2': [{'id': 'a2', 'status': 'open', 'question': '合成：按哪个口径', 'options': ['旧口径', '新口径']}]}
    item = lambda i, source, sid, title, answers: {'source': source, 'source_id': sid, 'category': 'ask' if source == 'seat-asks' else 'accept', 'title': title, 'waiting_for': 'person:synthetic-beta', 'since': '2026-11-12T0%d:00:00Z' % i, 'answers': answers, 'object': 'work-item:w%d' % i, 'phase': '', 'link': '/work-items/w%d' % i, 'mine': True}
    todo = [item(1, 'seat-asks', 'w1:a1', '合成：数量对不上，要不要先停', ['answer']), item(2, 'seat-asks', 'w2:a2', '合成：按哪个口径（可选：旧口径 / 新口径）', ['answer']), item(3, 'work-items', 'w3', '合成：到货数量核对完了', ['verify', 'return'])]
    ctx = b.new_context(viewport={'width': 1366, 'height': 768}); ctx.add_cookies([{'name': 'session_id', 'value': cfg['lead_session'], 'url': M}])
    ctx.route('**/api/attention', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'items': todo, 'counts': {'total': len(todo)}, 'sources': {}})))
    told = []
    def work_item(r):
        path = r.request.url.split('/api/work-items/')[1]
        return r.fulfill(status=200, content_type='application/json', body=json.dumps({'item': {'id': path, 'title': '合成', 'state': 'in_progress'}, 'asks': asks.get(path, []), 'events': []}))
    ctx.route(re.compile(r'.*/api/work-items/w\d$'), work_item)
    ctx.route('**/api/attention/answer', lambda r: (told.append(json.loads(r.request.post_data or '{}')), r.fulfill(status=200, content_type='application/json', body='{"ok":true}')))
    pg = ctx.new_page(); pg.set_default_timeout(10000); pg.goto(M + '/attention?view=cards'); pg.wait_for_selector('[data-testid=decision-card]')
    soft(lambda: pg.wait_for_function("() => document.querySelectorAll('[data-testid=decision-card]').length === 3", timeout=10000)); painted(pg)
    card = lambda t: pg.locator('[data-testid=decision-card]', has_text=t).first
    q1, q2, w3 = card('数量对不上'), card('按哪个口径'), card('到货数量核对完了')
    tag = lambda c, text: c.get_by_role('button', name=text, exact=True)
    send = q1.locator('[data-testid=decision-confirm]')
    check('席位的提问没给选项：现成的答复直接排着，没点之前不能交；给了选项的只列选项', tag(q1, '先不办').count() == 1 and send.is_disabled() and q2.locator('[data-testid=reason-pick]').count() == 0 and '旧口径' in q2.inner_text(), (q1.inner_text(), q2.inner_text()))
    tag(q1, '可以，按你说的办').click(); send.click(); until(pg, lambda: len(told) == 1)
    check('点一个答复再交：两下，不打字', told == [{'source': 'seat-asks', 'source_id': 'w1:a1', 'answer': 'answer', 'input': {'text': '可以，按你说的办'}}], (told, q1.inner_text()))
    w3.get_by_role('button', name='打回重做', exact=True).click(); go = w3.locator('[data-testid=decision-confirm]'); go.wait_for()
    off = go.is_disabled(); tag(w3, '数字不对，再核一遍').click()
    if shot: pg.wait_for_timeout(500); pg.screenshot(path=shot.replace('.png', '-点理由.png'))  # 按钮变色的过渡放完再截
    go.click(); until(pg, lambda: len(told) == 2)
    check('打回：点「打回重做」、点一个理由、交上去，三下，不打字；没点理由之前交不了', off and told[-1] == {'source': 'work-items', 'source_id': 'w3', 'answer': 'return', 'input': {'reason': '数字不对，再核一遍'}}, told)
    ctx.close()
    # 停太久的事项（#649，来源 work-items-stuck，类别 glance、没有答法）：单独一组「停太久的」，标签写停了多久；
    # 不在「要到别处处理」、不算等你拍板；总结句另说一句，件数用服务端的 stuck_count（含超出上限没列出来的）
    import datetime
    ago = lambda h: (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=h)).strftime('%Y-%m-%d %H:%M:%S')
    stuck = [
        {'source': 'work-items-stuck', 'source_id': 'wi-synthetic-stuck-1', 'category': 'glance', 'title': '合成：比价表在「在办」停了 30 小时（超过 24 小时算停太久）', 'waiting_for': 'zone/canvas/team-a', 'since': ago(30), 'answers': [], 'object': '', 'phase': '', 'link': '/work-items/wi-synthetic-stuck-1', 'mine': True},
        {'source': 'work-items-stuck', 'source_id': 'wi-synthetic-stuck-2', 'category': 'glance', 'title': '合成：到货核对在「等派出」停了 72 小时（超过 24 小时算停太久）', 'waiting_for': 'zone/canvas/team-a', 'since': ago(72), 'answers': [], 'object': '', 'phase': '', 'link': '/work-items/wi-synthetic-stuck-2', 'mine': True},
        {'source': 'relation-proposals', 'source_id': '9001', 'category': 'grant', 'title': '合成：关系的提议', 'waiting_for': 'person:x', 'since': '2026-11-12T00:00:00Z', 'answers': [], 'object': '', 'phase': '', 'link': '/team', 'mine': True},
    ]
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); ctx.add_cookies([{'name': 'session_id', 'value': cfg['lead_session'], 'url': M}])
    ctx.route('**/api/attention', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'items': stuck, 'counts': {'total': len(stuck), 'stuck_count': 5}, 'sources': {}})))
    pg = ctx.new_page(); pg.set_default_timeout(10000); pg.goto(M + '/attention?view=cards'); pg.wait_for_selector('[data-testid=attention-stuck]')
    soft(lambda: pg.wait_for_function("() => document.querySelectorAll('[data-testid=attention-stuck] [data-testid=decision-card]').length >= 2 && !(document.querySelector('[data-testid=attention-summary]')?.textContent || '').includes('正在读')", timeout=10000)); painted(pg)
    st_cards = pg.locator('[data-testid=attention-stuck] [data-testid=decision-card]')
    tags = pg.locator('[data-testid=attention-stuck] [data-testid=decision-stuck]').all_inner_texts()
    check('/attention：停太久的单独一组，按停得最久的排；要到别处处理的只剩那条提议', st_cards.count() == 2 and '到货核对' in st_cards.nth(0).inner_text() and pg.locator('[data-testid=attention-elsewhere] [data-testid=decision-card]').count() == 1, (st_cards.count(), tags))
    check('/attention：标签写停了多久（不写「等你过目」），旁边不写「等了」', tags == ['停了 3 天', '停了 30 小时'] and '等你过目' not in pg.locator('[data-testid=attention-stuck]').inner_text() and '等了' not in pg.locator('[data-testid=attention-stuck]').inner_text(), tags)
    check('/attention：卡片去事项页', st_cards.nth(1).locator('a.wm-decision-more').get_attribute('href') == '/work-items/wi-synthetic-stuck-1')
    check('/attention：总结句另说停太久的，件数用服务端的 5（列出来的只有 2）', pg.locator('[data-testid=attention-summary]').inner_text() == '眼下没有要你当场拍板的，另有 1 件要到别处处理，5 件停太久。', pg.locator('[data-testid=attention-summary]').inner_text())
    opts = pg.locator('[data-testid=attention-filter]').inner_text()
    check('/attention：筛选里有「停太久 2」，「等过目」不把它们算进去', '停太久 2' in opts and '等过目' not in opts, opts)
    pg.goto(M + '/'); pg.wait_for_selector('[data-testid=decisions-stuck]')
    soft(lambda: pg.wait_for_function("() => document.querySelectorAll('[data-testid=decisions-stuck] [data-testid=decision-card]').length >= 2 && (document.querySelector('[data-testid=home-summary]')?.textContent || '').trim().length > 0", timeout=10000)); painted(pg)
    check('全景：停太久的也单独一组，总结句带「5 件停太久」，不算等你拍板', pg.locator('[data-testid=decisions-stuck] [data-testid=decision-card]').count() == 2 and '5 件停太久' in pg.locator('[data-testid=home-summary]').inner_text() and pg.locator('[data-testid=decisions-now]').count() == 0, pg.locator('[data-testid=home-summary]').inner_text())
    ctx.close()
    # 加载中不先说否定的话：身份、「关注」、事项列表都还没回来时，侧栏底部不写「未登录」，全景不写「没有要你拍板的」、不写 0，事项页不留白也不说「没有」
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); ctx.add_cookies([{'name': 'session_id', 'value': cfg['lead_session'], 'url': M}])
    held = []
    ctx.route(re.compile(r'.*/api/(auth/me|attention|work-items)(\?.*)?$'), lambda r: held.append(r))
    pg = ctx.new_page(); pg.set_default_timeout(10000); pg.goto(M + '/')
    # 证明加载中不先说否定的话：等卡片区骨架出来且 /api/auth/me、/api/attention 都已发出并被截留，再等两帧
    pg.wait_for_selector('[data-testid=home-decide-loading]')  # 名字那一格这时是空的（不可见），等的是卡片区的骨架
    until(pg, lambda: any('/api/auth/me' in r.request.url for r in held) and any('/api/attention' in r.request.url for r in held))
    painted(pg)
    side = pg.locator('[data-testid=wm-side]').inner_text(); summ = pg.locator('[data-testid=home-summary]').inner_text()
    check('全景加载中：侧栏底部不写「未登录」，总结句不写「没有要你拍板的」，卡片区是骨架', '未登录' not in side and '没有要你拍板' not in pg.locator('main').inner_text() and summ.strip() == '' and pg.locator('[data-testid=home-decide-loading]').count() == 1, (side[-40:], summ))
    for r in list(held): r.continue_()
    held.clear(); ctx.unroute(re.compile(r'.*/api/(auth/me|attention|work-items)(\?.*)?$'))
    pg.wait_for_function("() => document.querySelector('[data-testid=wm-me-name]')?.textContent.trim().length > 0")
    pg.wait_for_function("() => document.querySelector('[data-testid=home-summary]')?.textContent.trim().length > 0")
    check('回来以后：侧栏写出人名，总结句写出来，骨架没了', '未登录' not in pg.locator('[data-testid=wm-me-name]').inner_text() and pg.locator('[data-testid=home-decide-loading]').count() == 0)
    ctx.route(re.compile(r'.*/api/(attention|work-items)(\?.*)?$'), lambda r: held.append(r))
    pg.goto(M + '/work-items'); pg.wait_for_selector('[data-testid=work-items-loading]')
    # 证明加载中不说「没有」：等骨架出来且 /api/work-items、/api/attention 都已发出并被截留，再等两帧
    until(pg, lambda: any('/api/work-items' in r.request.url for r in held) and any('/api/attention' in r.request.url for r in held))
    painted(pg)
    check('事项页加载中：是骨架，不留白、不说「没有」', pg.locator('[data-testid=work-items-loading]').count() == 1 and '没有' not in pg.locator('main').inner_text(), pg.locator('main').inner_text()[:80])
    # 列表先回来、「关注」还没回来：「等你拍板」那一组是骨架，不先按状态数出一个数。清单用合成的（一件等我验收、一件在办），没有等拍板的就没有这一组
    wi = lambda i, state: {'id': f'wi-syn-load-{i}', 'title': f'合成：加载中的那件 {i}', 'state': state, 'object': None, 'phase': None, 'seat': None, 'last_progress': None, 'updated_at': '2026-11-12T00:00:00Z'}
    lst = [wi(1, 'ready'), wi(2, 'progress')]
    listed = {'view': 'all', 'views': {k: {'available': k == 'all', 'count': len(lst) if k == 'all' else 0} for k in ('mine', 'seats', 'team', 'all')}, 'items': lst, 'counts': {'ready': 1, 'progress': 1}, 'total': len(lst), 'next_cursor': None}
    mine = [{'source': 'work-items', 'source_id': 'wi-syn-load-1', 'category': 'accept', 'title': '合成：加载中的那件 1', 'waiting_for': '', 'since': '2026-11-12T00:00:00Z', 'answers': ['verify', 'return'], 'object': '', 'phase': '', 'link': '/work-items/wi-syn-load-1', 'mine': True}]
    for r in [r for r in held if '/api/work-items' in r.request.url]: r.fulfill(status=200, content_type='application/json', body=json.dumps(listed))
    pg.wait_for_selector('[data-testid=work-items-group-decide-loading]')
    check('列表回来、「关注」没回来：「等你拍板」那组是骨架，不出「等拍板」和件数，也不先说「没有等你拍板的」', pg.locator('[data-testid=work-items-group-decide]').count() == 0 and pg.locator('[data-testid=work-items-quiet]').count() == 0)
    for r in [r for r in held if '/api/attention' in r.request.url]: r.fulfill(status=200, content_type='application/json', body=json.dumps({'items': mine, 'counts': {'total': 1}, 'sources': {}}))
    ctx.unroute(re.compile(r'.*/api/(attention|work-items)(\?.*)?$'))
    pg.wait_for_selector('[data-testid=work-items-group-decide]')
    check('「关注」回来以后：「等你拍板」那组出来，写着 1 件', pg.locator('[data-testid=work-items-group-decide-loading]').count() == 0 and pg.locator('[data-testid=work-items-group-decide] [data-testid=work-item-row]').count() == 1)
    ctx.close()
    # AI 员工的提问没列全（#720：sources['seat-asks'].more 为 true）：/attention 和全景的总结句下面各写一句「还有更多」；件数照列出来的算。没有这一项就不写
    def open_with_sources(src):
        c = b.new_context(viewport={'width': 1440, 'height': 900}); c.add_cookies([{'name': 'session_id', 'value': cfg['lead_session'], 'url': M}])
        c.route('**/api/attention', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'items': syn[:1], 'counts': {'total': 1}, 'sources': src})))
        p_ = c.new_page(); p_.set_default_timeout(10000); return c, p_
    ctx, pg = open_with_sources({'seat-asks': {'more': True}})
    pg.goto(M + '/attention?view=cards'); pg.wait_for_selector('[data-testid=attention-more]')
    check('AI 员工的提问没列全：/attention 总结句下面写一句「还有更多没列出来」，不用警示色', '还有更多没列出来' in pg.locator('[data-testid=attention-more]').inner_text() and pg.locator('.ant-alert-warning, .ant-alert-error').count() == 0)
    pg.goto(M + '/'); pg.wait_for_selector('[data-testid=home-more]')
    check('全景：总结句下面也写这一句；只有一类时不摆分类格', '还有更多没列出来' in pg.locator('[data-testid=home-more]').inner_text() and pg.locator('[data-testid=home-tiles]').count() == 0)
    ctx.close()
    ctx, pg = open_with_sources({'seat-asks': {}})
    # 证明列全时不出现「还有更多」：more 与 summary 在同一次状态更新里渲染，等 summary 画出非加载文案后再等两帧
    pg.goto(M + '/attention?view=cards')
    soft(lambda: pg.wait_for_function("() => { const t = (document.querySelector('[data-testid=attention-summary]')?.textContent || '').trim(); return t.length > 0 && !t.includes('正在读'); }", timeout=10000)); painted(pg)
    a_more = pg.locator('[data-testid=attention-more]').count()
    pg.goto(M + '/')
    soft(lambda: pg.wait_for_function("() => (document.querySelector('[data-testid=home-summary]')?.textContent || '').trim().length > 0", timeout=10000)); painted(pg)
    h_more = pg.locator('[data-testid=home-more]').count()
    check('列全了（没有 more）：两处都不写这一句', a_more == 0 and h_more == 0, (a_more, h_more))
    ctx.close()
    # #1479：空的部分结果应在两页逐个点名降级来源，不把没权限的来源写成故障。
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['lead_session'], 'url': M}])
    degraded = {'items': [], 'counts': {'total': 0}, 'sources': {
        'tasks': {'label': '任务中心收件', 'visible': False, 'error': 'tasks_source_unavailable'},
        'health': {'label': '团队健康', 'visible': False, 'error': 'health_source_unavailable'},
        'hidden': {'label': '不可见来源', 'visible': False},
    }}
    ctx.route('**/api/attention', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(degraded)))
    for path, page in [('/', 'home'), ('/attention?view=cards', 'attention')]:
        pg = ctx.new_page(); pg.goto(M + path)
        warning = pg.get_by_test_id(page + '-attention-degraded')
        soft(lambda: warning.wait_for(state='visible'))
        text = warning.inner_text() if warning.count() else ''
        check(path + ' 明示每个降级来源', '任务中心收件暂时取不到' in text and '团队健康暂时取不到' in text and '不可见来源' not in text, text)
        summary = pg.get_by_test_id(page + '-summary').inner_text()
        check(path + ' 部分来源故障时限定空态范围', summary == '已获取的来源里没有待办。', summary)
        pg.close()
    ctx.close()
    # 本机看样子用（CI 不设 WM_SHOT）：三组都有内容、按类别筛过、「不给」展开理由，各截一张 1440
    if shot:
        full = syn + [
            {'source': 'work-items', 'source_id': 'wi-synthetic-proxy', 'category': 'accept', 'title': '合成：核对到货数量（等建立人验收）', 'waiting_for': 'person:synthetic-beta', 'since': '2026-11-12T01:00:00Z', 'answers': ['verify', 'return'], 'object': '', 'phase': '', 'link': '', 'mine': False, 'creator': {'principal': 'person:synthetic-beta', 'display_name': 'Synthetic beta'}},
            {'source': 'tasks', 'source_id': 'task-synthetic-1', 'category': 'review', 'kind': 'sop-run', 'title': '合成：样品检验流程 #12 在跑', 'waiting_for': 'task-center', 'since': '2026-11-11T08:00:00Z', 'answers': [], 'object': '', 'phase': '', 'link': '/tasks', 'mine': True},
        ]
        ctx = b.new_context(viewport={'width': 1440, 'height': 900}); ctx.add_cookies([{'name': 'session_id', 'value': cfg['lead_session'], 'url': M}])
        ctx.route('**/api/attention', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'items': full, 'counts': {'total': len(full)}, 'sources': {}})))
        pg = ctx.new_page(); pg.goto(M + '/attention?view=cards'); pg.wait_for_selector('[data-testid=attention-proxy]')
        pg.wait_for_timeout(600)  # 截图前保留（仅 WM_SHOT 生效）：等页面动画与布局排稳后再截三组视图
        pg.screenshot(path=shot.replace('.png', '-三组.png'))
        pg.locator('[data-testid=attention-filter]').get_by_text('待核准', exact=False).first.click()
        pg.wait_for_timeout(400)  # 截图前保留（仅 WM_SHOT 生效）：等 Segmented 滑块切换动画走完后再截按类别筛选图
        pg.screenshot(path=shot.replace('.png', '-按类别.png'))
        mc = pg.locator('[data-testid=decision-card]', has_text='合成会话').first
        mc.get_by_role('button', name=re.compile('不\\s*给')).click()
        soft(lambda: mc.locator('textarea').wait_for(state='visible', timeout=10000)); painted(pg)
        mc.locator('textarea').fill('这个会话只需要读，不给写的工具')
        pg.screenshot(path=shot.replace('.png', '-不给理由.png'))
        ctx.close()
    b.close()
print(f'home-count-browser（负责人）: {ok} passed / {fail} failed'); sys.exit(1 if fail else 0)
