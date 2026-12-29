"""工作台市场（照原型 3fbfd0b 重做的 /market）浏览器回归；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
合成实例里有两个登记的工作台、一个发布了的流程，没有技能。
  · 不是管理员：分类胶囊只有 全部 / 工作台 / 流程 / 技能（「连接器」只给管理员，也不去问），1440 宽三列卡片，同一流程的已绑定台只计一次；
  · 卡片上不挂标签；工作台卡片右下角有「详情」入口，卡片本身照旧去打开；
  · 管理员多一个「连接器」，卡片数 = MCP 上游条数（没有就说为什么空）；
  · 切分类改地址（?k=），只剩那一类；空的一类说为什么空；
  · 不打字也能找：点「最近用过」、点主题就筛（?t=），一页九张、翻到第几页在地址里（?p=），进一个台再回来还在原处；
  · 一个来源读不到只在它那一类给提示，别的照常；应答形状不对不带崩整页；
  · 搜索框里按名字找台里的数据视图：点进搜索框才去读、只读一次；排在卡片上面，写明在哪个台，点了直接打开那一份；
    先给 9 份、其余点「再看」；测试与演示默认不列；没读到照实说、能再试；进不去任何台的人不提这件事（清单用合成的应答，真台真人那一遍在 bench-cell-edit-browser.py）；
  · 管理员才有「管理工作台」，点进去是原来的工作台表格（/market/manage，顶栏「工作台市场 / 管理工作台」）。"""
import json, os, sys, urllib.request
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout
cfg = json.load(open(sys.argv[1]))
M, TOK = cfg['base'], cfg['token']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def api(path):
    with urllib.request.urlopen(urllib.request.Request(M + path)) as r: return json.load(r)

wbs = [w for w in api('/api/workbenches') if w.get('enabled', True)]
sops = [s for s in api('/api/sops') if s.get('status') == 'published' and s.get('slug') != 'task-center']
sk = api('/api/skills'); sk = sk if isinstance(sk, list) else sk.get('items', [])
skills = [k for k in sk if (k.get('versions') or 0) > 0]
bound = {s['workbench_id'] for s in sops if any(w['id'] == s.get('workbench_id') and w['url'] == f'/sop/{s["slug"]}/' for w in wbs)}
independent = [w for w in wbs if w['id'] not in bound]
want = len(independent) + len(sops) + len(skills)

# 弹出层「开好了」：盒子有尺寸、动画的类已经摘掉（和 sider-menu-browser.py 同一个判断）。不用「此刻可见」——动画起点那一帧尺寸是 0
SETTLED = """(sel) => { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect();
  const host = e.closest('.ant-popover, .ant-dropdown'); if (!host || r.width === 0 || r.height === 0) return false;
  return ![...host.classList].some(c => /-(appear|enter|leave)(-|$)/.test(c)) && !host.classList.contains('ant-popover-hidden') && !host.classList.contains('ant-dropdown-hidden'); }"""
def settled(pg, sel, timeout=10000): pg.wait_for_function(SETTLED, arg=sel, timeout=timeout)
def soft(fn):
    """等条件成立；等不到不在这里抛错，照常往下，由后面原来的断言报（带着当时的值）"""
    try: fn()
    except PWTimeout: pass
# 用户卡、口令框都收起来了：页面上没有还看得见的弹出层
NO_POPOVER = """() => ![...document.querySelectorAll('.ant-popover')].some(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.classList.contains('ant-popover-hidden'); })"""
def slow(page):
    """本机模拟慢 runner：WM_BROWSER_CPU_THROTTLE=6 把页面 CPU 放慢 6 倍。缺省不放慢。"""
    import os
    rate = float(os.environ.get('WM_BROWSER_CPU_THROTTLE', '0') or 0)
    if rate > 1: page.context.new_cdp_session(page).send('Emulation.setCPUThrottlingRate', {'rate': rate})

def set_token(pg):
    pg.locator('[data-testid=wm-me]').click()
    pg.locator('[data-testid=wm-me][aria-expanded=true]').wait_for(); settled(pg, '.wm-me-pop')
    pg.locator('.wm-me-pop button', has_text='口令').click()
    pg.locator('.ant-popover input[type=password]').last.wait_for(); settled(pg, '.ant-popover input[type=password]')
    pg.locator('.ant-popover input[type=password]').last.fill(TOK)
    pg.locator('.ant-popover button', has_text='保').last.click()
    pg.wait_for_selector('[data-testid=nav-admin]', timeout=10000)
    pg.keyboard.press('Escape'); pg.mouse.click(800, 64)  # 点页面标题上方的灰底空白关掉用户卡（属主 12-19 选外壳 B：0–58 是页眉，点上去会跳到别的入口）；别点内容区，会点到卡片
    soft(lambda: pg.wait_for_function(NO_POPOVER, timeout=10000))

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    pg = ctx.new_page(); pg.set_default_timeout(10000); slow(pg)
    upstream_asked = []
    pg.on('request', lambda r: upstream_asked.append(r.url) if '/api/mcp/upstreams' in r.url else None)
    pg.goto(M + '/market'); pg.wait_for_selector('[data-testid=mkt-card]')
    check('顶栏标题是导航名「工作台市场」', pg.locator('.wm-top-title').inner_text().strip() == '工作台市场')
    tabs = [t.strip() for t in pg.locator('.wm-mkt-tab').all_inner_texts()]
    check('不是管理员：分类只有 全部 / 工作台 / 流程 / 技能，连接器不出现、也不去问', tabs == ['全部', '工作台', '流程', '技能'] and upstream_asked == [], (tabs, upstream_asked))
    pg.goto(M + '/market?k=连接器'); pg.wait_for_selector('[data-testid=mkt-card]')
    pg.locator('.wm-mkt-loading').wait_for(state='hidden')
    check('不是管理员地址里带 ?k=连接器：落「全部」，仍不去问', pg.locator('.wm-mkt-tab.on').inner_text().strip() == '全部' and upstream_asked == [], upstream_asked)
    check('合成数据里有绑定入口与独立工作台', len(bound) == 1 and len(independent) >= 2 and len(sops) >= 1 and want >= 3, (len(wbs), len(sops)))
    cards = pg.locator('[data-testid=mkt-card]')
    check(f'卡片数 = 该上市场的条数（{cards.count()} / {want}）', cards.count() == want)
    tops = pg.evaluate("[...document.querySelectorAll('[data-testid=mkt-card]')].slice(0,3).map(e=>Math.round(e.getBoundingClientRect().top))")
    widths = pg.evaluate("[...document.querySelectorAll('[data-testid=mkt-card]')].slice(0,3).map(e=>Math.round(e.getBoundingClientRect().width))")
    check('1440 宽：一行三张、等宽', len(set(tops)) == 1 and max(widths) - min(widths) <= 1 and len(tops) == 3, (tops, widths))
    check('没有质量评级（没有来源）', pg.locator('text=质量评级').count() == 0)
    hrefs = pg.evaluate("[...document.querySelectorAll('[data-testid=mkt-card]')].map(e=>e.getAttribute('href'))")
    check('独立台去 /use/<id>，绑定入口直达步骤定义', sorted(hrefs) == sorted(
        [f'/use/{w["id"]}' for w in independent] + [f'/sops/{s["slug"]}?tab=definition' for s in sops]), hrefs)
    check('没有管理员：不露「管理」', pg.locator('[data-testid=mkt-manage]').count() == 0)
    heads = pg.evaluate("[...document.querySelectorAll('[data-testid=mkt-section]')].map(e=>[e.querySelector('h3').innerText,e.querySelector('.wm-sec-n').innerText,new Set([...e.querySelectorAll('[data-testid=mkt-card]')].map(c=>c.dataset.kind)).size])")
    check('「全部」里一类一段，类别数量按独立入口计，卡片上不挂标签', heads == [[k, str(n), 1] for k, n in (('工作台', len(independent)), ('流程', len(sops)), ('技能', len(skills))) if n] and pg.locator('[data-testid=mkt-card] .wm-mkt-tag').count() == 0, heads)
    details = pg.evaluate("[...document.querySelectorAll('.wm-mkt-cell')].map(c=>[c.querySelector('[data-testid=mkt-card]').dataset.kind, c.querySelector('[data-testid=mkt-detail]')?.getAttribute('href')||''])")
    check('每台有且仅有一个详情链接，合并后的详情仍对应原工作台',
          sorted(h for _, h in details if h) == sorted(f'/market/wb/{w["id"]}' for w in wbs)
          and sorted(h for k, h in details if k == '流程' and h) == sorted(f'/market/wb/{i}' for i in bound), details)
    check('「全部」里有上架流程，但不提供执行按钮或 Runner 地址', len(sops) > 0 and not pg.locator('[data-testid=mkt-run], a[href^="/sop/"]').count())
    descs = pg.evaluate("[...document.querySelectorAll('[data-testid=mkt-card]')].map(e=>e.querySelector('.wm-mkt-desc')?.innerText.trim()||'')")
    missing_descs = pg.locator('.wm-mkt-desc-none').all_inner_texts()
    # #1288：缺说明的提示分两种——工作台卡标黄并点名四件事（文案以「待补说明」开头），流程/技能/连接器保持中性占位「待补说明」
    check('每张卡片都有说明区：未填的明确写「待补说明」', all(d for d in descs) and len(missing_descs) == len(bound) and all(d.strip().startswith('待补说明') for d in missing_descs), descs)
    # 缺说明的卡片才带 .wm-mkt-desc-none（工作台是标黄那行，其余是中性占位）；按这个类取样本，
    # 并用 len(...) >= 1 兜住「样本为空时 all([]) 恒真」——否则选不到卡片也会算通过。
    warn = pg.evaluate("[...document.querySelectorAll('[data-testid=mkt-card]')].map(e=>({kind:e.dataset.kind, warn:!!e.querySelector('.wm-mkt-desc-warn'), tag:!!e.querySelector('[data-testid=mkt-desc-missing]'), none:!!e.querySelector('.wm-mkt-desc-none'), text:(e.querySelector('.wm-mkt-desc')?.innerText||'')}))")
    others_missing = [x for x in warn if x['kind'] != '工作台' and x['none']]
    check('#1288 流程/技能/连接器缺说明时不贴「这台」、保持中性占位', len(others_missing) >= 1 and all(not x['warn'] and not x['tag'] and x['text'].strip() == '待补说明' for x in others_missing), others_missing)
    bottoms = pg.evaluate("[...document.querySelectorAll('[data-testid=mkt-card]')].slice(0,3).map(e=>Math.round(e.getBoundingClientRect().bottom))")
    check('同一排卡片底部对齐', len(set(bottoms)) == 1, bottoms)

    pg.get_by_test_id('mkt-search').fill('列表合成 SOP')
    soft(lambda: cards.filter(has_text='在办 25 件').wait_for())
    check('按绑定的名字搜到一张卡，保留在办数、工作台详情和只读步骤入口', cards.count() == 1
          and '在办 25 件' in cards.inner_text() and '看步骤' in cards.inner_text()
          and pg.get_by_test_id('mkt-detail').inner_text() == '工作台详情'
          and not pg.locator('[data-testid=mkt-run], a[href^="/sop/"], .wm-mkt-cell a[href^="/use/"]').count())
    pg.get_by_test_id('mkt-search').fill('')
    pg.get_by_test_id('mkt-tab-工作台').click()
    soft(lambda: pg.wait_for_function("(n) => document.querySelectorAll('[data-testid=mkt-card][data-kind=工作台]').length === n", arg=len(wbs)))
    check('原工作台分类每个入口和详情仍可达', sorted(cards.evaluate_all("els=>els.map(e=>e.getAttribute('href'))")) == sorted(f'/use/{w["id"]}' for w in wbs)
          and sorted(pg.get_by_test_id('mkt-detail').evaluate_all("els=>els.map(e=>e.getAttribute('href'))")) == sorted(f'/market/wb/{w["id"]}' for w in wbs))
    wb_missing = pg.locator('[data-testid=mkt-card][data-kind=工作台] .wm-mkt-desc-none').evaluate_all(
        """els => els.map(e=>({warn:!!e.querySelector('.wm-mkt-desc-warn'), tag:e.dataset.testid==='mkt-desc-missing', text:e.innerText}))""")
    check('#1288 缺说明的工作台卡标黄，并点名用途/来源/维护/更新', len(wb_missing) >= 1 and all(x['warn'] and x['tag'] and all(k in x['text'] for k in ('用途', '数据来源', '谁维护', '更新方式')) for x in wb_missing), wb_missing)

    pg.locator('[data-testid="mkt-tab-流程"]').click()
    # 等地址带上 ?k=、卡片只剩流程
    soft(lambda: pg.wait_for_function("(n) => location.search.includes('k=') && [...document.querySelectorAll('[data-testid=mkt-card]')].length === n && [...document.querySelectorAll('[data-testid=mkt-card]')].every(e => e.dataset.kind === '流程')", arg=len(sops), timeout=10000))
    kinds = set(pg.evaluate("[...document.querySelectorAll('[data-testid=mkt-card]')].map(e=>e.dataset.kind)"))
    check('切到「流程」：地址带 ?k=流程，只剩流程', '?k=' in pg.url and kinds == {'流程'} and pg.locator('[data-testid=mkt-card]').count() == len(sops), (pg.url, kinds))
    pg.reload(); pg.wait_for_selector('[data-testid=mkt-card]')
    pg.locator('.wm-mkt-loading').wait_for(state='hidden')
    check('没有业务图时直接列出工作流程，保留步骤入口且不显示执行按钮',
          pg.get_by_test_id('flow-view-work').get_attribute('aria-pressed') == 'true'
          and pg.get_by_test_id('mkt-process').count() == len(sops)
          and not pg.locator('[data-testid=mkt-run], a[href^="/sop/"]').count())
    check('刷新后停在「流程」', pg.locator('.wm-mkt-tab.on').inner_text().strip() == '流程')
    if not skills:
        pg.locator('[data-testid="mkt-tab-技能"]').click()
        soft(lambda: pg.locator('.ant-empty-description', has_text='还没有发布的技能').wait_for(timeout=10000))
        desc = pg.locator('.ant-empty-description').all_inner_texts()
        check('「技能」空着：说为什么空、下一步，不写「暂无数据」', len(desc) == 1 and '还没有发布的技能' in desc[0] and '暂无数据' not in pg.locator('.wm-page-body').inner_text(), desc)

    # 把应答留在手里再看页面，避免以机器快慢判断有没有互相等待。
    fast = ctx.new_page(); fast.set_default_timeout(10000); slow(fast)
    requested, held_grants, held_slow, held_settings, held_skills = [], [], [], [], []
    fast.on('request', lambda r: requested.append(r.url[len(M):].split('?')[0]) if r.url.startswith(M + '/api/') else None)
    fast.route('**/api/admin/whoami', lambda r: held_grants.append(r))
    fast.route('**/api/settings', lambda r: held_settings.append(r))
    fast.route('**/api/skills', lambda r: held_skills.append(r))
    sample = [{'slug': slug, 'title': title, 'active_version': 1, 'status': 'published', 'has_process_map': slug == 'pack'}
              for slug, title in [('pack', '包装交付'), ('sort', '分拣复核')]]
    fast.route('**/api/sops', lambda r: r.fulfill(json=sample))
    graph = {'goal': '完成交付', 'business': [{'key': 'ship', 'title': '交付', 'after': [], 'output': '签收单'}],
             'work': [{'key': 'pack', 'title': '包装', 'after': [], 'output': '包裹', 'business': ['ship']}]}
    fast.route('**/api/sops/pack/definition?*', lambda r: r.fulfill(json=dict(sample[0], version=1, steps=[], process_map=graph)))
    fast.route('**/api/sops/sort/definition?*', lambda r: held_slow.append(r))
    # 在目录第一次显示内容时取样，后续空闲读取的脚本不计入首屏。
    fast.add_init_script("""{
        const observer = new MutationObserver(() => {
            if (!document.querySelector('[data-testid=flow-peer]')) return;
            observer.disconnect();
            window.firstFlowJS = [...new Map(performance.getEntriesByType('resource')
                .filter(e => e.name.startsWith(location.origin + '/assets/') && new URL(e.name).pathname.endsWith('.js')
                  && e.initiatorType !== 'fetch').map(e => [e.name, e.decodedBodySize])).values()].reduce((a,b) => a+b,0);
        });
        observer.observe(document, { childList:true, subtree:true });
    }""")
    fast.goto(M + '/market?k=流程')
    directory = fast.get_by_test_id('flow-directory')
    soft(lambda: directory.get_by_test_id('flow-peer').wait_for(timeout=4000))
    check('流程直达只读规程，慢定义不挡已有业务图，也不误报失败', directory.get_by_test_id('flow-peer').count() == 1
          and len(held_slow) == 1 and directory.get_by_role('status').count() == 1 and not directory.locator('.ant-alert').count()
          and not any(p in requested for p in ('/api/skills', '/api/workbenches', '/api/settings', '/api/mcp/upstreams', '/api/sop/runs/active')), requested)
    held_grants.pop().fulfill(json={'via': 'grant', 'login': 'user:sample'})
    fast.get_by_test_id('mkt-tab-连接器').wait_for()
    check('授予确认不重复读清单与定义，也不提前问连接器', requested.count('/api/sops') == 1 and
          requested.count('/api/sops/pack/definition') == 1 and '/api/mcp/upstreams' not in requested, requested)
    fast.get_by_test_id('flow-view-work').click()
    fast.get_by_test_id('mkt-search').fill('盘点')
    fast.wait_for_function("() => new URLSearchParams(location.search).get('q') === '盘点' && !document.querySelector('.wm-dir-card')")
    check('仍有定义待回时不提前报没有匹配', not directory.locator('.ant-empty, .ant-alert').count())
    held_slow.pop().fulfill(json=dict(sample[1], version=1, steps=[{'key': 'count', 'title': '盘点'}]))
    fast.get_by_text('匹配步骤 · 盘点').wait_for()
    check('最后一份定义到达后按当前词和视角补齐', not directory.get_by_role('status').count()
          and fast.get_by_test_id('flow-view-work').get_attribute('aria-pressed') == 'true')
    js_bytes = fast.evaluate('window.firstFlowJS || 0')
    check('市场首屏脚本解码后不超过 3.2 MB', 0 < js_bytes <= 3_200_000, js_bytes)
    fast.locator('[data-testid=wm-me-name][aria-busy=false]').wait_for()
    check('市场启动时外壳和会话检查只读一次本人信息', requested.count('/api/auth/me') == 1, requested)
    fast.get_by_test_id('mkt-search').fill('')
    fast.unroute('**/api/settings')
    fast.unroute('**/api/sops/sort/definition?*')
    sort_flow = sample[1]
    fast.route('**/api/sops/sort/definition?*', lambda r: r.fulfill(json=dict(
        sort_flow, version=sort_flow['active_version'], steps=[{'key': 'count', 'title': '新版盘点'}])))
    def return_to_flows():
        fast.get_by_test_id('mkt-tab-工作台').click()
        fast.locator('[data-testid=mkt-card][data-kind=工作台]').first.wait_for()
        fast.get_by_test_id('mkt-tab-流程').click()
        directory.get_by_test_id('flow-view-pending').wait_for()
        fast.locator('.wm-mkt-loading').wait_for(state='hidden')
    def counts():
        return [requested.count('/api/sops/' + slug + '/definition') for slug in ('pack', 'sort')]
    return_to_flows()
    check('回到流程复用两个已完成的同版定义', counts() == [1, 1], counts())
    sample[1]['active_version'] = 2
    return_to_flows()
    check('清单换版只重取改变的定义', counts() == [1, 2] and not directory.locator('.ant-alert').count(), counts())
    fast.get_by_test_id('flow-view-work').click()
    fast.get_by_test_id('mkt-search').fill('盘点')
    check('返回后能搜到新版的步骤', '新版盘点' in directory.inner_text())
    fast.get_by_test_id('mkt-search').fill('')
    sample.pop()
    return_to_flows()
    check('清单撤回后不沿用已读步骤', directory.locator('[data-testid=flow-view-work] span').inner_text() == '1'
          and counts() == [1, 2], counts())
    # 「全部」也需要规程清单。在这里发生的变动，切回流程时同样要能看到。
    fast.unroute('**/api/skills')
    fast.get_by_test_id('mkt-tab-全部').click()
    fast.locator('[data-testid=mkt-section][data-kind=流程]').wait_for()
    sort_flow['active_version'] = 3
    sample.append(sort_flow)
    fast.get_by_test_id('mkt-tab-流程').click()
    directory.get_by_test_id('flow-view-pending').wait_for()
    fast.locator('.wm-mkt-loading').wait_for(state='hidden')
    check('从全部返回也按新清单核对版本，已读同版无需重传', counts() == [1, 3]
          and directory.locator('[data-testid=flow-view-work] span').inner_text() == '2', counts())
    fast.close()
    fast = ctx.new_page(); fast.set_default_timeout(10000); slow(fast)
    requested.clear(); held_settings.clear(); held_skills.clear()
    fast.on('request', lambda r: requested.append(r.url[len(M):].split('?')[0]) if r.url.startswith(M + '/api/') else None)
    fast.route('**/api/settings', lambda r: held_settings.append(r))
    fast.route('**/api/skills', lambda r: held_skills.append(r))
    fast.goto(M + '/market?k=工作台')
    bench = fast.locator('[data-testid=mkt-card][data-kind=工作台]')
    soft(lambda: bench.first.wait_for(timeout=4000))
    check('工作台直达不读流程、技能，慢巡检设置不挡卡片', bench.count() > 0 and len(held_settings) == 1
          and '/api/sops' not in requested and not held_skills, requested)
    held_settings.pop().fulfill(json={'health_interval_seconds': 0})
    fast.unroute('**/api/settings')  # 后续换身份时直接读取新设置，避免关闭页面时仍挂着一条模拟请求。
    fast.get_by_test_id('mkt-tab-全部').click()
    soft(lambda: fast.locator('[data-testid=mkt-section][data-kind=流程]').wait_for(timeout=4000))
    check('全部也能先看已返回的栏目，不重复读台', bench.count() > 0 and requested.count('/api/workbenches') == 1
          and len(held_skills) == 1 and fast.locator('[data-testid=mkt-section][data-kind=流程]').count() == 1, requested)
    fast.get_by_test_id('mkt-tab-工作台').click()
    fast.locator('[data-testid=mkt-tab-工作台][aria-selected=true]').wait_for()
    fast.route('**/api/skills', lambda r: r.fulfill(json=[{'slug': 'latest', 'name': '新条目', 'versions': 1}]))
    fast.get_by_test_id('mkt-tab-技能').click()
    fast.get_by_test_id('mkt-card').filter(has_text='新条目').wait_for()
    held_skills.pop().fulfill(json=[{'slug': 'earlier', 'name': '过期条目', 'versions': 1}])
    fast.get_by_test_id('mkt-tab-工作台').click()
    bench.first.wait_for()
    fast.get_by_test_id('mkt-tab-技能').click()
    fast.get_by_test_id('mkt-card').first.wait_for()
    check('较早的应答不覆盖新栏目', '新条目' in fast.get_by_test_id('mkt-card').inner_text())
    fast.get_by_test_id('mkt-tab-工作台').click()
    set_token(fast)
    fast.get_by_test_id('mkt-manage').wait_for()
    bench.first.wait_for()
    check('离开后重读未完成的栏目，显式换口令再读清单', requested.count('/api/skills') == 2
          and requested.count('/api/workbenches') == 2 and '/api/mcp/upstreams' not in requested, requested)
    fast.close()

    # 会话确认始终独立执行。首屏可复用有效应答，异常时仍能单独读用户卡。
    for code, body, expected in [
        (200, {'gate': 'off', 'authenticated': True, 'via': 'session', 'login': 'alpha'}, 'alpha'),
        (200, {'gate': 'off', 'authenticated': False, 'login': 'ignored'}, '未登录'),
        (502, {'error': 'identity_unavailable'}, 'fallback'),
        (401, {'authenticated': True, 'login': 'invalid'}, 'fallback'),
        (200, {'login': 'missing-flag'}, 'fallback'),
        (200, None, 'fallback'),
    ]:
        probe = ctx.new_page(); probe.set_default_timeout(10000)
        calls, ordinary = [], 'fallback'
        def who(route):
            is_check = 'session_check=1' in route.request.url
            calls.append('check' if is_check else 'card')
            if not is_check:
                route.fulfill(json={'gate': 'off', 'authenticated': True, 'via': 'session', 'login': ordinary})
            elif body is None:
                route.abort()
            else:
                route.fulfill(status=code, json=body)
        probe.route('**/api/auth/me*', who)
        probe.goto(M + '/market?k=工作台')
        user = probe.locator('[data-testid=wm-me-name][aria-busy=false]')
        user.wait_for()
        check('首次检查与用户卡 ' + str((code, body)), user.inner_text() == expected
              and 'check' in calls and calls.count('card') == int(expected == 'fallback'), (calls, user.inner_text()))
        if expected == 'alpha':
            ordinary = 'beta'
            body = {'gate': 'off', 'authenticated': True, 'via': 'session', 'login': ordinary}
            with probe.expect_response(lambda r: 'session_check=1' in r.url):
                probe.evaluate("window.dispatchEvent(new Event('focus'))")
            soft(lambda: probe.get_by_test_id('wm-me-name').filter(has_text='beta').wait_for(timeout=3000))
            check('回到前台发现换人，丢掉首屏资料并重读', user.inner_text() == 'beta' and calls.count('card') == 1, calls)
        probe.close()

    # 节省流量时不在后台取页面。同一版的网络错误只显示手动刷新。
    no_warmup = "Object.defineProperty(navigator,'connection',{value:{saveData:true}})"
    late = ctx.new_page(); late.set_default_timeout(10000)
    late.add_init_script(no_warmup)
    missing = []
    def missing_chunk(route):
        missing.append(route.request.url)
        route.abort()
    late.route('**/assets/WorkbenchDetail-*.js', missing_chunk)
    late.goto(M + '/market?k=工作台')
    late.get_by_test_id('mkt-detail').first.wait_for()
    check('只浏览目录时不下载工作台详情', not missing)
    late.get_by_test_id('mkt-detail').first.click()
    soft(lambda: late.get_by_text('页面资源加载失败', exact=True).wait_for(timeout=3000))
    check('详情资源失效可手动刷新，保留外壳和返回路径', len(missing) == 1 and '/market/wb/' in late.url
          and late.get_by_role('button', name='刷新页面').count() == 1 and late.get_by_test_id('wm-me').is_visible())
    late.go_back()
    late.get_by_test_id('mkt-detail').first.wait_for()
    check('资源失效后仍可返回目录', '/market?k=' in late.url)
    late.close()

    # 延迟一个真实对话框的资源，只检查打开和取消，不提交表单。
    dialog_page = ctx.new_page(); dialog_page.set_default_timeout(10000)
    dialog_page.add_init_script(no_warmup)
    dialog_page.route('**/api/auth/me*', lambda r: r.fulfill(json={
        'gate': 'off', 'authenticated': True, 'login': 'sample', 'local_account': True}))
    delayed = []
    dialog_page.route('**/assets/password-change.dialog-*.js', lambda r: delayed.append(r))
    dialog_page.goto(M + '/market?k=工作台')
    dialog_page.get_by_test_id('mkt-detail').first.wait_for()
    check('浏览目录不加载未使用的弹窗', not delayed)
    dialog_page.get_by_test_id('wm-me').click()
    dialog_page.get_by_test_id('pw-open').click()
    waiting = dialog_page.get_by_role('dialog', name='正在加载对话框')
    waiting.wait_for()
    waiting.locator('.ant-modal-close').click()
    waiting.wait_for(state='hidden')
    with dialog_page.expect_event('requestfinished', predicate=lambda r: '/password-change.dialog-' in r.url):
        delayed.pop().continue_()
    dialog_page.wait_for_function("() => !document.querySelector('.ant-modal-wrap')")
    check('慢弹窗可以取消，资源到达后不会自己打开', not dialog_page.get_by_test_id('pw-current').is_visible())
    dialog_page.close()

    # 模拟旧标签跨过一次发布。只把探测入口换成另一个文件名，不执行这个合成入口。
    entry_next = '<script type="module" src="/assets/index-NEXT.js"></script>'
    for persist in (False, True):
        old = ctx.new_page(); old.set_default_timeout(10000)
        old.add_init_script(no_warmup)
        old.goto(M + '/market?k=工作台')
        link = old.get_by_test_id('mkt-detail').first
        target = link.get_attribute('href')
        probes, reloads, blocked = [], [], []
        def probe(r):
            probes.append(r.request.url)
            r.fulfill(content_type='text/html', body=entry_next)
        def chunk(r):
            if reloads and not persist: return r.continue_()
            # 新页面启动自检也可能核对文件摘要，fetch 不算页面加载脚本。
            if r.request.resource_type == 'script': blocked.append(r.request.url)
            r.fulfill(status=404, body='')
        def navigate(r):
            if r.request.is_navigation_request():
                reloads.append(r.request.url)
                if len(reloads) > 1: return r.abort()
            r.continue_()
        old.route(M + '/', probe)
        old.route('**/assets/WorkbenchDetail-*.js', chunk)
        old.route(M + '/market/wb/**', navigate)
        link.click()
        soft(lambda: old.wait_for_function("() => performance.getEntriesByType('navigation')[0].type === 'reload'", timeout=4500))
        if persist:
            soft(lambda: old.get_by_role('button', name='刷新页面').wait_for(timeout=3000))
        else:
            soft(lambda: old.get_by_test_id('wbd-name').wait_for(timeout=3000))
        check('换版仍失败的地址只自动刷新一次，留下手动入口' if persist else '确认入口换版后，自动恢复到刚点的工作台详情',
              reloads == [M + target] and old.url == M + target and len(probes) == 1 and len(blocked) == 1 + int(persist)
              and (old.get_by_role('button', name='刷新页面').is_visible() if persist else old.get_by_test_id('wbd-name').is_visible()),
              [len(probes), len(reloads), len(blocked), target, old.url])
        old.close()

    # 对话框不替当前页面决定刷新。即使有新版也不打断目录里的输入。
    failed = ctx.new_page(); failed.set_default_timeout(10000)
    failed.add_init_script(no_warmup)
    failed.route('**/api/auth/me*', lambda r: r.fulfill(json={
        'gate': 'off', 'authenticated': True, 'login': 'sample', 'local_account': True}))
    failed.goto(M + '/market?k=工作台')
    failed.get_by_test_id('mkt-search').fill('合成')
    reloads = []
    failed.on('request', lambda r: reloads.append(r.url) if r.is_navigation_request() or r.url == M + '/' else None)
    failed.route('**/assets/password-change.dialog-*.js', lambda r: r.fulfill(status=404, body=''))
    failed.get_by_test_id('wm-me').click()
    failed.get_by_test_id('pw-open').click()
    problem = failed.get_by_role('dialog', name='对话框加载失败')
    problem.wait_for()
    problem.locator('.ant-modal-close').click()
    problem.wait_for(state='hidden')
    check('对话框的脚本失效不检查换版、不刷新，保留原输入', not reloads and failed.get_by_test_id('mkt-search').input_value() == '合成')
    failed.close()

    # 旧标签在首屏之后空闲时备好页面和弹窗，不挂载它们，也不启动它们的业务请求。
    warm = ctx.new_page(); warm.set_default_timeout(12000)
    warm.route('**/api/auth/me*', lambda r: r.fulfill(json={
        'gate': 'off', 'authenticated': True, 'login': 'sample', 'local_account': True}))
    gone, reads, writes = [], [], []
    warm.on('request', lambda r: (writes if r.method != 'GET' else reads).append(r.url) if '/api/' in r.url else None)
    warm.goto(M + '/market?k=工作台')
    warm.get_by_test_id('mkt-detail').first.wait_for()
    ready = "() => performance.getEntriesByName('wm:modules-ready').length > 0"
    soft(lambda: warm.wait_for_function(ready, timeout=30000))
    check('空闲时逐个备好页面和弹窗，不打开弹窗或替人读详情', warm.evaluate(ready)
          and not warm.get_by_role('dialog').count() and not writes and not any('/api/workbenches/' in u for u in reads), reads)
    def obsolete(route):
        gone.append(route.request.url)
        route.fulfill(status=404, body='')
    warm.route('**/assets/**', obsolete)
    warm.get_by_test_id('mkt-detail').first.click()
    warm.get_by_test_id('wbd-name').wait_for()
    links = warm.locator('[data-testid=wm-side] nav[aria-label="工作"] a.wm-nav-item')
    paths = links.evaluate_all('links => links.map(a=>a.pathname)')
    for path in paths:
        warm.locator('[data-testid=wm-side] nav[aria-label="工作"] a[href="' + path + '"]').click()
        warm.wait_for_function("""p => location.pathname === p && document.querySelector('.wm-page [data-testid=wm-top]')""", arg=path)
        check('旧资源全部 404，已备好的侧栏仍能打开 ' + path, not warm.get_by_text('页面资源加载失败', exact=True).count())
    warm.get_by_test_id('wm-me').click()
    warm.get_by_test_id('pw-open').click()
    warm.get_by_test_id('pw-current').wait_for()
    check('旧标签仍可打开对话框，内置页面和对话框无需再下载脚本', '/team' in paths and '/knowledge-tree' in paths
          and not any('.js' in u or '.css' in u for u in gone), gone)
    warm.close()

    # 一个来源坏了不拖垮整页
    pg2 = ctx.new_page(); pg2.set_default_timeout(10000); slow(pg2)
    pg2.route('**/api/skills', lambda r: r.fulfill(status=500, content_type='application/json', body='{"error":"boom"}'))
    pg2.route('**/api/workbenches', lambda r: r.fulfill(status=200, content_type='application/json', body='{"not":"an array"}'))
    pg2.goto(M + '/market'); pg2.wait_for_selector('[data-testid=mkt-card]')
    pg2.locator('.wm-mkt-loading').wait_for(state='hidden')
    check('技能读不到：给「读不到技能，稍后再试」', pg2.locator('.ant-alert', has_text='读不到技能，稍后再试').count() == 1)
    check('工作台应答形状不对：按空处理，流程照常显示', pg2.locator('[data-testid=mkt-card][data-kind=流程]').count() == len(sops) and pg2.locator('[data-testid=mkt-card][data-kind=工作台]').count() == 0)
    # 单独进入工作台，等本栏目结束加载，再确认没有带出技能的错误。
    pg2.goto(M + '/market?k=工作台')
    soft(lambda: pg2.wait_for_function("() => !!document.querySelector('.wm-mkt-tabs') && !document.querySelector('.ant-skeleton') && !!document.querySelector('[data-testid=mkt-card], .ant-empty, .wm-mkt-alert')", timeout=10000))
    check('只看「技能」以外的类：不提技能的问题', pg2.locator('.ant-alert', has_text='技能').count() == 0)
    # 技能很多时，不把别的类压到最底下
    pg2.unroute('**/api/skills'); pg2.unroute('**/api/workbenches')
    LOTS = [{'slug': f's{i:02d}', 'name': f'合成技能 {i:02d}', 'layer': 1, 'layer_name': '合成层', 'family_parent': '', 'description': '合成说明' if i > 8 else '', 'legacy': False, 'versions': 1, 'active_version': 1} for i in range(40)]
    pg2.route('**/api/skills', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(LOTS)))
    in_skills, go = pg2.locator('[data-testid=mkt-section][data-kind=技能] [data-testid=mkt-card]'), pg2.locator('[data-testid=mkt-more]')
    pg2.goto(M + '/market'); in_skills.first.wait_for()
    pg2.locator('.wm-mkt-loading').wait_for(state='hidden')
    check('「全部」里技能只列一行，写着还有几个，独立台和合并后的详情都在', in_skills.count() == 3 and go.all_inner_texts() == ['还有 37 个技能，看全部 →']
          and pg2.locator('[data-testid=mkt-card][data-kind=工作台]').count() == len(independent)
          and pg2.get_by_test_id('mkt-detail').count() == len(wbs), (in_skills.count(), go.all_inner_texts()))
    pg2.locator('[data-testid=mkt-search]').fill('合成技能'); soft(lambda: pg2.wait_for_function("() => document.querySelectorAll('[data-testid=mkt-card][data-kind=技能]').length === 9"))
    pager = pg2.locator('[data-testid=mkt-pager]'); told = pager.inner_text().split('\n')[0]
    pager.locator('li[title="5"]').click(); soft(lambda: pg2.wait_for_function("() => document.querySelectorAll('[data-testid=mkt-card][data-kind=技能]').length === 4"))
    check('搜的时候一条不藏：一页九张，写着共 40 个，翻到最后一页是剩下的四张', told == '共 40 个' and go.count() == 0 and in_skills.last.get_attribute('href').endswith('/s39'), (told, in_skills.count())); pg2.locator('[data-testid=mkt-search]').fill('')
    todo = pg2.get_by_role('main').get_by_label('只看待补说明'); todo.check(); soft(lambda: pg2.wait_for_function("() => document.querySelectorAll('[data-testid=mkt-card][data-kind=技能]').length === 9"))
    check('只看待补说明时也一条不藏', in_skills.count() == 9 and go.count() == 0, in_skills.count()); todo.uncheck(); go.wait_for()
    pg2.set_viewport_size({'width': 390, 'height': 700}); go.scroll_into_view_if_needed(); was = pg2.evaluate("() => document.querySelector('.wm-mkt-tabs').getBoundingClientRect().bottom"); go.click()
    soft(lambda: pg2.wait_for_function("() => document.querySelectorAll('[data-testid=mkt-card]').length === 9 && document.querySelector('.wm-mkt-tabs').getBoundingClientRect().top >= 0"))
    seen = pg2.evaluate("() => { const t = document.querySelector('.wm-mkt-tabs').getBoundingClientRect(), c = document.querySelector('[data-testid=mkt-card]').getBoundingClientRect(); return [t.top >= 0, c.top > t.bottom, c.top < innerHeight, document.querySelector('.wm-mkt-tab.on').innerText.trim()]; }")
    check('点「看全部」：到「技能」这一类、从头看起；后退回到「全部」', was < 0 and seen == [True, True, True, '技能'], (was, seen))
    pg2.go_back(); soft(lambda: in_skills.first.wait_for()); check('后退：回到「全部」', in_skills.count() == 3 and pg2.locator('.wm-mkt-tab.on').inner_text().strip() == '全部', in_skills.count())
    pg2.set_viewport_size({'width': 1440, 'height': 900})
    pg2.route('**/api/sops', lambda r: r.fulfill(status=403, content_type='application/json', body='{"error":"forbidden"}'))
    pg2.goto(M + '/market?k=流程'); pg2.wait_for_selector('.ant-alert')
    check('流程 403：说「你的账号现在不能查看流程」，不弹口令', pg2.locator('.ant-alert', has_text='你的账号现在不能查看流程').count() == 1 and pg2.locator('.ant-modal').count() == 0)
    pg2.close()

    # 按名字找数据视图
    NAMES = {'benches': [{'slug': 's1', 'title': '合成库存台', 'workbench_id': 7, 'views': [{'key': f'v{i}', 'title': f'列表盘点 {i}'} for i in range(12)]},
                         {'slug': 's2', 'title': '另一个台（演示）', 'workbench_id': 9, 'views': [{'key': 'd', 'title': '列表盘点样例'}]}]}
    asked, answer, held = [], {'r': (200, NAMES)}, []
    pg3 = ctx.new_page(); pg3.set_default_timeout(10000); slow(pg3)
    def names_route(r):
        asked.append(r.request.url)
        if answer['r'] is None: held.append(r)
        else: r.fulfill(status=answer['r'][0], content_type='application/json', body=json.dumps(answer['r'][1]))
    pg3.route('**/api/bench-views?include=views', names_route)
    box, hits, more, trouble = (pg3.locator(f'[data-testid={t}]') for t in ('mkt-search', 'mkt-view', 'mkt-views-more', 'mkt-views-problem'))
    def opened(): pg3.goto(M + '/market'); pg3.wait_for_selector('[data-testid=mkt-card]')
    opened()
    check('没点搜索框：不去读视图', asked == [], asked)
    box.click(); soft(lambda: pg3.wait_for_function('() => document.activeElement?.dataset.testid === "mkt-search"')); box.fill('盘点'); hits.first.wait_for()
    check('对上的视图先给 9 份，写着一共几份、还有几份；只对上视图时不说「没有找到」', pg3.locator('.ant-empty').count() == 0 and hits.count() == 9 and pg3.locator('.wm-mkt-views-title').inner_text().split() == ['数据视图', '12'] and more.inner_text().split() == ['再看', '3', '份'], (hits.count(), pg3.locator('.wm-mkt-views').inner_text()[-40:]))
    check('一份一格：视图名、在哪个台，点了去那一份', hits.first.inner_text().split('\n') == ['列表盘点 0', '合成库存台'] and hits.first.get_attribute('href') == '/use/7/v0', hits.first.inner_text())
    more.click(); soft(lambda: pg3.wait_for_function('() => document.querySelectorAll("[data-testid=mkt-view]").length === 12'))
    check('点「再看」：全列出来，按钮收掉', hits.count() == 12 and more.count() == 0, hits.count())
    box.fill('列表盘'); soft(lambda: more.wait_for())
    check('换了搜的词：又从 9 份开始', hits.count() == 9 and more.count() == 1, hits.count()); box.fill('盘点')
    demo = pg3.get_by_role('main').get_by_label('显示测试与演示'); total = pg3.locator('.wm-mkt-views-title span'); was = total.inner_text(); demo.check()
    soft(lambda: pg3.wait_for_function("() => document.querySelector('.wm-mkt-views-title span')?.textContent === '13'"))
    check('标了演示的台：勾了「显示测试与演示」才列', [was, total.inner_text()] == ['12', '13'], [was, total.inner_text()]); demo.uncheck()
    only = pg3.get_by_role('main').get_by_label('只看待补说明'); only.check(); soft(lambda: pg3.wait_for_function('() => !document.querySelector("[data-testid=mkt-views]")'))
    check('勾了「只看待补说明」：不混进视图', hits.count() == 0); only.uncheck(); hits.first.wait_for()
    pg3.locator('[data-testid="mkt-tab-流程"]').click(); soft(lambda: pg3.wait_for_function('() => !document.querySelector("[data-testid=mkt-views]")'))
    check('在「流程」里搜：不列视图', hits.count() == 0 and '视图' not in box.get_attribute('placeholder')); pg3.locator('[data-testid="mkt-tab-工作台"]').click(); hits.first.wait_for()
    check('在「工作台」里搜：照列；从头到尾只去读了一次', hits.count() == 9 and len(asked) == 1, asked)
    box.fill(wbs[0]['name']); pg3.locator('[data-testid=mkt-card]').first.wait_for()
    check('只对上卡片：不出视图那一段', pg3.locator('[data-testid=mkt-views]').count() == 0 and trouble.count() == 0)
    box.fill('谁也对不上'); pg3.locator('.ant-empty-description').wait_for()
    check('都没对上：说没有找到', '没有找到含「谁也对不上」' in pg3.locator('.ant-empty-description').inner_text())
    box.fill('列表'); hits.first.wait_for(); pg3.locator('[data-testid=mkt-card]').first.wait_for()
    pg3.set_viewport_size({'width': 1100, 'height': 700})
    check('列宽和下面的卡片同一套：左右边对得齐', pg3.evaluate("() => { const [a, b] = [...document.querySelectorAll('.wm-page-body .wm-mkt-grid')].map((g) => getComputedStyle(g).gridTemplateColumns); return !!a && a === b; }"))
    pg3.set_viewport_size({'width': 390, 'height': 844}); hits.first.wait_for()
    check('390 宽：一行一份，不横向溢出', pg3.evaluate("() => { const r = [...document.querySelectorAll('[data-testid=mkt-view]')].map((e) => e.getBoundingClientRect()); return r[1].top > r[0].bottom && r.every((x) => x.right <= innerWidth) && document.documentElement.scrollWidth <= innerWidth; }"))
    pg3.set_viewport_size({'width': 1440, 'height': 900})
    answer['r'] = None; opened(); box.click(); box.fill('盘点'); soft(lambda: pg3.locator('.wm-page-body .ant-skeleton').wait_for())
    check('视图还没读到、卡片也没对上：先等着，不抢着说没有找到', len(held) == 1 and pg3.locator('.wm-page-body .ant-skeleton').count() == 1 and pg3.locator('.ant-empty').count() == 0, len(held))
    held[0].fulfill(status=200, content_type='application/json', body=json.dumps(NAMES)); hits.first.wait_for()
    answer['r'] = (500, {'error': 'boom'}); opened(); box.click(); box.fill('盘点'); soft(lambda: trouble.wait_for())
    check('没读到：照实说，卡片照搜', trouble.count() == 1 and '数据视图没读到，搜到的可能不全' in trouble.inner_text() and hits.count() == 0, trouble.all_inner_texts())
    answer['r'] = (200, NAMES)
    if trouble.count(): trouble.locator('button').click()
    soft(lambda: hits.first.wait_for())
    check('点「再试一次」：读到了就列出来，那句话收掉', hits.count() == 9 and trouble.count() == 0)
    answer['r'] = (200, {'benches': NAMES['benches'] + [{'slug': 's3', 'title': '库坏了的台', 'workbench_id': 3, 'views': None}]}); opened(); box.click(); box.fill('盘点'); soft(lambda: hits.first.wait_for())
    check('有一个台没读到：写明几个，别的照列', trouble.count() == 1 and '有 1 个台的数据视图没读到' in trouble.inner_text() and hits.count() == 9, trouble.all_inner_texts())
    answer['r'] = (403, {'error': 'bench_views_forbidden'}); opened(); box.click(); box.fill('盘点'); pg3.locator('.ant-empty-description').wait_for()
    check('一个台都进不去的人：不提视图，照常说没有找到', hits.count() == 0 and trouble.count() == 0 and '没有找到含「盘点」' in pg3.locator('.ant-empty-description').inner_text())
    pg3.close()

    # 不打字找台：点主题筛，一页九张、翻到第几页记在地址里；最近用过的是这个人在这个浏览器里开过的
    def wb(n, name, category=''): return {'id': n, 'name': name, 'type': 'iframe', 'url': 'https://synthetic.example/' + str(n), 'category': category, 'tags': [], 'icon': '', 'description': '用途：合成', 'enabled': True, 'last_status': 'up'}
    MANY = [wb(100 + n, f'合成·财务对账 {n:02d}') for n in range(11)] + [wb(200 + n, f'合成·收货登记 {n:02d}', '采购') for n in range(9)] + [wb(300, '合成·只此一份的物流表'), wb(301, '合成·值班表')]
    ctx4 = b.new_context(viewport={'width': 1366, 'height': 768}); pg4 = ctx4.new_page(); pg4.set_default_timeout(10000); slow(pg4)
    pg4.route('**/api/workbenches', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(MANY)))
    pg4.route('**/api/auth/me*', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'authenticated': True, 'login': 'synthetic', 'display_name': '合成甲', 'roles': []})))
    pg4.add_init_script("localStorage.setItem('wm.recent', JSON.stringify({ who: 'synthetic', list: [{ path: '/use/203/rows', name: '合成·收货登记 03', view: '明细', at: 2 }, { path: '/use/301', name: '合成·值班表', view: '', at: 1 }, { path: '/use/999', name: '已经不在的台', view: '', at: 0 }] }))")
    mine4, pick4, pages4 = (pg4.locator(q) for q in ('[data-testid=mkt-card][data-kind=工作台]', '[data-testid=mkt-topic]', '[data-testid=mkt-pager]'))
    names4 = lambda: [x.split('\n')[0] for x in pg4.locator('[data-testid=mkt-card][data-kind=工作台] .wm-mkt-name').all_inner_texts()]
    wait4 = lambda n: soft(lambda: pg4.wait_for_function("(n) => document.querySelectorAll('[data-testid=mkt-card][data-kind=工作台]').length === n", arg=n))
    pg4.goto(M + '/market'); mine4.first.wait_for(); soft(lambda: pick4.first.wait_for())
    said4 = [t.strip() for t in pick4.all_inner_texts()]
    check('主题：最近用过的排第一，再是名字、分类里带着的词，多的在前；只有一个台的（物流）不列', said4 == ['最近用过 2', '财务 11', '采购 9'], said4)
    fit = pg4.evaluate("() => { const c = [...document.querySelectorAll('[data-testid=mkt-card][data-kind=工作台]')].map((e) => e.getBoundingClientRect()); return [c.length, Math.round(Math.max(...c.map((r) => r.bottom))), innerHeight]; }")
    check('1366×768：工作台一页九张，九张都在一屏里', fit[0] == 9 and fit[1] <= fit[2], fit)
    pg4.set_viewport_size({'width': 1920, 'height': 940}); wait4(12)
    big = pg4.evaluate("() => { const c = [...document.querySelectorAll('[data-testid=mkt-card][data-kind=工作台]')].map((e) => e.getBoundingClientRect()), g = document.querySelector('.wm-page-body').getBoundingClientRect(); return [c.length, new Set(c.map((r) => Math.round(r.left))).size, Math.round(g.right - Math.max(...c.map((r) => r.right))), Math.round(Math.max(...c.map((r) => r.bottom))) <= innerHeight]; }")
    check('1920×940：一行四张、一页十二张，铺满这一行，都在一屏里', big == [12, 4, 0, True], big)
    pg4.set_viewport_size({'width': 1366, 'height': 768}); wait4(9)
    quiet = [t for t in pg4.locator('[data-testid=mkt-card][data-kind=工作台] .wm-mkt-usage').all_inner_texts() if t.strip()]
    check('在线的台不写状态：卡片上只说要人知道的', quiet == [], quiet)
    pages4.first.locator('li[title="2"]').click(); soft(lambda: pg4.wait_for_function("() => new URLSearchParams(location.search).get('p') === '2'"))
    second = names4(); mine4.nth(1).click(); pg4.wait_for_url('**/use/**'); pg4.go_back(); mine4.first.wait_for()
    check('翻到第 2 页，点进一个台再后退：还在第 2 页', len(second) == 9 and names4() == second and 'p=2' in pg4.url, (second[:2], names4()[:2], pg4.url))
    pick4.filter(has_text='采购').click(); wait4(9); soft(lambda: pg4.wait_for_function("() => !new URLSearchParams(location.search).get('p')"))
    check('点「采购」：分类是采购的都在，从第一页看起，按下的看得出', len(names4()) == 9 and all('收货登记' in x for x in names4()) and pick4.filter(has_text='采购').get_attribute('aria-pressed') == 'true', names4())
    pg4.reload(); mine4.first.wait_for(); wait4(9); check('刷新：还停在「采购」', all('收货登记' in x for x in names4()) and pages4.count() == 0, names4())
    pick4.filter(has_text='最近用过').click(); wait4(2)
    check('点「最近用过」：照打开的先后，不在的台不列', names4() == ['合成·收货登记 03', '合成·值班表'], names4())
    pick4.filter(has_text='最近用过').click(); wait4(9); check('再点一下放开：又是全部', pages4.count() == 1 and '共 22 个' in pages4.inner_text() and 't=' not in pg4.url, pg4.url)
    small4 = pg4.evaluate(open('scripts/lib/mouse-targets.js', encoding='utf-8').read(), '.wm-page'); check('主题、页码、卡片都点得到（不小于 32 见方）', small4 == [], small4)
    if os.environ.get('WM_SHOT'): pg4.screenshot(path=os.environ['WM_SHOT'] + '/market-1366.png')  # 本机看样子用，CI 不设
    ctx4.close()

    # 管理员
    set_token(pg)
    btn = pg.locator('[data-testid=mkt-manage]')
    btn.wait_for(timeout=5000)
    check('管理员：顶栏有「管理」，且不是主按钮', btn.count() == 1 and pg.locator('.wm-top-actions .ant-btn-primary').count() == 0)
    btn.click(); pg.locator('.ant-dropdown-menu', has_text='管理工作台').wait_for(); settled(pg, '.ant-dropdown-menu')
    items = [t.strip() for t in pg.locator('.ant-dropdown-menu .ant-dropdown-menu-item').all_inner_texts()]
    check('「管理」里是工作台、流程两处原来的管理面（技能的版本已在每个技能自己的页面上，上一版的 /skills 总表删了）', items == ['管理工作台', '流程的发布与绑定'], items)
    pg.locator('.ant-dropdown-menu a', has_text='管理工作台').click(); pg.wait_for_url(M + '/market/manage'); pg.wait_for_selector('.ant-table-row')
    crumb = pg.locator('.wm-top-crumb').inner_text().replace('\n', ' ')
    check('管理页：顶栏「工作台市场 / 管理工作台」，原来的工作台表格在', '工作台市场' in crumb and '管理工作台' in crumb and pg.locator('.ant-table-row').count() == len(wbs), crumb)
    check('管理员：「新增工作台」「编辑」和启用开关能点', pg.locator('[data-testid=workbench-form-create]').is_enabled() and pg.locator('[data-testid=workbench-form-edit]').first.is_enabled() and pg.locator('.ant-table-row .ant-switch').first.is_enabled())
    pg.locator('.wm-top-crumb a').click(); pg.wait_for_url(M + '/market'); pg.wait_for_selector('[data-testid=mkt-card]')
    check('点「工作台市场」回到市场', pg.locator('.wm-mkt-tabs').count() == 1)
    tabs = [t.strip() for t in pg.locator('.wm-mkt-tab').all_inner_texts()]
    check('管理员：多一个「连接器」页签，排最后', tabs == ['全部', '工作台', '流程', '技能', '连接器'], tabs)
    with urllib.request.urlopen(urllib.request.Request(M + '/api/mcp/upstreams', headers={'x-admin-token': TOK})) as r: ups = json.load(r)
    pg.locator('[data-testid=mkt-tab-连接器]').click()
    # 等连接器卡片数到了上游条数；没有上游就等「为什么空」那句
    soft(lambda: pg.wait_for_function("(n) => n > 0 ? document.querySelectorAll('[data-testid=mkt-card][data-kind=连接器]').length === n : [...document.querySelectorAll('.ant-empty-description')].some(e => e.innerText.includes('还没有接上的连接器'))", arg=len(ups), timeout=10000))
    n = pg.locator('[data-testid=mkt-card][data-kind=连接器]').count()
    empty = pg.locator('.ant-empty-description').all_inner_texts()
    check(f'连接器：卡片数 = MCP 上游条数（{n} / {len(ups)}）；没有就说为什么空', n == len(ups) and (n > 0 or any('还没有接上的连接器' in e for e in empty)), (n, len(ups), empty))
    # 合成两个上游（一个连得上、一个连不上），看卡片怎么说
    UPS = [{'prefix': 'synb', 'kind': 'http', 'enabled': True, 'reachable': False, 'tools': 0, 'last_checked_at': ''},
           {'prefix': 'syna', 'kind': 'ygl-trees', 'enabled': True, 'reachable': True, 'tools': 3, 'last_checked_at': '2026-11-12 08:00:00'}]
    pg.route('**/api/mcp/upstreams', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(UPS)))
    # 口令只存在本页、离开就清（#292）：重新进市场、再设一次口令，页面才会按管理员去问上游
    pg.goto(M + '/market'); pg.wait_for_selector('[data-testid=mkt-card]'); set_token(pg)
    pg.locator('[data-testid=mkt-tab-连接器]').click(); pg.wait_for_selector('[data-testid=mkt-card][data-kind=连接器]')
    conn = [''.join(t.split()) for t in pg.locator('[data-testid=mkt-card][data-kind=连接器]').all_inner_texts()]
    check('连接器卡片：按名字排，写连得上几个工具 / 连不上；点了去 MCP 网关管理页；没有「详情」入口', len(conn) == 2 and 'syna' in conn[0] and 'synb' in conn[1] and '连得上·3个工具' in conn[0] and '连不上' in conn[1]
          and all(h == '/mcp-gateways?tab=upstreams' for h in pg.evaluate("[...document.querySelectorAll('[data-testid=mkt-card][data-kind=连接器]')].map(e=>e.getAttribute('href'))")) and pg.locator('[data-testid=mkt-detail]').count() == 0, conn)
    pg.unroute('**/api/mcp/upstreams')
    b.close()

print(f'market-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
