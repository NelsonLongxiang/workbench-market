#!/usr/bin/env node
/** #452 pure unit tests for server/src/mcp-scope.ts (zero DB / HTTP side effects). */
import {
  MCP_APP_SCOPED_TOOLS,
  MCP_SCOPED_TOOLS,
  MCP_SOP_COMPAT_SCOPED_TOOLS,
  MCP_SOP_ONLY_SCOPED_TOOLS,
  MCP_SOP_RUN_SCOPED_TOOLS,
  YGL_BENCH_SCOPED_READ_ROUTES,
  YGL_UPSTREAM_TOOLS,
  isYglBenchScopedReadRoute,
  isYglReadTool,
  parseBenchScopeWid,
  parseGrant,
  resolveScopedAppCardId,
  resolveScopedTarget,
  strictScopedSlug,
} from '../server/src/mcp-scope.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

// 1. Scoped tool registry invariants
const EXPECTED_SCOPED = [
  'app_data_list',
  'app_data_submit',
  'app_files_list',
  'app_files_upload',
  'app_sync',
  'change_request_create',
  'sop_publish',
  'sop_run_finish',
  'sop_run_get',
  'sop_run_list',
  'sop_run_sandbox',
  'sop_run_start',
  'sop_run_step_save',
  'use_url',
  'workbench_check',
  'workbench_unregister',
  'workbench_update',
  'workbench_vars_get',
  'workbench_vars_set',
];
ok(
  `MCP_SCOPED_TOOLS contains the ${EXPECTED_SCOPED.length} expected tools`,
  [...MCP_SCOPED_TOOLS].sort().join(',') === EXPECTED_SCOPED.join(','),
  [...MCP_SCOPED_TOOLS].sort().join(','),
);
ok('every app-scoped tool is in MCP_SCOPED_TOOLS', [...MCP_APP_SCOPED_TOOLS].every((t) => MCP_SCOPED_TOOLS.has(t)));
ok('every sop-compat tool is in MCP_APP_SCOPED_TOOLS', [...MCP_SOP_COMPAT_SCOPED_TOOLS].every((t) => MCP_APP_SCOPED_TOOLS.has(t)));
ok('every sop-only tool is in MCP_APP_SCOPED_TOOLS', [...MCP_SOP_ONLY_SCOPED_TOOLS].every((t) => MCP_APP_SCOPED_TOOLS.has(t)));
ok('every sop-run tool is in MCP_SCOPED_TOOLS', [...MCP_SOP_RUN_SCOPED_TOOLS].every((t) => MCP_SCOPED_TOOLS.has(t)));

// 2. parseGrant
ok('parseGrant global tool', JSON.stringify(parseGrant('app_files_upload')) === JSON.stringify({ tool: 'app_files_upload', wid: null }));
ok('parseGrant scoped tool', JSON.stringify(parseGrant('app_files_upload@42')) === JSON.stringify({ tool: 'app_files_upload', wid: 42 }));
ok('parseGrant rejects leading zero / zero / negative / hex / non-numeric suffix',
  ['app_sync@0', 'app_sync@01', 'app_sync@-1', 'app_sync@0x2', 'app_sync@slug', 'app_sync@1.0', 'app_sync@10000000000'].every((g) => {
    const p = parseGrant(g);
    return p.wid === null && p.tool === g;
  }),
);

// 3. strictScopedSlug
ok('strictScopedSlug accepts canonical lowercase slugs',
  ['a', 'app-1', 'my-bench-2026', '0-start'].every((s) => strictScopedSlug(s) === s),
);
ok('strictScopedSlug rejects non-canonical / padded / uppercase / traversal / non-string slugs',
  ['', ' ', ' app-1', 'app-1 ', 'App-1', 'APP-1', '-bad', 'a/b', '../a', 'a_b', 'a'.repeat(65), null, undefined, 123, {}].every((s) => strictScopedSlug(s) === null),
);

// 4. resolveScopedAppCardId (app vs SOP vs missing)
const cards = new Map([
  ['/apps/app-a/', 11],
  ['/sop/sop-a/', 22],
  ['/sop/sop-b/', 33],
  ['/sop/SOP-A/', 44],
  ['/sop/../evil/', 55],
]);
const lookup = (url) => cards.get(url) ?? null;
const runs = new Map([
  [101, 'sop-a'],
  [102, 'sop-b'],
  [103, 'missing-sop'],
  [104, 'SOP-A'],
  [105, '../evil'],
]);
const lookupRun = (runId) => runs.get(runId) ?? null;

ok('app_files_upload resolves /apps/<slug>/ card', resolveScopedAppCardId('app_files_upload', 'app-a', lookup) === 11);
ok('app_files_upload does NOT resolve /sop/<slug>/ card', resolveScopedAppCardId('app_files_upload', 'sop-a', lookup) === null);
ok('app_sync resolves /apps/<slug>/ card', resolveScopedAppCardId('app_sync', 'app-a', lookup) === 11);
ok('app_sync also resolves /sop/<slug>/ card', resolveScopedAppCardId('app_sync', 'sop-a', lookup) === 22);
ok('sop_publish, sop_run_start, and sop_run_list resolve /sop/<slug>/ ONLY (not /apps/<slug>/)',
  resolveScopedAppCardId('sop_publish', 'sop-a', lookup) === 22 &&
  resolveScopedAppCardId('sop_publish', 'app-a', lookup) === null &&
  resolveScopedAppCardId('sop_run_start', 'sop-a', lookup) === 22 &&
  resolveScopedAppCardId('sop_run_start', 'app-a', lookup) === null &&
  resolveScopedAppCardId('sop_run_list', 'sop-a', lookup) === 22 &&
  resolveScopedAppCardId('sop_run_list', 'app-a', lookup) === null,
);
ok('non-canonical slug fails closed even when lowercase card exists',
  resolveScopedAppCardId('app_sync', 'APP-A', lookup) === null &&
  resolveScopedAppCardId('app_sync', ' app-a ', lookup) === null &&
  resolveScopedAppCardId('app_files_upload', 'app-a/', lookup) === null &&
  resolveScopedAppCardId('sop_run_start', 'SOP-A', lookup) === null,
);
ok('missing card returns null', resolveScopedAppCardId('app_sync', 'missing-app', lookup) === null);

// 5. resolveScopedTarget (all 16 scoped tools + cross-workbench / bypass fail-closed)
const strictId = (v) => {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return v;
  if (typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v)) return Number(v);
  throw new Error('bad id');
};
const deps = { lookupCardByUrl: lookup, parseWorkbenchId: strictId, lookupSopRunSlug: lookupRun };
ok('workbench_vars_set resolves valid id', resolveScopedTarget('workbench_vars_set', { id: 7 }, deps) === 7);
ok('workbench_vars_set rejects malformed id', resolveScopedTarget('workbench_vars_set', { id: '0x7' }, deps) === null);
ok('workbench_check resolves single id and rejects all=true (even when id is also provided)',
  resolveScopedTarget('workbench_check', { id: 7 }, deps) === 7 &&
  resolveScopedTarget('workbench_check', { all: true }, deps) === null &&
  resolveScopedTarget('workbench_check', { id: 7, all: true }, deps) === null &&
  resolveScopedTarget('workbench_check', { id: 7, all: '1' }, deps) === null &&
  resolveScopedTarget('workbench_check', { id: '07' }, deps) === null,
);
ok('workbench_update resolves valid id for metadata updates and rejects url/type mutations or malformed/missing id',
  resolveScopedTarget('workbench_update', { id: 7, name: 'x', description: 'y' }, deps) === 7 &&
  resolveScopedTarget('workbench_update', { id: 7, url: '/apps/victim/' }, deps) === null &&
  resolveScopedTarget('workbench_update', { id: 7, url: '/sop/victim/' }, deps) === null &&
  resolveScopedTarget('workbench_update', { id: 7, url: '' }, deps) === null &&
  resolveScopedTarget('workbench_update', { id: 7, url: null }, deps) === null &&
  resolveScopedTarget('workbench_update', { id: 7, type: 'market-app' }, deps) === null &&
  resolveScopedTarget('workbench_update', { id: 7, type: 'external' }, deps) === null &&
  resolveScopedTarget('workbench_update', { id: 7, type: null }, deps) === null &&
  resolveScopedTarget('workbench_update', { id: '0x7' }, deps) === null &&
  resolveScopedTarget('workbench_update', { id: ' 7 ' }, deps) === null &&
  resolveScopedTarget('workbench_update', {}, deps) === null,
);
ok('workbench_unregister resolves valid id and rejects malformed/non-positive id',
  resolveScopedTarget('workbench_unregister', { id: 7 }, deps) === 7 &&
  resolveScopedTarget('workbench_unregister', { id: 0 }, deps) === null &&
  resolveScopedTarget('workbench_unregister', { id: -1 }, deps) === null &&
  resolveScopedTarget('workbench_unregister', { id: '07' }, deps) === null,
);
ok('app_sync resolves app and sop targets through unified resolver',
  resolveScopedTarget('app_sync', { slug: 'app-a' }, deps) === 11 &&
  resolveScopedTarget('app_sync', { slug: 'sop-a' }, deps) === 22,
);
ok('app_files_upload resolves app target through unified resolver',
  resolveScopedTarget('app_files_upload', { slug: 'app-a' }, deps) === 11 &&
  resolveScopedTarget('app_files_upload', { slug: 'missing' }, deps) === null,
);
ok('change_request_create resolves kind=app (app or sop) and rejects kind=skill / non-canonical slug',
  resolveScopedTarget('change_request_create', { kind: 'app', op: 'delete', slug: 'app-a' }, deps) === 11 &&
  resolveScopedTarget('change_request_create', { kind: 'app', op: 'delete', slug: 'sop-a' }, deps) === 22 &&
  resolveScopedTarget('change_request_create', { kind: 'skill', op: 'delete', slug: 'app-a' }, deps) === null &&
  resolveScopedTarget('change_request_create', { kind: 'APP', op: 'delete', slug: 'app-a' }, deps) === null &&
  resolveScopedTarget('change_request_create', { kind: 'app', op: 'delete', slug: ' app-a ' }, deps) === null,
);
ok('sop_publish, sop_run_start, and sop_run_list resolve /sop/<slug>/ and reject /apps/<slug>/, omitted, or non-canonical slug',
  resolveScopedTarget('sop_publish', { slug: 'sop-a' }, deps) === 22 &&
  resolveScopedTarget('sop_publish', { slug: 'app-a' }, deps) === null &&
  resolveScopedTarget('sop_run_start', { slug: 'sop-a' }, deps) === 22 &&
  resolveScopedTarget('sop_run_start', { slug: 'app-a' }, deps) === null &&
  resolveScopedTarget('sop_run_start', { slug: ' sop-a ' }, deps) === null &&
  resolveScopedTarget('sop_run_list', { slug: 'sop-a' }, deps) === 22 &&
  resolveScopedTarget('sop_run_list', { slug: 'sop-a', status: 'running', limit: 10 }, deps) === 22 &&
  resolveScopedTarget('sop_run_list', {}, deps) === null &&
  resolveScopedTarget('sop_run_list', { slug: '' }, deps) === null &&
  resolveScopedTarget('sop_run_list', { slug: 'app-a' }, deps) === null &&
  resolveScopedTarget('sop_run_list', { slug: 'SOP-A' }, deps) === null &&
  resolveScopedTarget('sop_run_list', { slug: ' sop-a ' }, deps) === null,
);
ok('use_url resolves valid id and rejects malformed/missing/non-positive id',
  resolveScopedTarget('use_url', { id: 7 }, deps) === 7 &&
  resolveScopedTarget('use_url', { id: '7' }, deps) === 7 &&
  resolveScopedTarget('use_url', { id: 0 }, deps) === null &&
  resolveScopedTarget('use_url', { id: -1 }, deps) === null &&
  resolveScopedTarget('use_url', { id: '07' }, deps) === null &&
  resolveScopedTarget('use_url', { id: '0x7' }, deps) === null &&
  resolveScopedTarget('use_url', { id: ' 7 ' }, deps) === null &&
  resolveScopedTarget('use_url', {}, deps) === null,
);
for (const runTool of ['sop_run_step_save', 'sop_run_get', 'sop_run_sandbox', 'sop_run_finish']) {
  ok(`${runTool} resolves run_id via sop_slug card and fails closed on other/missing/malformed run_id or non-canonical sop_slug`,
    resolveScopedTarget(runTool, { run_id: 101 }, deps) === 22 &&
    resolveScopedTarget(runTool, { run_id: 102 }, deps) === 33 &&
    resolveScopedTarget(runTool, { run_id: 103 }, deps) === null &&
    resolveScopedTarget(runTool, { run_id: 104 }, deps) === null &&
    resolveScopedTarget(runTool, { run_id: 105 }, deps) === null &&
    resolveScopedTarget(runTool, { run_id: 999 }, deps) === null &&
    resolveScopedTarget(runTool, { run_id: '0x65' }, deps) === null &&
    resolveScopedTarget(runTool, { run_id: '0101' }, deps) === null &&
    resolveScopedTarget(runTool, { run_id: ' 101 ' }, deps) === null &&
    resolveScopedTarget(runTool, { run_id: 101 }, { lookupCardByUrl: lookup, parseWorkbenchId: strictId }) === null,
  );
}
ok('unscoped tools return null fail-closed',
  resolveScopedTarget('workbench_register', { id: 7 }, deps) === null &&
  resolveScopedTarget('skill_publish', { slug: 'app-a' }, deps) === null &&
  resolveScopedTarget('workbench_list', { id: 7 }, deps) === null,
);

// 6. #474 ygl-trees read tool scoped grant helpers
ok('YGL_UPSTREAM_TOOLS contains read/write/verify/doctor',
  YGL_UPSTREAM_TOOLS.join(',') === 'read,write,verify,doctor',
  YGL_UPSTREAM_TOOLS.join(','),
);
ok('parseBenchScopeWid accepts strict bench:<positive-int>',
  parseBenchScopeWid('bench:1') === 1 && parseBenchScopeWid('bench:42') === 42,
);
ok('parseBenchScopeWid rejects malformed / padded / non-bench scopes',
  ['', 'bench:', 'bench:0', 'bench:01', 'bench:-1', 'bench:1 ', ' bench:1', 'BENCH:1', 'dept:1', '1', 'bench:10000000000', null, undefined, 1, {}].every(
    (s) => parseBenchScopeWid(s) === null,
  ),
);
const yglPrefixes = new Set(['ygla', 'team1']);
ok('isYglReadTool matches only <ygl-prefix>__read',
  isYglReadTool('ygla__read', yglPrefixes) &&
  isYglReadTool('team1__read', yglPrefixes) &&
  !isYglReadTool('ygla__write', yglPrefixes) &&
  !isYglReadTool('ygla__verify', yglPrefixes) &&
  !isYglReadTool('ygla__doctor', yglPrefixes) &&
  !isYglReadTool('other__read', yglPrefixes) &&
  !isYglReadTool('read', yglPrefixes),
);
const yglDeps = { ...deps, yglPrefixes };
ok('YGL_BENCH_SCOPED_READ_ROUTES allows ONLY kb/(search|list), library/list, skill/list',
  isYglBenchScopedReadRoute('kb', 'search') &&
  isYglBenchScopedReadRoute('kb', 'list') &&
  isYglBenchScopedReadRoute('library', 'list') &&
  isYglBenchScopedReadRoute('skill', 'list') &&
  Object.keys(YGL_BENCH_SCOPED_READ_ROUTES).sort().join(',') === 'kb,library,skill' &&
  !isYglBenchScopedReadRoute('kb', 'show') &&
  !isYglBenchScopedReadRoute('library', 'show') &&
  !isYglBenchScopedReadRoute('skill', 'show') &&
  !isYglBenchScopedReadRoute('skill', 'match') &&
  !isYglBenchScopedReadRoute('db', 'timeline') &&
  !isYglBenchScopedReadRoute('db', 'stats') &&
  !isYglBenchScopedReadRoute('research', 'claim-list') &&
  !isYglBenchScopedReadRoute('tree', 'list') &&
  !isYglBenchScopedReadRoute('node', 'ready') &&
  !isYglBenchScopedReadRoute('task', 'list') &&
  !isYglBenchScopedReadRoute('agent', 'brief') &&
  !isYglBenchScopedReadRoute('toString', 'call') &&
  !isYglBenchScopedReadRoute('constructor', 'toString') &&
  !isYglBenchScopedReadRoute('__proto__', 'list') &&
  !isYglBenchScopedReadRoute(undefined, 'list') &&
  !isYglBenchScopedReadRoute('kb', undefined),
);
ok('resolveScopedTarget resolves ygl read scope bench:<wid> ONLY on scope-filtered routes and rejects show/timeline/research/invalid/write',
  resolveScopedTarget('ygla__read', { domain: 'kb', action: 'search', scope: 'bench:42' }, yglDeps) === 42 &&
  resolveScopedTarget('ygla__read', { domain: 'kb', action: 'list', scope: 'bench:42' }, yglDeps) === 42 &&
  resolveScopedTarget('ygla__read', { domain: 'library', action: 'list', scope: 'bench:42' }, yglDeps) === 42 &&
  resolveScopedTarget('ygla__read', { domain: 'skill', action: 'list', scope: 'bench:42' }, yglDeps) === 42 &&
  resolveScopedTarget('ygla__read', { domain: 'kb', action: 'show', id: 'n1', scope: 'bench:42' }, yglDeps) === null &&
  resolveScopedTarget('ygla__read', { domain: 'library', action: 'show', kind: 'note', id: 'n1', scope: 'bench:42' }, yglDeps) === null &&
  resolveScopedTarget('ygla__read', { domain: 'db', action: 'timeline', scope: 'bench:42' }, yglDeps) === null &&
  resolveScopedTarget('ygla__read', { domain: 'research', action: 'claim-list', scope: 'bench:42' }, yglDeps) === null &&
  resolveScopedTarget('ygla__read', { domain: 'skill', action: 'show', name: 's1', scope: 'bench:42' }, yglDeps) === null &&
  resolveScopedTarget('ygla__read', { scope: 'bench:42' }, yglDeps) === null &&
  resolveScopedTarget('ygla__read', { domain: 'kb', action: 'search', scope: 'dept:42' }, yglDeps) === null &&
  resolveScopedTarget('ygla__read', { domain: 'kb', action: 'search' }, yglDeps) === null &&
  resolveScopedTarget('ygla__write', { domain: 'kb', action: 'add', scope: 'bench:42' }, yglDeps) === null &&
  resolveScopedTarget('other__read', { domain: 'kb', action: 'search', scope: 'bench:42' }, yglDeps) === null,
);

console.log(`\nmcp-scope-unit-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
