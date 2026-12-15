import os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _helpers import route_sops_fixture


def setup(env):
    route_sops_fixture(env)


def before_click(env):
    pg = env['pg']
    pg.get_by_role('row').filter(has_text='合成 SOP').get_by_role('button', name='更多操作').click()
