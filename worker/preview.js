// Builds the link-preview page for a share link. Pure functions, so the Vitest
// suite can test them without a Worker runtime.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const MEDIA = { film: 'Film', series: 'Series', book: 'Book', music: 'Music' };

// rows: the shared_by_link result ([{ owner_name, entry }]), or [] for an unknown/revoked token.
export function previewFor(rows) {
  if (!rows.length) return { title: 'Content library', description: 'This link has been revoked or doesn\'t exist.', image: '' };
  const owner = rows[0].owner_name || '';
  if (rows.length > 1) {
    return { title: owner ? `${owner}'s library` : 'A shared library', description: `${rows.length} items shared with you`, image: '' };
  }
  const e = rows[0].entry;
  const title = e.year ? `${e.title} (${e.year})` : e.title;
  const by = e.author || e.director || '';
  const parts = [MEDIA[e.medium] || '', by, owner ? `Shared by ${owner}` : ''].filter(Boolean);
  const image = /^https:\/\//.test(e.cover_url || '') ? e.cover_url : '';
  return { title, description: parts.join(' · '), image };
}

export function renderPage({ title, description, image }, appUrl, pageUrl) {
  const meta = [
    ['og:type', 'website'], ['og:site_name', 'Content library'], ['og:title', title],
    ['og:description', description], ['og:url', pageUrl],
    ...(image ? [['og:image', image]] : []),
    ['twitter:card', image ? 'summary_large_image' : 'summary'], ['twitter:title', title],
    ['twitter:description', description], ...(image ? [['twitter:image', image]] : []),
  ].map(([k, v]) => `<meta property="${k}" name="${k}" content="${esc(v)}">`).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${esc(title)}</title>
${meta}
<meta http-equiv="refresh" content="0;url=${esc(appUrl)}">
</head><body><p><a href="${esc(appUrl)}">${esc(title)}</a></p>
<script>location.replace(${JSON.stringify(appUrl).replace(/</g, '\\u003c')});</script></body></html>`;
}
