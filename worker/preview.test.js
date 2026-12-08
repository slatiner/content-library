import { describe, it, expect } from 'vitest';
import { previewFor, renderPage } from './preview.js';

const row = (over = {}) => ({ owner_name: 'Nic', entry: { title: 'Motherless Brooklyn', year: 2019, medium: 'film', director: 'Edward Norton', cover_url: 'https://upload.wikimedia.org/x.jpg', ...over } });

describe('share preview', () => {
  it('uses title, year and cover for a single item', () => {
    const p = previewFor([row()]);
    expect(p.title).toBe('Motherless Brooklyn (2019)');
    expect(p.image).toBe('https://upload.wikimedia.org/x.jpg');
    expect(p.description).toContain('Shared by Nic');
  });
  it('drops a non-https cover and a missing year', () => {
    const p = previewFor([row({ year: null, cover_url: 'http://a/b.jpg' })]);
    expect(p.title).toBe('Motherless Brooklyn');
    expect(p.image).toBe('');
  });
  it('shows a library summary for a library-wide link', () => {
    expect(previewFor([row(), row()]).title).toBe("Nic's library");
  });
  it('handles a revoked token', () => {
    expect(previewFor([]).description).toMatch(/revoked/);
  });
  it('escapes titles and carries OG tags and the redirect', () => {
    const html = renderPage(previewFor([row({ title: '"><script>x</script>' })]), 'https://app/?share=t', 'https://w/s/t');
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('content="https://upload.wikimedia.org/x.jpg"');
    expect(html).toContain('url=https://app/?share=t');
  });
});
