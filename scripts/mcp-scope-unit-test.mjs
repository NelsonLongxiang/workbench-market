#!/usr/bin/env node
/** #452 pure unit tests for server/src/mcp-scope.ts (zero DB / HTTP side effects). */
import {
  MCP_APP_SCOPED_TOOLS,
  MCP_SCOPED_TOOLS,
  MCP_SOP_COMPAT_SCOPED_TOOLS,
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
ok(
  'MCP_SCOPED_TOOLS contains the 7 expected tools',
  [...MCP_SCOPED_TOOLS].sort().join(',') === 'app_data_list,app_data_submit,app_files_list,app_files_upload,app_sync,workbench_vars_get,workbench_vars_set',
  [...MCP_SCOPED_TOOLS].sort().join(','),
);
ok('every app-scoped tool is in MCP_SCOPED_TOOLS', [...MCP_APP_SCOPED_TOOLS].every((t) => MCP_SCOPED_TOOLS.has(t)));
ok('every sop-compat tool is in MCP_APP_SCOPED_TOOLS', [...MCP_SOP_COMPAT_SCOPED_TOOLS].every((t) => MCP_APP_SCOPED_TOOLS.has(t)));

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
]);
const lookup = (url) => cards.get(url) ?? null;

ok('app_files_upload resolves /apps/<slug>/ card', resolveScopedAppCardId('app_files_upload', 'app-a', lookup) === 11);
ok('app_files_upload does NOT resolve /sop/<slug>/ card', resolveScopedAppCardId('app_files_upload', 'sop-a', lookup) === null);
ok('app_sync resolves /apps/<slug>/ card', resolveScopedAppCardId('app_sync', 'app-a', lookup) === 11);
ok('app_sync also resolves /sop/<slug>/ card', resolveScopedAppCardId('app_sync', 'sop-a', lookup) === 22);
ok('non-canonical slug fails closed even when lowercase card exists',
  resolveScopedAppCardId('app_sync', 'APP-A', lookup) === null &&
  resolveScopedAppCardId('app_sync', ' app-a ', lookup) === null &&
  resolveScopedAppCardId('app_files_upload', 'app-a/', lookup) === null,
);
ok('missing card returns null', resolveScopedAppCardId('app_sync', 'missing-app', lookup) === null);

// 5. resolveScopedTarget (vars id vs slug)
const strictId = (v) => {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return v;
  if (typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v)) return Number(v);
  throw new Error('bad id');
};
const deps = { lookupCardByUrl: lookup, parseWorkbenchId: strictId };
ok('workbench_vars_set resolves valid id', resolveScopedTarget('workbench_vars_set', { id: 7 }, deps) === 7);
ok('workbench_vars_set rejects malformed id', resolveScopedTarget('workbench_vars_set', { id: '0x7' }, deps) === null);
ok('app_sync resolves app and sop targets through unified resolver',
  resolveScopedTarget('app_sync', { slug: 'app-a' }, deps) === 11 &&
  resolveScopedTarget('app_sync', { slug: 'sop-a' }, deps) === 22,
);
ok('app_files_upload resolves app target through unified resolver',
  resolveScopedTarget('app_files_upload', { slug: 'app-a' }, deps) === 11 &&
  resolveScopedTarget('app_files_upload', { slug: 'missing' }, deps) === null,
);

console.log(`\nmcp-scope-unit-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
