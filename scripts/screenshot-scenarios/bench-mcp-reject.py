import os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _helpers import route_mcp_decision_fixture


def setup(env):
    route_mcp_decision_fixture(env)
