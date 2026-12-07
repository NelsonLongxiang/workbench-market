/**
 * #452 MCP single-workbench grant scope (`tool@workbench_id`) — shared strict parser & target resolver.
 *
 * Pure module (zero DB / HTTP side effects) shared by grant validation (`PUT /api/mcp/sessions/:id/grants`,
 * `access_request`), MCP tool dispatch (`mcpInvokeTool`), REST upload/download guards, and upload/download
 * ticket redemption so every entry surface enforces the exact same canonical target boundary (#452 N2).
 */

/** Tools that accept single-workbench grants (`tool@<workbench_id>`). */
export const MCP_SCOPED_TOOLS: ReadonlySet<string> = new Set([
  'workbench_vars_get',
  'workbench_vars_set',
  'workbench_check',
  'workbench_update',
  'workbench_unregister',
  'use_url',
  'app_data_list',
  'app_files_list',
  'app_data_submit',
  'app_files_upload',
  'app_sync',
  'change_request_create',
  'sop_publish',
  'sop_run_start',
  'sop_run_step_save',
  'sop_run_get',
  'sop_run_list',
  'sop_run_sandbox',
  'sop_run_finish',
]);

/** Scoped tools whose target workbench is resolved from an app/SOP slug instead of a numeric `id`. */
export const MCP_APP_SCOPED_TOOLS: ReadonlySet<string> = new Set([
  'app_data_list',
  'app_files_list',
  'app_data_submit',
  'app_files_upload',
  'app_sync',
  'change_request_create',
  'sop_publish',
  'sop_run_start',
  'sop_run_list',
]);

/** Slug-scoped tools that govern both self-built apps (`/apps/<slug>/`) and SOP workbenches (`/sop/<slug>/`). */
export const MCP_SOP_COMPAT_SCOPED_TOOLS: ReadonlySet<string> = new Set([
  'app_sync',
  'change_request_create',
]);

/** Slug-scoped tools that govern SOP workbenches (`/sop/<slug>/`) exclusively. */
export const MCP_SOP_ONLY_SCOPED_TOOLS: ReadonlySet<string> = new Set([
  'sop_publish',
  'sop_run_start',
  'sop_run_list',
]);

/** Scoped tools whose target SOP workbench is resolved via `args.run_id` -> `sop_runs.sop_slug` -> `/sop/<slug>/`. */
export const MCP_SOP_RUN_SCOPED_TOOLS: ReadonlySet<string> = new Set([
  'sop_run_step_save',
  'sop_run_get',
  'sop_run_sandbox',
  'sop_run_finish',
]);

/** Strict canonical slug pattern (matches `SLUG_RE` in server/src/index.ts). */
export const SCOPED_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Parse a grant token: `'tool'` (global) or `'tool@<positive_int>'` (single workbench).
 *  Any `@` suffix that is not a positive decimal integer (1..9999999999) stays in `tool`
 *  so downstream unknown-tool validation rejects it with 400. */
export function parseGrant(g: string): { tool: string; wid: number | null } {
  const m = /^(.+)@([1-9]\d{0,9})$/.exec(g);
  return m ? { tool: m[1], wid: Number(m[2]) } : { tool: g, wid: null };
}

/** #452 read-only derived display entry for a single grant / requested tool token.
 *  Pure presentation metadata; never alters authorization semantics or persisted `grants` format. */
export interface GrantViewItem {
  token: string;
  tool: string;
  wid: number | null;
  workbench_name: string | null;
  status: 'ok' | 'deleted';
}

/** Collect distinct positive workbench ids referenced by scoped `tool@<wid>` tokens across token lists. */
export function collectScopedWorkbenchIds(tokenLists: readonly (readonly string[])[]): number[] {
  const ids = new Set<number>();
  for (const list of tokenLists) {
    for (const token of list) {
      const { wid } = parseGrant(token);
      if (wid !== null) ids.add(wid);
    }
  }
  return [...ids];
}

/** Build read-only human-readable view entries for a session's grants or an access request's tools.
 *  Global tokens (`wid === null`) stay `status: 'ok'`; scoped tokens (`tool@<wid>`) resolve against
 *  `wbNames` and mark missing/unregistered workbenches as `status: 'deleted'`. */
export function buildGrantView(
  tokens: readonly string[],
  wbNames: ReadonlyMap<number, string>,
): GrantViewItem[] {
  return tokens.map((token) => {
    const { tool, wid } = parseGrant(token);
    if (wid === null) {
      return { token, tool, wid: null, workbench_name: null, status: 'ok' };
    }
    if (wbNames.has(wid)) {
      return { token, tool, wid, workbench_name: wbNames.get(wid) ?? '', status: 'ok' };
    }
    return { token, tool, wid, workbench_name: null, status: 'deleted' };
  });
}

/** Parse a slug-form single-workbench grant request `'tool@<canonical_slug>'` (excluding pure-decimal suffixes,
 *  which are always numeric workbench ids handled by `parseGrant`). Returns `null` for non-matching syntax. */
export function parseScopedGrantSlug(g: string): { tool: string; slug: string } | null {
  const at = g.lastIndexOf('@');
  if (at <= 0) return null;
  const tool = g.slice(0, at);
  const slug = g.slice(at + 1);
  if (/^\d+$/.test(slug)) return null;
  return SCOPED_SLUG_RE.test(slug) ? { tool, slug } : null;
}

/** Strict canonical slug extractor for scoped authorization checks: never trims, never lowercases,
 *  never accepts path separators or non-string values. */
export function strictScopedSlug(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return SCOPED_SLUG_RE.test(raw) ? raw : null;
}

/** Resolve a slug-scoped tool call's target workbench card id.
 *  Returns `null` (fail-closed out-of-scope) when the slug is non-canonical or has no registered card. */
export function resolveScopedAppCardId(
  toolName: string,
  rawSlug: unknown,
  lookupCardByUrl: (url: string) => number | null,
): number | null {
  const slug = strictScopedSlug(rawSlug);
  if (!slug) return null;
  if (MCP_SOP_ONLY_SCOPED_TOOLS.has(toolName)) {
    return lookupCardByUrl(`/sop/${slug}/`);
  }
  const appWid = lookupCardByUrl(`/apps/${slug}/`);
  if (appWid !== null) return appWid;
  if (MCP_SOP_COMPAT_SCOPED_TOOLS.has(toolName)) {
    return lookupCardByUrl(`/sop/${slug}/`);
  }
  return null;
}

/** Resolve a slug-form single-workbench grant request (`tool@<slug>`) to its target workbench card id
 *  using the exact same card-kind boundary as `resolveScopedTarget` (#452 N2):
 *  - SOP-only and SOP-run tools (`sop_publish`, `sop_run_*`) resolve `/sop/<slug>/` ONLY;
 *  - App-only tools (`app_data_*`, `app_files_*`) resolve `/apps/<slug>/` ONLY;
 *  - App+SOP compat (`app_sync`, `change_request_create`), numeric-id workbench tools (`workbench_*`, `use_url`),
 *    and ygl-trees `<prefix>__read` / `<prefix>__trees` resolve `/apps/<slug>/` then `/sop/<slug>/`. */
export function resolveScopedGrantSlug(
  toolName: string,
  rawSlug: unknown,
  lookupCardByUrl: (url: string) => number | null,
): number | null {
  const slug = strictScopedSlug(rawSlug);
  if (!slug) return null;
  if (MCP_SOP_ONLY_SCOPED_TOOLS.has(toolName) || MCP_SOP_RUN_SCOPED_TOOLS.has(toolName)) {
    return lookupCardByUrl(`/sop/${slug}/`);
  }
  if (MCP_APP_SCOPED_TOOLS.has(toolName)) {
    return resolveScopedAppCardId(toolName, slug, lookupCardByUrl);
  }
  return lookupCardByUrl(`/apps/${slug}/`) ?? lookupCardByUrl(`/sop/${slug}/`);
}

/** Tools allowed in `kind: 'ygl-trees'` MCP upstreams (#474). Default is read-only (`['read']`).
 *  `trees` is ygl-trees' single progressive entry point; through the market it is opt-in and read-only (see `yglTreesReadRoutes`). */
export const YGL_UPSTREAM_TOOLS = ['read', 'write', 'verify', 'doctor', 'trees'] as const;
export type YglUpstreamTool = (typeof YGL_UPSTREAM_TOOLS)[number];
const BENCH_SCOPE_WID_RE = /^bench:([1-9]\d{0,9})$/;

/** Parse a strict `bench:<positive_int>` scope argument for single-workbench ygl-trees read grants (`<prefix>__read@<wid>` / `<prefix>__trees@<wid>`).
 *  Fail closed (null) for missing, non-string, whitespace, `dept:...`, leading zero, or non-canonical values. */
export function parseBenchScopeWid(rawScope: unknown): number | null {
  if (typeof rawScope !== 'string') return null;
  const m = BENCH_SCOPE_WID_RE.exec(rawScope);
  return m ? Number(m[1]) : null;
}

/** Whether a tool name is a ygl-trees upstream read tool (`<prefix>__read`) eligible for single-workbench `@<wid>` grants. */
export function isYglReadTool(toolName: string, yglPrefixes: ReadonlySet<string>): boolean {
  const i = toolName.indexOf('__');
  if (i <= 0) return false;
  return toolName.slice(i + 2) === 'read' && yglPrefixes.has(toolName.slice(0, i));
}

/** Whether a tool name is a ygl-trees upstream unified `trees` tool (`<prefix>__trees`) eligible for single-workbench `@<wid>` read grants. */
export function isYglTreesTool(toolName: string, yglTreesPrefixes: ReadonlySet<string>): boolean {
  const i = toolName.indexOf('__');
  if (i <= 0) return false;
  return toolName.slice(i + 2) === 'trees' && yglTreesPrefixes.has(toolName.slice(0, i));
}

/** Closed allowlist of `ygl-trees` `read` `(domain, action)` pairs that actually enforce `scope` filtering
 *  in `ygl-trees` (`packages/ops/tools/src/mcp.ts` `READ_ROUTES` `scopeOpt`).
 *  Per-bench grants (`<prefix>__read@<wid>`) MUST reject every other read route (such as `kb/show`,
 *  `library/show`, `research/*`, `db/*`, `tree/*`, `node/*`, `task/*`, `agent/*`, `skill/show`) fail-closed
 *  so a single-bench token cannot read other benches' data by guessing IDs or listing unscoped domains. */
export const YGL_BENCH_SCOPED_READ_ROUTES: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  kb: new Set(['search', 'list']),
  library: new Set(['list']),
  skill: new Set(['list']),
});

/** ygl-trees `trees` dispatch contract the market understands. Anything else is not exposed (fail closed). */
export const YGL_TREES_CONTRACT = 'ygl-trees/1';

/** Read-only routes of an upstream `trees` tool (#474), taken from its `_meta["ygl-trees/dispatch"]`.
 *  `trees` mixes read and write actions behind one tool name and tells the host to enforce authorization itself,
 *  so the market only lets through the `(domain, action)` pairs that ygl-trees routes to its legacy `read` tool —
 *  exactly what `<prefix>__read` already allows — plus `help`. Returns null (do not expose `trees`) when the
 *  metadata is missing, uses another contract, or does not declare deny-by-default for unknown actions. */
export function yglTreesReadRoutes(meta: unknown): ReadonlySet<string> | null {
  if (!meta || typeof meta !== 'object') return null;
  const d = (meta as Record<string, unknown>)['ygl-trees/dispatch'];
  if (!d || typeof d !== 'object') return null;
  const disp = d as Record<string, unknown>;
  if (disp.contract !== YGL_TREES_CONTRACT || disp.domain_key !== 'domain' || disp.action_key !== 'action' || disp.params_key !== 'params' || disp.unknown !== 'deny' || disp.help_access !== 'read' || !Array.isArray(disp.routes)) return null;
  const out = new Set<string>();
  for (const r of disp.routes) {
    if (!r || typeof r !== 'object') continue;
    const { domain, action, legacy_tool: legacy } = r as Record<string, unknown>;
    if (typeof domain !== 'string' || typeof action !== 'string' || legacy !== 'read' || !domain || !action || domain.includes('/') || action.includes('/') || action === 'help') continue;
    out.add(domain + '/' + action);
  }
  return out;
}

/** Whether a `<prefix>__trees` call stays within the read-only routes (help is read by contract). Unknown keys are left to ygl-trees to reject. */
export function yglTreesCallAllowed(args: Record<string, unknown> | undefined, readRoutes: ReadonlySet<string>): boolean {
  const a = args ?? {};
  if (a.action === 'help') return a.domain === undefined || typeof a.domain === 'string';
  if (typeof a.domain !== 'string' || typeof a.action !== 'string') return false;
  return readRoutes.has(a.domain + '/' + a.action);
}

/** Whether `(domain, action)` on `<prefix>__read` enforces `scope` filtering for `@<wid>` grants. */
export function isYglBenchScopedReadRoute(domain: unknown, action: unknown): boolean {
  if (typeof domain !== 'string' || typeof action !== 'string') return false;
  if (!Object.prototype.hasOwnProperty.call(YGL_BENCH_SCOPED_READ_ROUTES, domain)) return false;
  return YGL_BENCH_SCOPED_READ_ROUTES[domain].has(action);
}

/** Resolve the target workbench id for any scoped MCP tool call. */
export function resolveScopedTarget(
  toolName: string,
  args: any,
  deps: {
    lookupCardByUrl: (url: string) => number | null;
    parseWorkbenchId: (raw: unknown) => number;
    lookupSopRunSlug?: (runId: number) => string | null;
    yglPrefixes?: ReadonlySet<string>;
    yglTreesPrefixes?: ReadonlySet<string>;
  },
): number | null {
  if (deps.yglPrefixes && isYglReadTool(toolName, deps.yglPrefixes)) {
    if (!isYglBenchScopedReadRoute(args?.domain, args?.action)) return null;
    return parseBenchScopeWid(args?.scope);
  }
  if (deps.yglTreesPrefixes && isYglTreesTool(toolName, deps.yglTreesPrefixes)) {
    if (!isYglBenchScopedReadRoute(args?.domain, args?.action)) return null;
    const params = args?.params;
    if (!params || typeof params !== 'object' || Array.isArray(params)) return null;
    if (!Object.prototype.hasOwnProperty.call(params, 'scope')) return null;
    return parseBenchScopeWid((params as Record<string, unknown>).scope);
  }
  if (!MCP_SCOPED_TOOLS.has(toolName)) return null;
  if (toolName === 'change_request_create') {
    if (args?.kind !== 'app') return null;
    return resolveScopedAppCardId(toolName, args?.slug, deps.lookupCardByUrl);
  }
  if (MCP_SOP_RUN_SCOPED_TOOLS.has(toolName)) {
    if (!deps.lookupSopRunSlug) return null;
    let runId: number;
    try {
      runId = deps.parseWorkbenchId(args?.run_id);
    } catch {
      return null;
    }
    const slug = strictScopedSlug(deps.lookupSopRunSlug(runId));
    return slug ? deps.lookupCardByUrl(`/sop/${slug}/`) : null;
  }
  if (MCP_APP_SCOPED_TOOLS.has(toolName)) {
    return resolveScopedAppCardId(toolName, args?.slug, deps.lookupCardByUrl);
  }
  if (toolName === 'workbench_check' && args?.all) return null;
  // Scoped `workbench_update@<id>` may only edit non-binding metadata: mutating `url` or `type`
  // could hijack another bench's `/apps/<slug>/` or `/sop/<slug>/` card resolution (`marketAppIdByUrl`).
  if (toolName === 'workbench_update' && (args?.url !== undefined || args?.type !== undefined)) return null;
  try {
    return deps.parseWorkbenchId(args?.id);
  } catch {
    return null;
  }
}
