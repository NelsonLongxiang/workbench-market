# -*- coding: utf-8 -*-
"""浏览器测试共用：浅色、深色各量一遍，字和图标都看得清（对比度的量法在 scripts/lib/text-contrast.js）。
现场换深浅：派一个「别的标签页换了」的事件，web/src/theme.ts 听见就换，不碰这个浏览器里存的；量完换回浅色。"""
import os

PALE = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'lib', 'text-contrast.js'), encoding='utf-8').read()
TURN = """(mode) => {
  window.dispatchEvent(new StorageEvent('storage', { key: 'wm.theme', newValue: mode }));
  return document.documentElement.dataset.theme || 'light';
}"""


def turn(pg, mode):
    """换成 light 或 dark；服务端直接写出来的页面（登录页、流程执行页）没有深色，换不动就返回 False"""
    return pg.evaluate(TURN, mode) == mode


def pale(pg, root='body', shot=None):
    """两套里看不清的，深色的前面写「深色：」。shot：深色那一张存到哪。本站的页面换不动也算一条"""
    out = pg.evaluate(PALE, root)
    if turn(pg, 'dark'):
        out += [['深色：' + x[0], *x[1:]] for x in pg.evaluate(PALE, root)]
        if shot:
            pg.screenshot(path=shot, full_page=True, animations='disabled')
    elif pg.locator('#root').count():
        out.append(['深色：这一页换不成深色', 0, '', '', ''])
    turn(pg, 'light')
    return out
