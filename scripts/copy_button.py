"""复制按钮的浏览器测试共用：点一下，再把剪贴板里真正的字读出来。上下文要带 permissions=['clipboard-read']。"""


def copied_by(pg, button):
    """生产按 http 打开，浏览器不给 navigator.clipboard：照那样点，点完再放回来读。"""
    pg.evaluate("() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })")
    button.click()
    pg.wait_for_timeout(300)
    return pg.evaluate("() => { delete navigator.clipboard; return navigator.clipboard.readText(); }")
