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
  'app_data_list',
  'app_files_list',
  'app_data_submit',
  'app_files_upload',
  'app_sync',
  'change_request_create',
  'sop_publish',
  'sop_run_start',
  'sop_run_step_save',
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
]);

/** Scoped tools whose target SOP workbench is resolved via `args.run_id` -> `sop_runs.sop_slug` -> `/sop/<slug>/`. */
export const MCP_SOP_RUN_SCOPED_TOOLS: ReadonlySet<string> = new Set([
  'sop_run_step_save',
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

/** Resolve the target workbench id for any scoped MCP tool call. */
export function resolveScopedTarget(
  toolName: string,
  args: any,
  deps: {
    lookupCardByUrl: (url: string) => number | null;
    parseWorkbenchId: (raw: unknown) => number;
    lookupSopRunSlug?: (runId: number) => string | null;
  },
): number | null {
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
