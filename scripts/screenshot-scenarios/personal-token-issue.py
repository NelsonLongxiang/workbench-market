from _helpers import pin_health_uptime


def setup(env):
    pg, base = env['pg'], env['base']
    pin_health_uptime(env)
    # Capture an empty form. Issuance and one-time display use the real service in personal-tokens-browser.py.
    pg.route(base + '/api/owner/personal-tokens', lambda route: route.fulfill(
        json={'personal_tokens': []}) if route.request.method == 'GET' else route.abort())
