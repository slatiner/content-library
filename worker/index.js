// Cloudflare Worker: /s/<token> serves a page with Open Graph tags for that
// share link (so chat apps show the cover, title and year), then sends people on
// to the app. Reads through the same public shared_by_link function the app uses.
import { previewFor, renderPage } from './preview.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/s\/([A-Za-z0-9_-]{1,100})$/);
    if (!m) return new Response('Not found', { status: 404 });
    const token = m[1];
    const appUrl = `${env.APP_URL}?share=${encodeURIComponent(token)}`;

    let rows = [];
    try {
      const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/shared_by_link`, {
        method: 'POST',
        headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ p_token: token }),
      });
      if (r.ok) rows = await r.json();
    } catch { /* falls through to the generic page */ }

    return new Response(renderPage(previewFor(rows), appUrl, url.href), {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' },
    });
  },
};
