#!/usr/bin/env node
/** #1288：缺台说明的两处呈现——把真实组件（web/src/pages/market/MissingDescription.tsx）用 TypeScript 编译到 web/ 下的临时目录，
 *  再用 react-dom/server 渲染成 HTML，断言文案、警告色、data-testid。这是「等价的渲染断言」：渲的是真组件，不是手写字符串。
 *  同时覆盖「空串」与「只有空格」两种判定（与后端一律 trim 的口径一致）。不启浏览器、不连库。 */
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const requireWeb = createRequire(join(ROOT, 'web', 'package.json'))
const ts = requireWeb('typescript')
const React = requireWeb('react')
const { renderToStaticMarkup } = requireWeb('react-dom/server')

// #1290 评审建议：用随机目录，避免两个会话同时跑时互相删对方的临时编译产物
const out = join(ROOT, 'web', `.tmp-1288-render-${process.pid}-${Date.now()}`)
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

/** 编译一个源文件到 out/app/<相对路径>.mjs；相对 import 保持相对（都在 out 下同构） */
function compile(rel) {
  const src = requireWeb('node:fs').readFileSync(join(ROOT, rel), 'utf8')
  const js = ts.transpileModule(src, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }, fileName: rel }).outputText
  const dst = join(out, rel.replace(/^web\//, '').replace(/\.tsx?$/, '.mjs'))
  mkdirSync(dirname(dst), { recursive: true })
  writeFileSync(dst, js.replace(/(from\s+")(\.{1,2}\/[^"]+?)(?:\.tsx?)?(")/g, (m, a, p, z) => a + p.replace(/\.tsx?$/, '') + '.mjs' + z).replace(/(from\s+\')(\.{1,2}\/[^\']+?)(?:\.tsx?)?(\')/g, (m, a, p, z) => a + p.replace(/\.tsx?$/, '') + '.mjs' + z))
  return pathToFileURL(dst).href
}

try {
  compile('web/src/bench-link-view.ts')
  compile('web/src/market-view.ts')
  const modUrl = compile('web/src/pages/market/MissingDescription.tsx')
  const { MissingDescriptionCard, MissingDescriptionAlert } = await import(modUrl)
  const { needsDescription, MISSING_DESCRIPTION_HINT, NO_DESCRIPTION } = await import(pathToFileURL(join(out, 'src/market-view.mjs')).href)

  let passed = 0
  const ok = (name, fn) => { fn(); passed++; console.log('PASS ' + name) }
  const FOUR = ['用途', '数据来源', '谁维护', '更新方式']

  ok('判定：空串与纯空格都算缺说明，占位文案本身也算；写出说明则不算', () => {
    for (const description of ['', '   ', '\t\n', NO_DESCRIPTION]) assert.equal(needsDescription({ description }), true, JSON.stringify(description))
    assert.equal(needsDescription({ description: '用途：对内；来源：人工录入；维护：运营；更新：每周' }), false)
  })

  ok('列表版（真组件 SSR）：警告色 + 待补说明 + 四件事 + data-testid', () => {
    const html = renderToStaticMarkup(React.createElement(MissingDescriptionCard))
    assert.match(html, /data-testid="mkt-desc-missing"/)
    assert.match(html, /wm-mkt-desc-warn/)
    assert.ok(html.includes(NO_DESCRIPTION), html)
    for (const part of FOUR) assert.ok(html.includes(part), part + ' 缺失：' + html)
  })

  ok('详情版（无编辑权，真组件 SSR）：warning Alert + 待补说明 + 四件事 + 补写路径，不渲染「补写用途」按钮', () => {
    const html = renderToStaticMarkup(React.createElement(MissingDescriptionAlert))
    assert.match(html, /data-testid="wbd-desc"/)
    assert.match(html, /ant-alert-warning/)
    assert.ok(html.includes(NO_DESCRIPTION), html)
    for (const part of FOUR) assert.ok(html.includes(part), part + ' 缺失：' + html)
    assert.ok(html.includes('workbench_update'), html)
    assert.ok(!html.includes('wbd-fill-purpose'), '无权不应渲染补写按钮：' + html)
    assert.ok(!html.includes('补写用途'), '无权不应出现补写按钮文案：' + html)
  })

  ok('详情版（有编辑权传入 onFill，真组件 SSR）：横条右侧渲染「补写用途」按钮与 data-testid="wbd-fill-purpose"', () => {
    const html = renderToStaticMarkup(React.createElement(MissingDescriptionAlert, { onFill: () => {} }))
    assert.match(html, /data-testid="wbd-desc"/)
    assert.match(html, /data-testid="wbd-fill-purpose"/)
    assert.ok(html.includes('补写用途'), html)
  })

  console.log('market-missing-desc-render: ' + passed + ' 过 / 0 败')
} finally { rmSync(out, { recursive: true, force: true }) }