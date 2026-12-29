#!/usr/bin/env node
/**
 * 知识树「正面看」立体树真实浏览器验证（TASK-159）：
 *   1. 点击枝叶（射线拾取）与点击名字标签均打开对应抽屉；
 *   2. 搜索命中亮起对应枝叶；
 *   3. 强制无 WebGL 时自动切回平面树并显示「这台电脑带不动立体树，先看平面的」；
 *   4. 减少动效（prefers-reduced-motion: reduce）下先画出一张完整静图；
 *   5. 来回切换 20 次后显存对象数（geometries / textures）回到原值，零泄漏；
 *   6. 实测高 / 中 / 低三档帧率，并输出真实规模（7 枝 7 根）与 400 领域的白天/黄昏/夜里/雪 × 1366×768 & 1093×614 截图。
 *
 *   node scripts/knowledge-tree-3d-browser.mjs [--shots-dir DIR]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { freePort } from './lib/free-port.mjs';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PY = process.env.PYTHON
  || (existsSync(join(ROOT, '.venv/bin/python'))
    ? join(ROOT, '.venv/bin/python')
    : existsSync(join(ROOT, '../../.venv/bin/python'))
      ? join(ROOT, '../../.venv/bin/python')
      : 'python3');

const shotsArgIdx = process.argv.indexOf('--shots-dir');
const SHOTS = shotsArgIdx >= 0 && process.argv[shotsArgIdx + 1]
  ? resolve(process.argv[shotsArgIdx + 1])
  : join(ROOT, 'tmp', 'knowledge-tree-3d', 'shots');
const FULL_SHOTS = process.argv.includes('--full-shots');

const TMP = join(ROOT, 'tmp', `ktree-3d-browser-${process.pid}-${Date.now().toString(36)}`);
const ADMIN_TOKEN = 'ktree-3d-browser-synthetic-admin-0123456789';

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(join(TMP, 'home'), { recursive: true });
  mkdirSync(SHOTS, { recursive: true });

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [
    '--disable-warning=ExperimentalWarning',
    '--import', pathToFileURL(join(ROOT, 'scripts', 'identity-fake-preload.mjs')).href,
    join(ROOT, 'server/src/index.ts'),
  ], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      HOST: '127.0.0.1',
      WM_CONTROL_PORT: '0',
      DATA_DIR: TMP,
      WM_DATA_DIR: TMP,
      HOME: join(TMP, 'home'),
      ADMIN_TOKEN,
      WM_LOGIN_GATE: 'enforce',
      IDENTITY_SEAM_ROOT: ROOT,
      IDENTITY_FAKE_ADMIN_GRANT: 'admin',
      MCP_GATEWAY: 'on',
      REDIS_URL: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr?.on('data', (d) => { stderr += String(d); });

  try {
    let up = false;
    for (const end = Date.now() + 30_000; !up && Date.now() < end && child.exitCode === null;) {
      try { up = (await fetch(`${base}/api/health`)).status === 200; } catch { /* wait */ }
      if (!up) await new Promise((r) => setTimeout(r, 150));
    }
    if (!up) throw new Error(`实例未启动：${stderr.slice(-600)}`);

    // 触发普通成员 alpha 登录态
    await fetch(`${base}/api/auth/viewer`, { headers: { cookie: `session_id=${SESSIONS.alpha}` } });

    const AT = { 'content-type': 'application/json', 'x-admin-token': ADMIN_TOKEN };
    // 先触发默认 6 个元领域初始化，再稍后添加第 7 个元领域 Harness，确保最新加入的排在最上面
    await fetch(`${base}/api/knowledge-tree/state`, { headers: AT });
    await new Promise((r) => setTimeout(r, 40));
    // 种出第 7 个元领域（与生产真实规模 7 元领域一致）
    await fetch(`${base}/api/knowledge-tree/meta`, {
      method: 'PUT',
      headers: AT,
      body: JSON.stringify({
        id: 'meta-harness',
        name: 'Harness',
        category: '工程元领域',
        meta_term: '持续自检回路',
        meta_def: '以自动化验证闭环保证系统持续演进与稳定交付。',
        status: 'active',
      }),
    });

    // 种出真实规模 7 根第 1 层领域（与样稿 7 枝对应）
    const domainNames = ['规则引擎', '策略组', '规则演进', '策略协作', '检索与决策', '监督与自我改进', '生产目标'];
    const metaIds = ['meta-ontology', 'meta-methodology', 'meta-architecture', 'meta-evidence', 'meta-collaboration', 'meta-evolution', 'meta-harness'];
    const seededIds = [];
    for (let i = 0; i < domainNames.length; i++) {
      const r = await fetch(`${base}/api/knowledge-tree/branches`, {
        method: 'POST',
        headers: AT,
        body: JSON.stringify({
          parent_id: 0,
          name: domainNames[i],
          meta_domain_id: metaIds[i],
          initial_knowledge: [
            { term: `${domainNames[i]}核心口径`, definition: `${domainNames[i]}的基础名词与统一业务定义。` },
            { term: `${domainNames[i]}校验规则`, definition: `${domainNames[i]}执行时必须满足的边界约束。` },
          ],
        }),
      });
      const j = await r.json();
      if (r.status !== 201) throw new Error(`播种领域失败：${r.status} ${JSON.stringify(j)}`);
      seededIds.push({ id: j.domain.id, name: domainNames[i] });
    }

    const cfgPath = join(TMP, 'cfg.json');
    writeFileSync(cfgPath, JSON.stringify({
      base,
      adminToken: ADMIN_TOKEN,
      sessionCookie: SESSIONS.alpha,
      shotsDir: SHOTS,
      seeded: seededIds,
      fullShots: FULL_SHOTS,
    }, null, 2));

    execFileSync(PY, [join(ROOT, 'scripts', 'knowledge-tree-3d-browser.py'), cfgPath], {
      stdio: 'inherit',
    });
  } finally {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    await new Promise((r) => child.once('exit', r));
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
