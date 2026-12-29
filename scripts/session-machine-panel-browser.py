# -*- coding: utf-8 -*-
"""TASK-197 + FIRST-203 会话页「机器」面板浏览器端到端回归（方案 B · 路径 2）：
  node scripts/sessions-browser.mjs scripts/session-machine-panel-browser.py
校验：
- 顶栏「机器」按钮红/橙数字（为 0 时不显示）；
- 1366×768 三栏停靠展开：总览+详情、DSH 服务内存与动态唤醒线、文案不重复、24 小时细线可点、不滚动可见 >=3 个会话；
- 点击面板内会话直接切对话且不关面板；shared 组显示「N 个会话共用」并可展开直达；
- 1093×614 打开面板时收起左侧会话清单，关掉恢复，零水平溢出；
- 超过 40 分钟未报显示「HH:MM 以后没报」，不画当前数；
- 浅色与深色对比度无发白/发淡，所有交互控件 >=32×32，非属主无入口且 /api/node-sessions/machines 403。
"""
import json, os, sys, time, traceback, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M = cfg['base']
SHOT_DIR = os.environ.get('MACHINE_PANEL_SHOT_DIR', '')
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
ok = fail = 0

def check(n, c, x=''):
    global ok, fail
    if c:
        ok += 1
        print('  ✓', n)
    else:
        fail += 1
        print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])

def ctl(**k):
    return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))

def shot(pg, name):
    if SHOT_DIR:
        os.makedirs(SHOT_DIR, exist_ok=True)
        pg.screenshot(path=os.path.join(SHOT_DIR, name))

def walk(p):
    b = p.chromium.launch()
    outside = []

    def mk_page(who, w=1366, h=768, dark=False):
        ctx = b.new_context(
            viewport={'width': w, 'height': h},
            locale='zh-CN',
            timezone_id='Asia/Shanghai',
            color_scheme='dark' if dark else 'light',
        )
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page()
        pg.errors = []
        pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg

    now_ms = int(time.time() * 1000)
    stale_ms = now_ms - 55 * 60_000
    dsh1 = cfg['talk']
    dsh2 = cfg['ask']
    dsh3 = 'session-00000000-0000-4000-8000-000000000041'
    dsh4 = 'session-00000000-0000-4000-8000-000000000042'

    # 1) 给甲节点喂入 3 台机器（1 台橙色过唤醒线 + 1 台红色内存 92% + 1 台超过 40 分钟失联）和每会话内存
    # 故意先推送一条 1 小时前的采样再推当前采样，让 24 小时细线有多个可点点位
    earlier_stats = [
        {
            'id': 'node-甲', 'name': 'raw-jia-host', 'system': 'mac', 'at': now_ms - 3600_000,
            'cpu': {'pct': 28, 'cores': 10, 'minutes': 1},
            'memory': {'usedMiB': 9216, 'totalMiB': 16384},
            'hosts': [{'home': '/srv/dsh', 'rssMiB': 1420, 'heapUsedMiB': 1228, 'heapLimitMiB': 2048, 'wakeLineMiB': 1433.6}],
        },
        {
            'id': 'm-office', 'name': '合成办公室电脑', 'system': 'windows', 'at': now_ms - 3600_000,
            'cpu': {'pct': 52, 'cores': 16, 'minutes': 1},
            'memory': {'usedMiB': 26624, 'totalMiB': 32768},
            'hosts': [{'home': 'D:/dsh', 'rssMiB': 1100, 'heapUsedMiB': 880, 'heapLimitMiB': 4096, 'wakeLineMiB': 3276.8}],
        },
    ]
    current_stats = [
        {
            'id': 'node-甲', 'name': 'raw-jia-host', 'system': 'mac', 'at': now_ms - 20_000,
            'cpu': {'pct': 41, 'cores': 10, 'minutes': 1},
            'memory': {'usedMiB': 10752, 'totalMiB': 16384},
            # 1.5 / 2.0 GB，唤醒线 1.4 GB（1433.6 MiB）-> 橙色「现在叫不醒别的会话」
            'hosts': [{'home': '/srv/dsh', 'rssMiB': 1760, 'heapUsedMiB': 1536, 'heapLimitMiB': 2048, 'wakeLineMiB': 1433.6}],
        },
        {
            'id': 'm-office', 'name': '合成办公室电脑', 'system': 'windows', 'at': now_ms - 15_000,
            'cpu': {'pct': 76, 'cores': 16, 'minutes': 1},
            'memory': {'usedMiB': 30146, 'totalMiB': 32768},  # 92% -> 红色
            'hosts': [{'home': 'D:/dsh', 'rssMiB': 1180, 'heapUsedMiB': 920, 'heapLimitMiB': 4096, 'wakeLineMiB': 3276.8}],
        },
        {
            'id': 'm-offline', 'name': '合成离线机', 'system': 'linux', 'at': stale_ms,
            'cpu': {'pct': 88, 'cores': 8, 'minutes': 1},
            'memory': {'usedMiB': 15000, 'totalMiB': 16384},
        },
    ]

    # 给会话补充内存字段（含 measured / shared / estimate / asleep，且超过 5 条以便测展开）
    ctl(row=['甲', dsh1, {'memory': {'mib': 1320, 'how': 'measured'}}])
    ctl(row=['甲', dsh2, {'memory': {'mib': 680, 'how': 'measured'}}])
    ctl(row=['甲', dsh3, {'asleep': True}])
    ctl(row=['甲', dsh4, {'memory': {'mib': 410, 'how': 'estimate'}}])
    ctl(row=['甲', 'claude-code:c2', {'memory': {'mib': 1840, 'how': 'measured'}}])
    ctl(row=['甲', 'claude-code:c1', {'memory': {'mib': 920, 'how': 'shared', 'group': 'grp-office'}}])
    ctl(row=['甲', 'codex:x1', {'memory': {'mib': 310, 'how': 'estimate'}}])
    ctl(addRow=['甲', {'id': 'antigravity:s1', 'name': '共享看板调试', 'harness': 'antigravity', 'machine': {'id': 'm-office', 'name': '合成办公室电脑'}, 'state': 'working', 'can': ['read'], 'memory': {'mib': 920, 'how': 'shared', 'group': 'grp-office'}, 'mtimeMs': now_ms - 40_000}])
    ctl(addRow=['甲', {'id': 'claude-code:m3', 'name': '库存脚本巡检', 'harness': 'claude-code', 'machine': {'id': 'm-office', 'name': '合成办公室电脑'}, 'state': 'working', 'can': ['read'], 'memory': {'mib': 540, 'how': 'measured'}, 'mtimeMs': now_ms - 50_000}])
    ctl(addRow=['甲', {'id': 'claude-code:m4', 'name': '周报汇总', 'harness': 'claude-code', 'machine': {'id': 'm-office', 'name': '合成办公室电脑'}, 'state': 'working', 'can': ['read'], 'memory': {'mib': 290, 'how': 'measured'}, 'mtimeMs': now_ms - 60_000}])
    ctl(addRow=['甲', {'id': 'claude-code:m5', 'name': '备份校验', 'harness': 'claude-code', 'machine': {'id': 'm-office', 'name': '合成办公室电脑'}, 'state': 'working', 'can': ['read'], 'memory': {'mib': 180, 'how': 'measured'}, 'mtimeMs': now_ms - 70_000}])
    ctl(addRow=['甲', {'id': 'claude-code:m6', 'name': '日志归档', 'harness': 'claude-code', 'machine': {'id': 'm-office', 'name': '合成办公室电脑'}, 'state': 'working', 'can': ['read'], 'memory': {'mib': 120, 'how': 'measured'}, 'mtimeMs': now_ms - 80_000}])
    # 补齐五种状态（等你、说完了你还没看、停了、断了、在干活），验证 1366 宽顶栏全满仍保持单排
    ctl(addRow=['甲', {'id': 'claude-code:m-unread', 'name': '日报已整理', 'harness': 'claude-code', 'machine': {'id': 'm-office', 'name': '合成办公室电脑'}, 'state': 'idle', 'can': ['read'], 'said': {'text': '整理完成了，请过目。', 'at': now_ms - 10_000}, 'mtimeMs': now_ms - 10_000}])
    ctl(addRow=['甲', {'id': 'claude-code:m-stopped', 'name': '接口压测', 'harness': 'claude-code', 'machine': {'id': 'm-office', 'name': '合成办公室电脑'}, 'state': 'stopped', 'why': 'error', 'can': ['read'], 'mtimeMs': now_ms - 25_000}])
    ctl(addRow=['甲', {'id': 'claude-code:m-lost', 'name': '离线节点同步', 'harness': 'claude-code', 'machine': {'id': 'm-office', 'name': '合成办公室电脑'}, 'state': 'lost', 'can': ['read'], 'mtimeMs': now_ms - 35_000}])

    # 先推送较早采样并让浏览器打开一次以写入历史库，再推送当前采样
    ctl(machineStats=['甲', earlier_stats])
    pg = mk_page(cfg['owner'], 1366, 768)
    machines_reqs = []
    pg.on('request', lambda r: machines_reqs.append(r.url) if '/api/node-sessions/machines' in r.url else None)
    pg.goto(M + '/sessions')
    pg.get_by_test_id('sessions-machines-toggle').wait_for(timeout=10_000)
    pg.wait_for_timeout(400)

    ctl(machineStats=['甲', current_stats])
    machines_reqs.clear()
    pg.reload()
    toggle = pg.get_by_test_id('sessions-machines-toggle')
    toggle.wait_for(timeout=10_000)
    pg.get_by_test_id('sessions-many').wait_for(timeout=10_000)
    pg.wait_for_timeout(400)

    # 2) 顶栏红/橙数字检查 + 面板未打开时不请求 /machines + 真实开启 #1803 「帮我盯」
    check('面板未打开时不请求 /api/node-sessions/machines（角标直接用清单自带数）',
          len(machines_reqs) == 0, machines_reqs)
    check('1366 顶栏机器按钮显示红 1 橙 1',
          pg.get_by_test_id('machines-badge-red').inner_text().strip() == '1'
          and pg.get_by_test_id('machines-badge-orange').inner_text().strip() == '1')
    pg.get_by_test_id('session-watch').click()
    pg.locator('.wm-ss-watch-chip').wait_for(timeout=10_000)
    pg.locator('[data-testid="session-row-watch"]').first.wait_for(timeout=10_000)

    def measure_name_widths(page, selector='[data-testid="session-row"] .wm-ss-name > b'):
        return page.evaluate("""(sel) => {
          const rows = [...document.querySelectorAll(sel)].filter(el => el.offsetParent !== null);
          return rows.map(el => {
            const rect = el.getBoundingClientRect();
            const fs = parseFloat(getComputedStyle(el).fontSize) || 14;
            const host = el.closest('[data-testid="session-row"]');
            const hasWatch = !!host?.querySelector('[data-testid="session-row-watch"]');
            const sign = host?.querySelector('.wm-ss-sign')?.textContent?.trim() ?? '';
            return { name: el.textContent?.trim() ?? '', width: Math.round(rect.width * 10) / 10, min6: Math.round(fs * 6 * 10) / 10, hasWatch, sign };
          });
        }""", selector)

    names_1366_closed = measure_name_widths(pg)
    bad_1366_closed = [x for x in names_1366_closed if x['width'] < x['min6']]
    check('1366×768 关面板：清单每行名字宽度 >= 6 个汉字（含「盯着」+「停着等你」）',
          len(names_1366_closed) >= 4 and any(x['hasWatch'] for x in names_1366_closed) and not bad_1366_closed,
          {'bad': bad_1366_closed, 'sample': names_1366_closed[:6]})

    topbar_with_watch = pg.evaluate("""() => {
      const many = document.querySelector('.wm-ss-many');
      const top = document.querySelector('.wm-ss > .wm-top');
      const items = [...top.querySelectorAll('.wm-top-title, .wm-ss-many > button, .wm-top-actions > *')];
      const ys = items.map(el => Math.round(el.getBoundingClientRect().top));
      return { pills: many.querySelectorAll('button').length, height: Math.round(top.getBoundingClientRect().height), spread: Math.max(...ys) - Math.min(...ys), overflow: document.documentElement.scrollWidth > window.innerWidth, texts: items.map(e => e.textContent?.trim()) };
    }""")
    shot(pg, 'machine-panel-1366-topbar-full.png')
    check('1366 顶栏 5 种状态 + 真实「1 个在帮你盯」 + 「机器」严格保持一排无溢出',
          topbar_with_watch['pills'] >= 6 and topbar_with_watch['spread'] <= 12 and topbar_with_watch['height'] <= 60 and not topbar_with_watch['overflow'],
          topbar_with_watch)

    # 3) 点击打开方案 B 面板
    toggle.click()
    panel = pg.get_by_test_id('machine-panel')
    panel.wait_for()
    pg.wait_for_timeout(400)
    check('打开机器面板后按需请求 /api/node-sessions/machines 恰好 1 次',
          len(machines_reqs) == 1, machines_reqs)

    names_1366_open = measure_name_widths(pg)
    bad_1366_open = [x for x in names_1366_open if x['width'] < x['min6']]
    check('1366×768 开面板：清单每行名字宽度 >= 6 个汉字（含「盯着」+「停着等你」）',
          len(names_1366_open) >= 4 and any(x['hasWatch'] for x in names_1366_open) and not bad_1366_open,
          {'bad': bad_1366_open, 'sample': names_1366_open[:6]})

    # 验证排序（红 -> 橙 -> 失联）
    ov_rows = pg.get_by_test_id('machine-overview-row')
    ov_ids = [ov_rows.nth(i).get_attribute('data-machine-id') for i in range(ov_rows.count())]
    check('总览按红→橙→失联排序', ov_ids == ['m-office', 'node-甲', 'm-offline'], ov_ids)

    # 验证 1366×768 不滚动至少可见 3 个会话（FIRST-203 #3）
    visible_sessions = 0
    s_loc = pg.locator('[data-testid="machine-sessions"] li > button')
    for i in range(s_loc.count()):
        box = s_loc.nth(i).bounding_box()
        if box and box['y'] + box['height'] <= 768:
            visible_sessions += 1
    check('1366×768 不滚动至少可见 3 个会话', visible_sessions >= 3, f'visible={visible_sessions}')

    # 验证无水平溢出 + 所有按钮 >=32×32
    overflow_1366 = pg.evaluate('document.documentElement.scrollWidth > window.innerWidth')
    check('1366×768 无水平溢出', not overflow_1366)
    small_1366 = pg.evaluate(SMALL)
    panel_small = [x for x in small_1366 if 'machine' in str(x) or '机器' in str(x)]
    check('1366×768 机器面板控件不小于 32×32', not panel_small, panel_small)

    # 截 1366×768 浅色图（先切到含过唤醒线的合成车间甲，再回办公室电脑）
    ov_rows.nth(1).click()
    pg.wait_for_timeout(200)
    detail_text = pg.get_by_test_id('machine-detail').inner_text()
    ov_text = pg.get_by_test_id('machine-overview').inner_text()
    check('FIRST-203 #1：详情写「DSH 服务内存」与动态「过了 1.4 GB 就叫不醒别的会话」',
          'DSH 服务内存' in detail_text and '过了 1.4 GB 就叫不醒别的会话' in detail_text, detail_text)
    check('FIRST-203 #1：无「服务堆内存」和 heapSizeLimitMiB',
          '服务堆内存' not in detail_text and 'heapSizeLimit' not in detail_text, detail_text)
    check('FIRST-203 #2：「现在叫不醒别的会话」只在总览行出现，不在详情重复',
          '现在叫不醒别的会话' in ov_text and '现在叫不醒别的会话' not in detail_text, {'ov': ov_text, 'detail': detail_text})
    check('睡着的 DSH 会话显示「睡着，不占」', '睡着，不占' in detail_text, detail_text)

    # 点击 24 小时细线查看时间点读数
    readout_before = pg.get_by_test_id('machine-trend-readout').inner_text()
    svg = pg.locator('.wm-mp-trend-svg')
    sbox = svg.bounding_box()
    pg.mouse.click(sbox['x'] + 6, sbox['y'] + sbox['height'] / 2)
    pg.wait_for_timeout(150)
    readout_after = pg.get_by_test_id('machine-trend-readout').inner_text()
    check('24 小时细线点击可切换到更早时间点读数', readout_after != readout_before, {'before': readout_before, 'after': readout_after})

    shot(pg, 'machine-panel-1366-light.png')

    # 切回 m-office 验证 shared 合并、展开全部、点击会话切换且不关面板
    ov_rows.nth(0).click()
    pg.wait_for_timeout(200)
    shared_row = pg.get_by_test_id('machine-session-shared')
    check('shared 同组显示「2 个会话共用」', '2 个会话共用' in shared_row.inner_text(), shared_row.inner_text())
    shared_row.locator('button').first.click()
    pg.wait_for_timeout(100)
    check('展开 shared 组后可见成员会话', '共享看板调试' in shared_row.inner_text())

    # 超过 5 条的展开按钮
    more_btn = pg.get_by_test_id('machine-sessions-more')
    check('超过 5 个会话显示展开按钮', more_btn.is_visible())
    more_btn.click()
    pg.wait_for_timeout(100)
    check('点击展开后显示全部会话', '日志归档' in pg.get_by_test_id('machine-sessions').inner_text())

    # 点击会话直接切对话且面板保持打开
    before_url = pg.url
    pg.locator('[data-testid="machine-session-row"] button', has_text='库存脚本巡检').click()
    pg.wait_for_timeout(300)
    check('点面板里会话打开该对话且不关机器面板',
          'claude-code%3Am3' in pg.url and panel.is_visible() and pg.url != before_url, pg.url)

    # 切换到失联机器
    ov_rows.nth(2).click()
    pg.wait_for_timeout(150)
    stale_text = pg.get_by_test_id('machine-stale-notice').inner_text()
    check('超过 40 分钟未报显示「HH:MM 以后没报」且不画当前指标',
          '以后没报' in stale_text and pg.get_by_test_id('machine-mem-metric').count() == 0, stale_text)

    # 切回过唤醒线机器拍深色图并核对对比度（点侧栏「深色」切换真实市场深色主题）
    ov_rows.nth(1).click()
    pg.wait_for_timeout(150)
    pg_dark = mk_page(cfg['owner'], 1366, 768, dark=True)
    pg_dark.goto(M + '/sessions')
    pg_dark.get_by_role('button', name='深色').click()
    pg_dark.wait_for_timeout(150)
    pg_dark.get_by_test_id('sessions-machines-toggle').click()
    pg_dark.get_by_test_id('machine-panel').wait_for()
    pg_dark.get_by_test_id('machine-overview-row').nth(1).click()
    pg_dark.wait_for_timeout(200)
    shot(pg_dark, 'machine-panel-1366-dark.png')
    pale_light = pale_in_both(pg, '[data-testid="machine-panel"]')
    pale_dark = pale_in_both(pg_dark, '[data-testid="machine-panel"]')
    check('浅色与深色模式机器面板无发淡文字', not pale_light and not pale_dark, {'light': pale_light[:5], 'dark': pale_dark[:5]})
    pg_dark.context.close()

    # 4) 1093×614 窄屏行为与名字宽度断言：打开时隐藏左清单，关闭后恢复
    pg_narrow = mk_page(cfg['owner'], 1093, 614)
    pg_narrow.goto(M + '/sessions')
    pg_narrow.get_by_test_id('sessions-machines-toggle').wait_for(timeout=10_000)
    pg_narrow.locator('[data-testid="session-row-watch"]').first.wait_for(timeout=10_000)
    left_list = pg_narrow.locator('section[aria-label="会话清单"]')
    check('1093×614 打开前左侧会话清单可见', left_list.is_visible())
    names_1093_closed = measure_name_widths(pg_narrow)
    bad_1093_closed = [x for x in names_1093_closed if x['width'] < x['min6']]
    check('1093×614 关面板：清单每行名字宽度 >= 6 个汉字（含「盯着」+「停着等你」）',
          len(names_1093_closed) >= 4 and any(x['hasWatch'] for x in names_1093_closed) and not bad_1093_closed,
          {'bad': bad_1093_closed, 'sample': names_1093_closed[:6]})
    pg_narrow.get_by_test_id('sessions-machines-toggle').click()
    pg_narrow.get_by_test_id('machine-panel').wait_for()
    pg_narrow.wait_for_timeout(200)
    check('FIRST-203 #4：1093×614 打开机器面板时隐藏左侧会话清单', not left_list.is_visible())
    check('1093×614 打开机器面板无水平溢出', not pg_narrow.evaluate('document.documentElement.scrollWidth > window.innerWidth'))
    panel_names_1093_open = pg_narrow.evaluate("""() => {
      return [...document.querySelectorAll('[data-testid="machine-sessions"] .wm-mp-s-name')].filter(el => el.offsetParent !== null).map(el => {
        const rect = el.getBoundingClientRect();
        const fs = parseFloat(getComputedStyle(el).fontSize) || 14;
        const min6 = Math.round(fs * 6 * 10) / 10;
        const ok = rect.width >= min6 || el.scrollWidth <= rect.width + 1;
        return { name: el.textContent?.trim() ?? '', width: Math.round(rect.width * 10) / 10, scrollWidth: el.scrollWidth, min6, ok };
      });
    }""")
    bad_panel_1093_open = [x for x in panel_names_1093_open if not x['ok']]
    check('1093×614 开面板：机器面板内会话名完整可见或宽度 >= 6 个汉字',
          len(panel_names_1093_open) >= 3 and not bad_panel_1093_open,
          {'bad': bad_panel_1093_open, 'sample': panel_names_1093_open[:5]})
    shot(pg_narrow, 'machine-panel-1093-light.png')
    pg_narrow.get_by_role('button', name='深色').click()
    pg_narrow.wait_for_timeout(150)
    shot(pg_narrow, 'machine-panel-1093-dark.png')
    pg_narrow.get_by_role('button', name='浅色').click()
    pg_narrow.wait_for_timeout(100)
    pg_narrow.get_by_test_id('machine-panel-close').click()
    pg_narrow.wait_for_timeout(200)
    check('FIRST-203 #4：1093×614 关闭机器面板后恢复左侧会话清单', left_list.is_visible())
    names_1093_after = measure_name_widths(pg_narrow)
    bad_1093_after = [x for x in names_1093_after if x['width'] < x['min6']]
    check('1093×614 关面板恢复后：清单每行名字宽度 >= 6 个汉字',
          len(names_1093_after) >= 4 and not bad_1093_after,
          {'bad': bad_1093_after, 'sample': names_1093_after[:6]})
    pg_narrow.context.close()

    # 5) 全健康机器时，按钮不显示 0 角标
    ctl(machineStats=['甲', [{
        'id': 'node-甲', 'name': 'raw-jia-host', 'system': 'mac', 'at': now_ms - 5_000,
        'cpu': {'pct': 12, 'cores': 10, 'minutes': 1},
        'memory': {'usedMiB': 4096, 'totalMiB': 16384},
        'hosts': [{'home': '/srv/dsh', 'rssMiB': 400, 'heapUsedMiB': 320, 'heapLimitMiB': 4096, 'wakeLineMiB': 3276.8}],
    }]])
    # 用新会话避免旧历史里 m-office/m-offline 残留计数：直接检查接口仍带历史，但 m-office 变成 healthy
    ctl(machineStats=['甲', [
        {'id': 'node-甲', 'name': 'raw-jia-host', 'system': 'mac', 'at': now_ms - 5_000, 'cpu': {'pct': 12, 'cores': 10, 'minutes': 1}, 'memory': {'usedMiB': 4096, 'totalMiB': 16384}},
        {'id': 'm-office', 'name': '合成办公室电脑', 'system': 'windows', 'at': now_ms - 5_000, 'cpu': {'pct': 20, 'cores': 16, 'minutes': 1}, 'memory': {'usedMiB': 8192, 'totalMiB': 32768}},
    ]])
    pg.reload()
    pg.get_by_test_id('sessions-machines-toggle').wait_for(timeout=10_000)
    pg.wait_for_timeout(300)
    check('无红/橙机器时按钮不显示 0 数字',
          pg.get_by_test_id('machines-badge-red').count() == 0
          and pg.get_by_test_id('machines-badge-orange').count() == 0)

    # 6) 非属主看不到入口且接口 403
    pg_emp = mk_page(cfg['person'], 1366, 768)
    pg_emp.goto(M + '/sessions')
    pg_emp.wait_for_timeout(400)
    check('普通员工看不到机器按钮', pg_emp.get_by_test_id('sessions-machines-toggle').count() == 0)
    emp_status = pg_emp.evaluate("async () => (await fetch('/api/node-sessions/machines')).status")
    check('普通员工调 /api/node-sessions/machines 返回 403', emp_status == 403, emp_status)
    pg_emp.context.close()

    check('浏览器无未捕获脚本错误且零外连', not pg.errors and not outside, {'errors': pg.errors, 'outside': outside})
    pg.context.close()
    b.close()

try:
    with sync_playwright() as p:
        walk(p)
except Exception:
    fail += 1
    traceback.print_exc()

print(f'session-machine-panel-browser: {ok} passed, {fail} failed')
sys.exit(1 if fail else 0)
