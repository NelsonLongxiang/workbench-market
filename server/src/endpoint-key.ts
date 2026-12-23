/**
 * The key a counted request is stored under in the adoption stats (endpoint_stats). Pure and dependency free, so it can be tested
 * without opening a database.
 *
 * The key is the route's own template: a path parameter is written as its placeholder, so whatever a caller puts in a path (a ticket,
 * a one-off result id, a user name) stays out of the stats, and the number of keys is bounded by the routes that exist. Only two
 * values are worth counting apart and are kept, on requests that succeeded: which app, SOP or skill (:slug) and which MCP tool.
 */
const TOOL_CALL = '/api/mcp-rest/tools/:name';

/**
 * For a URL without a usable template (the portal is one regex route), and for rows recorded before the rule above.
 * Everything under the portal is one key: what follows the bench id is the upstream's own path and may carry the 12-hour view
 * credential (/go/<id>/~wm/<credential>/…, login-gate.ts).
 */
export function normalizeEndpoint(pathname: string): string {
  // Express matches routes without regard to case (no caseSensitive), so /API/MCP-REST/Downloads/<ticket> reaches the same route: fold on any case, key in the canonical one
  const rest = /^\/api\/mcp-rest\/(uploads|downloads|results)\/[^/]+(\/.*)?$/i.exec(pathname);
  if (rest) return `/api/mcp-rest/${rest[1]!.toLowerCase()}/${rest[1]!.toLowerCase() === 'results' ? ':id' : ':ticket'}${rest[2] ?? ''}`;
  if (/^\/go\/(\d+|:id)(\/|$)/i.test(pathname)) return '/go/:id';
  return pathname
    .split('/')
    .map((seg) => (/^\d+$/.test(seg) ? ':id' : seg))
    .join('/');
}

/** The stats key for a request: its route's template, with the two kept values filled in when the request succeeded (`ok`). */
export function endpointKey(routePath: unknown, url: string, ok = true): string {
  if (typeof routePath !== 'string') return normalizeEndpoint(url);
  const got = url.split('/');
  return routePath
    .split('/')
    .map((seg, i) => {
      const name = /^:([A-Za-z_]+)/.exec(seg)?.[1];
      if (!name) return seg;
      const kept = name === 'slug' || routePath === TOOL_CALL;
      if (kept && ok && got[i]) return /^\d+$/.test(got[i]!) ? ':id' : got[i]!;
      return kept || name === 'ticket' ? `:${name}` : ':id'; // :id is what every other parameter has always been called in the stats
    })
    .join('/');
}

/**
 * Folds a stored key the way today's rule would have written it: rows from before are keyed by URL, names and one-off ids included.
 * `templates` are the registered route paths; a key that fits none of them (a retired route) only gets the URL rule.
 */
export function storedKeyFold(templates: readonly string[]): (key: string) => string {
  const fixed = new Set(templates.filter((t) => !t.includes('/:')));
  const params = (t: string): number => t.split('/:').length;
  // the most literal template first: /api/areas/:id/specs/activate must not be read as /api/areas/:id/specs/:version
  const open = [...new Set(templates)].filter((t) => t.includes('/:')).sort((a, b) => params(a) - params(b)).map((t) => ({ t, parts: t.split('/') }));
  const seen = new Map<string, string>();
  return (key) => {
    const url = normalizeEndpoint(key);
    let out = seen.get(url);
    if (out === undefined) {
      const got = url.split('/');
      const hit = fixed.has(url) ? undefined : open.find(({ parts }) => parts.length === got.length && parts.every((p, i) => p.startsWith(':') ? got[i] !== '' : p === got[i]));
      out = hit ? endpointKey(hit.t, url) : url;
      seen.set(url, out);
    }
    return out;
  };
}
