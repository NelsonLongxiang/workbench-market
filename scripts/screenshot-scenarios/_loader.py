"""Auto-discovery loader for per-scene screenshot gate scenario modules.

Each file `scripts/screenshot-scenarios/<id>.py` (excluding names starting with `_`)
registers optional lifecycle hooks for the matching scene id:
  - pageerror_message(error) -> str
  - setup(env)
  - before_click(env)
  - before_screenshot(env)
  - capture(env, options)
  - after_screenshot(env)
"""
import importlib.util
import os
import re

ID_RE = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')
HOOK_NAMES = (
    'pageerror_message',
    'setup',
    'before_click',
    'before_screenshot',
    'capture',
    'after_screenshot',
)


def load_scenarios(directory, valid_ids=None):
    if not os.path.isdir(directory):
        raise RuntimeError(f'截图场景脚本目录不存在：{directory}')
    files = sorted(
        name for name in os.listdir(directory)
        if name.endswith('.py') and not name.startswith('_') and os.path.isfile(os.path.join(directory, name))
    )
    valid_set = set(valid_ids) if valid_ids is not None else None
    scenarios = {}
    for filename in files:
        scene_id = filename[:-3]
        if not ID_RE.match(scene_id):
            raise RuntimeError(f'截图场景脚本文件名不合规（须为小写短横线 id）：{filename}')
        if valid_set is not None and scene_id not in valid_set:
            raise RuntimeError(f'截图场景脚本未对应任何已注册场景：{filename}（缺少场景 id {scene_id}）')
        path = os.path.join(directory, filename)
        mod_name = f'_wm_shot_scenario_{scene_id.replace("-", "_")}'
        spec = importlib.util.spec_from_file_location(mod_name, path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f'无法加载截图场景脚本：{filename}')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        hooks = {}
        for hook_name in HOOK_NAMES:
            if hasattr(module, hook_name):
                fn = getattr(module, hook_name)
                if not callable(fn):
                    raise RuntimeError(f'截图场景脚本 {filename} 的钩子 {hook_name} 必须是可调用函数')
                hooks[hook_name] = fn
        if not hooks:
            raise RuntimeError(f'截图场景脚本 {filename} 未导出任何已知钩子（{", ".join(HOOK_NAMES)}）')
        scenarios[scene_id] = hooks
    return scenarios
