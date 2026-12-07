#!/usr/bin/env node
/** #1325 返修：个人令牌按 scope 放行五条数据视图路由（S1–S4 共用）。
 *  核定：数据集清单/读视图/看版本/比差异 → bench:read；回滚 → view（视图写类）。
 *  再按令牌实际 scopes 模拟准入：bench:read 令牌放行四条读、拒绝回滚；view 令牌相反。 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'

// 先隔离 DATA_DIR 再 import 路由模块：该模块 import 时会打开台库并跑后台回填，
// 不隔离就会连默认的 server/data（部署机上即正式库）。
mkdirSync(join(process.cwd(), 'tmp'), { recursive: true })
const DATA = mkdtempSync(join(process.cwd(), 'tmp/personal-token-scope-'))
process.env.DATA_DIR = DATA
const { personalTokenTargetOf } = await import('../server/src/routes/owner-personal-tokens.ts')

let pass = 0, fail = 0
const ok = (name, cond, detail) => { if (cond) { pass++; console.log('  ✓ ' + name) } else { fail++; console.log('  ✗ ' + name + ' ' + JSON.stringify(detail)) } }
const target = (method, path) => personalTokenTargetOf(method, path)
const allows = (scopes, method, path) => {
  const t = target(method, path)
  return t !== null && scopes.includes(t.scope)
}
const VIEWS = '/api/bench-views/demo'

try {
  ok('GET view → bench:read', target('GET', VIEWS + '/view')?.scope === 'bench:read', target('GET', VIEWS + '/view'))
  ok('GET view/versions → bench:read', target('GET', VIEWS + '/view/versions')?.scope === 'bench:read', target('GET', VIEWS + '/view/versions'))
  ok('GET view/diff → bench:read', target('GET', VIEWS + '/view/diff')?.scope === 'bench:read', target('GET', VIEWS + '/view/diff'))
  ok('GET datasets → bench:read', target('GET', VIEWS + '/datasets')?.scope === 'bench:read', target('GET', VIEWS + '/datasets'))
  ok('POST view/rollback → view（视图写类）', target('POST', VIEWS + '/view/rollback')?.scope === 'view', target('POST', VIEWS + '/view/rollback'))
  ok('五条路由都绑定到具体台（bench=demo）', ['GET', 'GET', 'GET', 'GET', 'POST'].every((m, i) => target(m, [VIEWS + '/view', VIEWS + '/view/versions', VIEWS + '/view/diff', VIEWS + '/datasets', VIEWS + '/view/rollback'][i])?.bench === 'demo'))

  const readScopes = ['bench:read']
  ok('bench:read 令牌：读视图放行', allows(readScopes, 'GET', VIEWS + '/view'))
  ok('bench:read 令牌：看版本放行', allows(readScopes, 'GET', VIEWS + '/view/versions'))
  ok('bench:read 令牌：比差异放行', allows(readScopes, 'GET', VIEWS + '/view/diff'))
  ok('bench:read 令牌：数据集清单放行', allows(readScopes, 'GET', VIEWS + '/datasets'))
  ok('bench:read 令牌：回滚仍拒绝（view 不在 scopes）', !allows(readScopes, 'POST', VIEWS + '/view/rollback'))
  ok('view 令牌：回滚放行', allows(['view'], 'POST', VIEWS + '/view/rollback'))
  ok('view 令牌：读视图拒绝（bench:read 不在 scopes）', !allows(['view'], 'GET', VIEWS + '/view'))
  ok('未知路由仍是 null（不误放行）', target('GET', VIEWS + '/unknown') === null)
  ok('log/changes/snapshots 仍是 null（相邻路由不被误放行）', target('GET', VIEWS + '/log') === null && target('GET', VIEWS + '/changes') === null && target('GET', VIEWS + '/datasets/seed/snapshots') === null)
  ok('回滚归 view，不属于 bench:write', target('POST', VIEWS + '/view/rollback')?.scope === 'view' && !allows(['bench:write'], 'POST', VIEWS + '/view/rollback'))

  // #1325 S3 返修：比差异这条路由的**准入三步**（照 personalTokenAdmission 的顺序：先认路由、再比 scope、最后比台）
  const admission = (scopes, benches, method, path) => {
    const t = target(method, path)
    if (t === null) return 403  // 这个接口不接受个人令牌
    if (!scopes.includes(t.scope)) return 403  // 缺少作用域
    if (t.bench && !benches.includes(t.bench)) return 403  // 令牌没有这个台
    return 200
  }
  ok('bench:read 令牌比差异：准入放行（200 类）', admission(['bench:read'], ['demo'], 'GET', VIEWS + '/view/diff') === 200)
  ok('只有 view 的令牌比差异：缺 bench:read → 403 类', admission(['view'], ['demo'], 'GET', VIEWS + '/view/diff') === 403)
  ok('bench:read 但没勾这个台：403 类', admission(['bench:read'], ['other'], 'GET', VIEWS + '/view/diff') === 403)
  ok('view 令牌回滚放行、比差异拒绝（同一令牌正反两面）', admission(['view'], ['demo'], 'POST', VIEWS + '/view/rollback') === 200 && admission(['view'], ['demo'], 'GET', VIEWS + '/view/diff') === 403)
} finally {
  console.log('personal-token-route-scope-test: ' + pass + ' 过 / ' + fail + ' 败')
  rmSync(DATA, { recursive: true, force: true })
  if (fail) process.exitCode = 1
}
