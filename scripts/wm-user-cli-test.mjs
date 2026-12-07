#!/usr/bin/env node
/** #1325 S1：wm user view get / datasets list 的终端契约验收（S5 并入本片）。
 *  真起回环 HTTP 假市场 + 临时 XDG_CONFIG_HOME 放个人令牌，异步 spawn 真 bin/wm，核：
 *  方法/路径/版本查询/个人令牌头、正常输出、404 拒绝（退出 1 且 stderr 带 HTTP 404）、令牌脱敏、help、参数校验、未登录。
 *  不连生产、不碰真实配置；临时目录跑完删除。 */
import http from 'node:http'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
mkdirSync(resolve(ROOT, 'tmp'), { recursive: true })
const TMP = mkdtempSync(resolve(ROOT, 'tmp/wm-user-cli-'))
const TOKEN = 'wmu_' + 'A'.repeat(43)
let pass = 0, fail = 0
const ok = (name, cond, detail) => { if (cond) { pass++; console.log('  ✓ ' + name) } else { fail++; console.log('  ✗ ' + name + ' ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))) } }
const seen = []
const rollbackBodies = []
const server = http.createServer((req, res) => {
  seen.push({ method: req.method, url: req.url, auth: req.headers.authorization ?? '' })
  const url = new URL(req.url ?? '/', 'http://x')
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (url.pathname === '/api/bench-views/demo/view') {
    const version = url.searchParams.get('version') === null ? 3 : Number(url.searchParams.get('version'))
    return send(200, { view: { version, active_version: 3, content: { views: [{ key: 'main' }] } } })
  }
  if (url.pathname === '/api/bench-views/demo/datasets') return send(200, { datasets: [{ name: 'orders', title: '订单', row_count: 2, data_bytes: 64 }] })
  if (url.pathname === '/api/bench-views/demo/view/versions') return send(200, { versions: [{ version: 2, sha256: 'b'.repeat(64), author: 'owner', note: 'second', at: 2, active: true }, { version: 1, sha256: 'a'.repeat(64), author: 'owner', note: 'first', at: 1, active: false }] })

  if (url.pathname === '/api/bench-views/demo/view/diff') return send(200, { diff: [{ path: 'views[0].blocks[0].query.dataset', change: 'changed' }] })
  if (url.pathname === '/api/bench-views/echo/view') return send(200, { echo: req.headers.authorization ?? '' })
  if (url.pathname === '/api/bench-views/retired/view') return send(200, { view: { version: 1, active_version: 1 } })
  if (url.pathname === '/api/bench-views/stale/view') return send(200, { view: { version: 3, active_version: 3 } })
  if (url.pathname === '/api/bench-views/noversion/view') return send(200, { view: { version: 1, active_version: 1 } })
  if (req.method === 'POST' && url.pathname === '/api/bench-views/noversion/view/rollback') return send(404, { error: '没有视图第 99 版' })
  if (req.method === 'POST' && url.pathname === '/api/bench-views/demo/view/rollback') {
    let raw = ''
    req.on('data', (d) => { raw += d })
    req.on('end', () => { try { const j = JSON.parse(raw); rollbackBodies.push(j); send(200, { active_version: j.to, unchanged: j.to === 3 }) } catch { send(400, { error: 'bad json' }) } })
    return
  }
  if (req.method === 'POST' && url.pathname === '/api/bench-views/retired/view/rollback') return send(400, { error: '第 2 版引用的数据集或列现在已经不在了，不能生效' })
  if (req.method === 'POST' && url.pathname === '/api/bench-views/stale/view/rollback') return send(409, { error: '你看到的生效版本是第 1 版，现在是第 3 版' })
  return send(404, { error: 'bench_not_found' })
})
const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)))
const close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) })
const run = (args, xdg) => new Promise((resolveRun) => {
  const child = spawn(process.execPath, [join(ROOT, 'bin/wm'), 'user', ...args], {
    cwd: ROOT, timeout: 30_000,
    env: { ...process.env, XDG_CONFIG_HOME: xdg },
  })
  let stdout = '', stderr = ''
  child.stdout.on('data', (d) => { stdout += d })
  child.stderr.on('data', (d) => { stderr += d })
  child.on('close', (code) => resolveRun({ status: code, stdout, stderr }))
  child.on('error', (error) => resolveRun({ status: null, stdout, stderr: stderr + String(error) }))
})
const writeLogin = (dir) => {
  const cfg = join(dir, 'config')
  mkdirSync(join(cfg, 'workbench-market'), { recursive: true, mode: 0o700 })
  writeFileSync(join(cfg, 'workbench-market', 'user.json'), JSON.stringify({ origin: 'http://127.0.0.1:' + port, token: TOKEN }), { mode: 0o600 })
  return cfg
}
const parse = (s) => { try { return JSON.parse(s) } catch { return null } }

try {
  const xdg = writeLogin(TMP)
  const r1 = await run(['view', 'get', 'demo'], xdg)
  const j1 = parse(r1.stdout)
  const q1 = seen.at(-1)
  ok('A1 view get：GET /api/bench-views/demo/view 且带 Bearer 个人令牌', q1?.method === 'GET' && q1?.url === '/api/bench-views/demo/view' && q1?.auth === 'Bearer ' + TOKEN, q1)
  ok('A2 view get：退出 0，stdout 为 view.active_version=3 的 JSON', r1.status === 0 && j1?.view?.active_version === 3 && j1?.view?.version === 3, r1.stderr || r1.stdout)

  const r2 = await run(['view', 'get', 'demo', '--version', '2'], xdg)
  const j2 = parse(r2.stdout)
  const q2 = seen.at(-1)
  ok('A3 view get --version N：查询串 ?version=2，读回 version=2、active_version 仍 3', q2?.url === '/api/bench-views/demo/view?version=2' && r2.status === 0 && j2?.view?.version === 2 && j2?.view?.active_version === 3, q2)

  const r3 = await run(['datasets', 'list', 'demo'], xdg)
  const j3 = parse(r3.stdout)
  const q3 = seen.at(-1)
  ok('A4 datasets list：GET /datasets，返回 datasets[0].name=orders', q3?.method === 'GET' && q3?.url === '/api/bench-views/demo/datasets' && r3.status === 0 && j3?.datasets?.[0]?.name === 'orders', q3)

  const r4c = await run(['view', 'diff', 'demo', '1', '2'], xdg)
  const j4c = parse(r4c.stdout)
  const q4c = seen.at(-1)
  ok('A11 view diff：GET /view/diff?a=1&b=2，返回 {path,change} 且 change 合法', q4c?.url === '/api/bench-views/demo/view/diff?a=1&b=2' && r4c.status === 0 && j4c?.diff?.[0]?.change === 'changed' && typeof j4c.diff[0].path === 'string', q4c)

  const r4b = await run(['view', 'versions', 'demo'], xdg)
  const j4b = parse(r4b.stdout)
  const q4b = seen.at(-1)
  ok('A10 view versions：GET /view/versions，降序且恰一条 active:true', q4b?.url === '/api/bench-views/demo/view/versions' && r4b.status === 0 && j4b?.versions?.length === 2 && j4b.versions[0].active === true && j4b.versions[1].active === false, q4b)

  const r4d = await run(['view', 'rollback', 'demo', '2'], xdg)
  const j4d = parse(r4d.stdout)
  ok('A12 view rollback：自动读 active 作 base（3），POST body {to:2,base:3,note}，退出 0', r4d.status === 0 && rollbackBodies.at(-1)?.to === 2 && rollbackBodies.at(-1)?.base === 3 && typeof rollbackBodies.at(-1)?.note === 'string' && rollbackBodies.at(-1).note.length > 0 && j4d?.active_version === 2, { body: rollbackBodies.at(-1), out: r4d.stdout, err: r4d.stderr })

  const beforeRollback = rollbackBodies.length
  const r4d0 = await run(['view', 'rollback', 'demo'], xdg)
  ok('A15 缺 --to：退出 1 且不发回滚请求（参数校验）', r4d0.status === 1 && rollbackBodies.length === beforeRollback, r4d0.stderr)

  const r4e0 = await run(['view', 'rollback', 'noversion', '99'], xdg)
  ok('A16 版本不存在：404 退出 1，stderr 带 HTTP 404 与「没有视图第 99 版」', r4e0.status === 1 && /HTTP 404/.test(r4e0.stderr) && /没有视图第 99 版/.test(r4e0.stderr), r4e0.stderr)

  const r4g = await run(['view', 'rollback', 'demo', '2', '--note', '手工回滚'], xdg)
  ok('A17 --note 透传：POST body note=手工回滚', r4g.status === 0 && rollbackBodies.at(-1)?.note === '手工回滚', rollbackBodies.at(-1))

  const r4e = await run(['view', 'rollback', 'retired', '2'], xdg)
  ok('A13 回滚被拒：400 且 stderr 含「引用的数据集或列现在已经不在了」', r4e.status === 1 && /HTTP 400/.test(r4e.stderr) && /引用的数据集或列现在已经不在了/.test(r4e.stderr), r4e.stderr)

  const r4f = await run(['view', 'rollback', 'stale', '1', '--base', '1'], xdg)
  ok('A14 base 过期：409 且 stderr 含「你看到的生效版本是第 1 版，现在是第 3 版」', r4f.status === 1 && /HTTP 409/.test(r4f.stderr) && /你看到的生效版本是第 1 版，现在是第 3 版/.test(r4f.stderr), r4f.stderr)

  const r4 = await run(['view', 'get', 'missing'], xdg)
  ok('A5 拒绝路径：404 退出 1，stderr 带 HTTP 404 与 bench_not_found', r4.status === 1 && /HTTP 404/.test(r4.stderr) && /bench_not_found/.test(r4.stderr), r4.stderr)

  const r5 = await run(['view', 'get', 'echo'], xdg)
  ok('A6 令牌脱敏：服务端回显 Authorization，stdout 里只有 [个人令牌] 不含明文', r5.status === 0 && r5.stdout.includes('[个人令牌]') && !r5.stdout.includes(TOKEN), r5.stdout)

  const r6 = await run(['--help'], xdg)
  ok('A7 help 列出 view get 与 datasets list', r6.status === 0 && r6.stdout.includes('view get') && r6.stdout.includes('datasets list'), r6.stdout.slice(0, 200))

  const before = seen.length
  const r7 = await run(['view', 'get', 'demo', '--version', '0'], xdg)
  ok('A8 参数校验：--version 0 退出 1 且不发请求', r7.status === 1 && seen.length === before, r7.stderr)

  const empty = mkdtempSync(join(TMP, 'empty-'))
  const r8 = await run(['view', 'get', 'demo'], empty)
  ok('A9 未登录：退出 1 且提示先 login', r8.status === 1 && /请先用 wm user login/.test(r8.stderr), r8.stderr)
} finally {
  await close()
  rmSync(TMP, { recursive: true, force: true })
  console.log('wm-user-cli-test: ' + pass + ' 过 / ' + fail + ' 败')
  if (fail) process.exitCode = 1
}
