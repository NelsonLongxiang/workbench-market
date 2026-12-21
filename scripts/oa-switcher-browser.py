"""OA 共享切换器在浏览器里（scripts/oa-switcher-browser.mjs 起实例和合成公共端，按 phase 调本脚本）。

off：没接 OA（外壳不渲染挂载点）
  · 侧栏品牌行里有挂载点，空着、不占地方（不可见）；页面上没有接 OA 的标记，样式、脚本都不插，一个切换器请求都不发；控制台没有报错
on：接了合成公共端
  · 页面上有接 OA 的标记，挂载点出现后才插样式（一次）和脚本，公共端脚本跑起来把入口写进挂载点，当前应用标出来了
  · 浏览器只访问本站同源地址（注册表、样式、脚本都经本站）
  · 站内换页（外壳不动）入口还在；进无边框页面再回来（外壳卸下又挂回来）重新插脚本、入口又出来
  · 1366×768、1093×614 下品牌行不横向溢出，品牌占满一行没被挤窄（「工作台市场」不折行），切换入口整宽放在品牌下面、在侧栏里看得见
"""
import json, sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

cfg = json.load(open(sys.argv[1]))
M, phase, session = cfg['base'], cfg['phase'], cfg['session']
ok = fail = 0
OA_PATHS = {'/oa-apps.json', '/oa-switcher.css', '/oa-switcher.js', '/oa-app-center.html', '/oa-app-center.js', '/app-center'}


def check(n, c, x=''):
    global ok, fail
    if c:
        ok += 1; print('  ✓', n)
    else:
        fail += 1; print('  ✗', n, x)


with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1366, 'height': 768})
    ctx.add_cookies([{'name': 'session_id', 'value': session, 'url': M}])
    pg = ctx.new_page()
    errors, bad, hosts, oa_reqs = [], [], set(), []
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('request', lambda r: (hosts.add(urlparse(r.url).netloc), oa_reqs.append(urlparse(r.url).path) if urlparse(r.url).path in OA_PATHS else None))
    pg.on('response', lambda r: bad.append(f'{r.status} {r.url}') if r.status >= 400 and urlparse(r.url).path in OA_PATHS else None)
    pg.goto(M + '/')
    mount = pg.locator('.wm-brand-row [data-testid=oa-switcher-mount]')

    if phase == 'off':
        pg.wait_for_selector('[data-testid=wm-side]')
        pg.wait_for_timeout(800)
        scripts, css = pg.locator('script[data-wm-oa-switcher]').count(), pg.locator('link[data-wm-oa-switcher-css]').count()
        check('没接 OA：侧栏照常出来，没有挂载点（页面和接入前一样），样式、脚本都没插',
              pg.locator('.wm-brand-row').count() == 1 and pg.locator('[data-testid=oa-switcher-mount]').count() == 0 and scripts == 0 and css == 0,
              (pg.locator('[data-testid=oa-switcher-mount]').count(), scripts, css))
        check('没接 OA：页面上没有 wm-oa-switcher 标记，切换器一个请求都不发，控制台没有报错',
              pg.locator('meta[name=wm-oa-switcher]').count() == 0 and not oa_reqs and not errors, (oa_reqs, errors[:3]))
    else:
        pg.wait_for_selector('[data-testid=oa-switcher-mount]', state='attached')
        check('挂载点在侧栏品牌行里，带当前应用标识 workbench-market', mount.count() == 1 and mount.get_attribute('data-oa-current') == 'workbench-market')
        pg.wait_for_selector('.wm-brand-row [data-oa-synthetic]')
        check('接了 OA：挂载点出现后脚本才插进来，公共端脚本把入口写进挂载点、标出当前应用',
              mount.locator('[data-oa-synthetic]').count() == 1 and mount.locator('[data-app=workbench-market][data-current="1"]').count() == 1
              and pg.locator('script[data-wm-oa-switcher]').count() == 1 and pg.locator('link[data-wm-oa-switcher-css]').count() == 1 and pg.evaluate('window.__oaBoots') == 1)
        check('浏览器只访问本站同源地址（注册表、样式、脚本都经本站）', hosts == {urlparse(M).netloc}, sorted(hosts))
        check('接了 OA：切换器的请求没有失败的、控制台没有报错', not bad and not errors, (bad, errors[:3]))
        pg.locator('[data-testid="nav-/work-items"]').click()
        pg.wait_for_url('**/work-items')
        check('站内换页（外壳不动）：入口还在，没有重插脚本', mount.locator('[data-oa-synthetic]').count() == 1 and pg.locator('script[data-wm-oa-switcher]').count() == 1)
        # 进一个不存在的台（无边框布局，那个页面自己会报 404，和切换器无关）再退回来
        pg.evaluate("window.history.pushState({}, '', '/use/synthetic-missing-card'); window.dispatchEvent(new PopStateEvent('popstate'))")
        pg.wait_for_function("!document.querySelector('[data-testid=oa-switcher-mount]')")
        pg.evaluate("window.history.back()")
        pg.wait_for_selector('.wm-brand-row [data-oa-synthetic]', timeout=10000)
        check('进无边框页面再回来（外壳卸下又挂回来）：带计数参数重插脚本，入口又出来',
              pg.locator('script[data-wm-oa-switcher]').count() == 2 and pg.locator('script[data-wm-oa-switcher="2"]').get_attribute('src') == '/oa-switcher.js?again=2'
              and pg.locator('link[data-wm-oa-switcher-css]').count() == 1 and pg.evaluate('window.__oaBoots') == 2)
        check('重挂以后：切换器的请求也没有失败的', not bad, bad)
        for vw, vh in ((1366, 768), (1093, 614)):
            pg.set_viewport_size({'width': vw, 'height': vh})
            pg.wait_for_timeout(300)
            row = pg.evaluate("(() => { const r = document.querySelector('.wm-brand-row'); const s = document.querySelector('[data-testid=wm-side]');"
                              " const m = document.querySelector('[data-testid=oa-switcher-mount]').getBoundingClientRect(); const sb = s.getBoundingClientRect();"
                              " const b = document.querySelector('.wm-brand-row .wm-brand').getBoundingClientRect(); const rr = r.getBoundingClientRect();"
                              " return { over: r.scrollWidth - r.clientWidth, pageOver: document.documentElement.scrollWidth - document.documentElement.clientWidth,"
                              " inside: m.left >= sb.left && m.right <= sb.right + 0.5, w: Math.round(m.width), brandW: Math.round(b.width), brandH: Math.round(b.height),"
                              " rowW: Math.round(rr.width), below: m.top >= b.bottom - 1 }; })()")
            check(f'{vw}×{vh}：品牌行、整页都不横向溢出；品牌占满一行没被挤窄（不折行），切换入口整宽放在品牌下面、在侧栏里看得见',
                  row['over'] <= 0 and row['pageOver'] <= 0 and row['inside'] and row['w'] >= row['rowW'] - 24
                  and row['brandW'] >= row['rowW'] - 1 and row['brandH'] <= 64 and row['below'], row)
    ctx.close()
    b.close()
print(f'oa-switcher-browser（{phase}）: {ok} passed / {fail} failed')
sys.exit(1 if fail else 0)
