"""#321 设计 token 浏览器回归；由 scripts/tokens-surface-smoke.mjs 起合成实例后调用。
执行页与市场前端：主色、次级文字色、正文字号、字体一致；示例自产台：正文、状态、面与线取变量（与 tokens 值相同）。"""
import json, sys
from playwright.sync_api import sync_playwright
# 设计令牌的现值（web/src/design-tokens.ts，由 DESIGN.md 生成）：断言按它比，配色调整（如 1.1.0 跟模板）不用回头改测试
import re as _re, json as _json
DESIGN_COLORS = _json.loads(_re.search(r'export const DESIGN_TOKENS = (\{.*\n\}) as const;', open('web/src/design-tokens.ts', encoding='utf-8').read(), _re.S).group(1))['colors']
_rgb = lambda h: 'rgb(%d, %d, %d)' % tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))
DESIGN_FONT = _json.loads(_re.search(r'export const DESIGN_TOKENS = (\{.*\n\}) as const;', open('web/src/design-tokens.ts', encoding='utf-8').read(), _re.S).group(1))['typography']['family-sans'].split(',')[0].strip(' "\'')
cfg = json.load(open(sys.argv[1])); M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
CS = "(sel, prop) => { const e = document.querySelector(sel); return e ? getComputedStyle(e)[prop] : null }"
def css(pg, sel, prop): return pg.evaluate(CS, [sel, prop]) if False else pg.evaluate(f"(a)=>({CS})(a[0],a[1])", [sel, prop])
def var(pg, name): return pg.evaluate(f"getComputedStyle(document.documentElement).getPropertyValue('{name}').trim()")
def rgb(hexv):
    h = hexv.lstrip('#'); return f"rgb({int(h[0:2],16)}, {int(h[2:4],16)}, {int(h[4:6],16)})"
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1280, 'height': 800})
    # 市场前端：正文字号取表身里的格子。表头照模板是 12px 说明字（1.3.0），不算正文
    pg.goto(M + '/sops'); pg.wait_for_selector('.ant-table-tbody .ant-table-cell')
    mk = {'secondary': css(pg, '.wm-top-sub', 'color'),
          'size': css(pg, '.ant-table-tbody .ant-table-cell', 'fontSize'), 'font': css(pg, 'body', 'fontFamily').split(',')[0].strip(' "\'')}
    # 主按钮到卡片页取（一页一个「打开使用」）：SOP 列表一行一个「执行」，不用主色（一个区域只有一个主按钮，属主 2026-12-24）
    wid = pg.evaluate("() => fetch('/api/workbenches').then(r => r.json()).then(l => l.find(w => w.enabled !== false).id)")
    pg.goto(M + f'/market/wb/{wid}'); pg.wait_for_selector('.ant-btn-primary')
    mk['primary'] = css(pg, '.ant-btn-primary', 'backgroundColor')
    # 执行页
    pg.goto(M + '/sop/tokens-sop/'); pg.wait_for_selector('.step')
    rn = {'primary': css(pg, '.btn.primary', 'backgroundColor'), 'secondary': css(pg, '.muted', 'color'),
          'size': css(pg, 'body', 'fontSize'), 'font': css(pg, 'body', 'fontFamily').split(',')[0].strip(' "\'')}
    check(f'执行页与市场前端同主色（{rn["primary"]}）', rn['primary'] == mk['primary'], (rn, mk))
    check(f'执行页与市场前端同次级文字色（{rn["secondary"]}）', rn['secondary'] == mk['secondary'], (rn, mk))
    check(f'执行页与市场前端同正文字号（{rn["size"]}）', rn['size'] == mk['size'] == '14px', (rn, mk))
    check(f'执行页与市场前端同字体（{rn["font"]}）', rn['font'] == mk['font'] == DESIGN_FONT, (rn, mk))
    check('执行页面板为 surface、页底为 page', css(pg, '.step', 'backgroundColor') == rgb(var(pg, '--wm-color-surface')) and css(pg, 'body', 'backgroundColor') == rgb(var(pg, '--wm-color-page')))
    check('执行页顶栏用 nav-bg（唯一深色区）', css(pg, '.bar', 'backgroundColor') == rgb(var(pg, '--wm-color-nav-bg')))
    # 状态标签前的模板图标（组件第二片）：四种状态色各带一个 14px 的遮罩图标，普通标签和自带图标的标签不带；带不带图标，标签都在同一条基线上
    pg.goto(M + '/sops'); pg.wait_for_selector('.ant-table-row')
    tags = pg.evaluate("""() => {
      const box = document.createElement('div'); box.setAttribute('data-testid', 'tag-icon-probe');
      box.innerHTML = ['success', 'warning', 'error', 'processing'].map((c) => `<span class="ant-tag ant-tag-${c}">状态</span>`).join('')
        + '<span class="ant-tag">普通</span><span class="ant-tag ant-tag-warning"><span class="anticon">i</span>自带</span>';
      document.querySelector('main').prepend(box);
      return [...box.querySelectorAll('.ant-tag')].map((e) => { const b = getComputedStyle(e, '::before');
        return { w: b.width, mask: (b.maskImage || b.webkitMaskImage || 'none') !== 'none', top: Math.round(e.getBoundingClientRect().top) }; });
    }""")
    check('状态标签带模板的 14px 图标：已完成、要跟进、出错、进行中四种都有', all(t['w'] == '14px' and t['mask'] for t in tags[:4]), tags)
    check('普通标签和自带图标的标签不再加图标', all(not t['mask'] for t in tags[4:]), tags[4:])
    check('带不带图标，标签都在同一条基线上', len({t['top'] for t in tags}) == 1, [t['top'] for t in tags])
    # 选中态照模板（研究第一轮 S1）：市场分类选中是浅绿底加主色字，不用墨色实底
    pg.goto(M + '/market'); pg.wait_for_selector('.wm-mkt-tab.on')
    on = {'bg': css(pg, '.wm-mkt-tab.on', 'backgroundColor'), 'fg': css(pg, '.wm-mkt-tab.on', 'color')}
    check('市场分类的选中态是浅绿底加主色字', on['bg'] == rgb(var(pg, '--wm-color-primary-subtle')) and on['fg'] == rgb(var(pg, '--wm-color-primary')), on)
    # 示例自产台
    pg.goto(M + '/apps/tokens-demo/'); pg.wait_for_selector('.card')
    # 自产台在 CSP sandbox 里（不透明源），读不到 cssRules——改看样式表已加载且变量能解析出值
    check('示例自产台加载了 /design/tokens@1.css 且变量可用（CSP sandbox 下照常生效）', pg.evaluate("!!document.querySelector('link[href$=\"/design/tokens@1.css\"]').sheet") and var(pg, '--wm-color-primary').upper() == DESIGN_COLORS['primary'].upper())
    pairs = [('body', 'color', '--wm-color-text'), ('body', 'backgroundColor', '--wm-color-page'), ('.card', 'backgroundColor', '--wm-color-surface'),
             ('.card', 'borderTopColor', '--wm-color-border'), ('.hint', 'color', '--wm-color-text-secondary'), ('.ok', 'color', '--wm-color-success-text'),
             ('.warn', 'color', '--wm-color-warning-text'), ('.err', 'color', '--wm-color-danger-text'), ('button', 'backgroundColor', '--wm-color-primary')]
    bad = [(s, pr, v, css(pg, s, pr), rgb(var(pg, v))) for s, pr, v in pairs if css(pg, s, pr) != rgb(var(pg, v))]
    check('示例自产台正文、状态、面与线全部取变量值', not bad, bad)
    b.close()
print(f'tokens-surface-browser: {ok} passed / {fail} failed'); sys.exit(1 if fail else 0)
