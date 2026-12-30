// Serves the three data files the page fetches from KV, where the refresh Worker publishes them.
// public/_routes.json sends only these paths here; everything else is a plain static asset.
const KEYS = { '/members.json': 'site:members', '/recipes.json': 'site:recipes', '/meta.json': 'site:meta' };

export async function onRequestGet({ request, env, next }) {
  const key = KEYS[new URL(request.url).pathname];
  if (!key) return next();
  const body = await env.DATA.get(key, 'stream');
  if (!body) return new Response('data not published yet', { status: 503 });
  return new Response(body, {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' },
  });
}
